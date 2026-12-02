"""Web server for the review UI: streams each agent step to the browser and takes the person's decision.

    docker compose up -d                              # PostgreSQL + Phoenix (optional)
    uv run --env-file .env agent-harness-ui           # then open http://localhost:8765

Streaming uses Server-Sent Events (SSE): one long HTTP response that sends a small JSON event per step
(model tokens, tool calls, drafts, guardrail verdicts, the pause for approval, test results, the bug check).
Every event carries `t`, seconds since the run started, which the UI turns into a timeline.

With DATABASE_URL set, runs and their event logs are kept in PostgreSQL and LangGraph checkpoints there too,
so a run paused for approval can be resumed even after this server restarts. With
PHOENIX_COLLECTOR_ENDPOINT set, every node, model call and tool call is traced with OpenTelemetry.

The server only listens on this computer (127.0.0.1) and refuses requests addressed to any other host name.
"""

from __future__ import annotations

import ast
import json
import re
import shutil
import tempfile
import time
import uuid
import webbrowser
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from langchain_core.messages import AIMessage, ToolMessage
from langgraph.types import Command
from pydantic import BaseModel

from . import sandbox, tracing
from .graph import MAX_ATTEMPTS, MODEL, build_graph, initial_state
from .guardrails import RULES
from .store import get_store

ROOT = Path(__file__).resolve().parents[2]
CASES = ROOT / "evals" / "cases"
WEB = ROOT / "web" / "dist"
PORT = 8765

RUNS: dict[str, dict] = {}  # run id -> {graph, config, start}; rebuilt from the store after a restart
CUSTOM: dict[str, Path] = {}  # code pasted into the UI -> its own folder


@asynccontextmanager
async def lifespan(_app: FastAPI):
    tracing.setup()
    get_store()
    if sandbox.mode() == "docker":
        sandbox.ensure_image()
    yield


app = FastAPI(
    title="Agent Harness",
    lifespan=lifespan,
    # FastAPI's built-in OpenTelemetry: trace only the requests that drive the agent, so each trace reads
    # HTTP request -> LangGraph run -> graph nodes -> model and tool calls.
    telemetry={"operation_spans": False, "exclude": lambda scope: scope.get("path") not in ("/api/run", "/api/resume")},
)


@app.middleware("http")
async def local_only(request: Request, call_next):
    """Refuse requests whose Host isn't this computer, so other websites can't drive the agent (DNS rebinding)."""
    if request.headers.get("host", "").split(":")[0] not in {"localhost", "127.0.0.1"}:
        return JSONResponse({"detail": "local use only"}, status_code=403)
    return await call_next(request)


def describe(node: str, update: dict) -> list[dict]:
    """Turn one graph step into small events the UI can show: what happened first, then what went back to the model."""
    events = []
    if node == "extract":
        events.append({"type": "draft", "attempt": update["attempts"], "code": update["draft"]})
    if node == "guardrails":
        events.append({"type": "guardrails", "problems": update["problems"]})
    if node == "approve" and update.get("outcome"):
        events.append({"type": "decision", "outcome": update["outcome"]})
    if node == "run":
        events.append(
            {"type": "tests", **{k: update.get(k) for k in ("passed", "test_output", "results", "coverage", "pruned")}}
        )
        if update.get("pruned"):
            events.append({"type": "draft", "attempt": None, "code": update["draft"], "pruned": True})
    if node == "bug_check":
        events.append({"type": "bugs", **update["bugs"]})
    if node == "blocked":
        events.append({"type": "blocked"})
    for msg in update.get("messages") or []:
        if isinstance(msg, AIMessage) and msg.tool_calls:
            events += [{"type": "tool_call", "name": c["name"], "args": c["args"]} for c in msg.tool_calls]
        elif isinstance(msg, ToolMessage):
            text = str(msg.content)
            events.append(
                {
                    "type": "tool_result",
                    "name": msg.name,
                    "lines": len(text.splitlines()),
                    "refused": text.startswith(("Refused", "No such file")),
                }
            )
        elif node == "agent_retry":
            events.append({"type": "feedback", "kind": "guardrails", "text": msg.content})
        elif node == "approve":
            events.append({"type": "feedback", "kind": "review", "text": msg.content})
        elif node == "run":
            events.append({"type": "feedback", "kind": "tests", "text": msg.content})
    return events


def summary(state: dict) -> dict:
    """The scores kept on a finished run's row."""
    results = state.get("results") or []
    bugs = state.get("bugs") or {}
    return {
        "outcome": state.get("outcome"),
        "attempts": state.get("attempts"),
        "tests_passed": sum(r["passed"] for r in results) if results else None,
        "tests_total": len(results) if results else None,
        "coverage": (state.get("coverage") or {}).get("percent"),
        "bugs_caught": bugs.get("caught"),
        "bugs_total": bugs.get("total"),
    }


def stream(run_id: str, graph_input):
    run = RUNS[run_id]
    graph, config, start = run["graph"], run["config"], run["start"]
    store = get_store()
    log: list[tuple[float, dict]] = []  # this segment's events, saved when the segment ends

    def emit(event: dict) -> str:
        t = round(time.time() - start, 3)
        if event["type"] == "token" and log and log[-1][1]["type"] == "token" and t - log[-1][0] < 0.15:
            log[-1][1]["text"] += event["text"]  # store tokens in small batches, not one row each
        else:
            log.append((t, dict(event)))
        return f"data: {json.dumps({**event, 't': t})}\n\n"

    yield emit({"type": "run", "id": run_id, "sandbox": sandbox.mode()})
    status, finished, payload = "running", False, None
    known = len(tracing.traces_for(run_id))
    try:
        store.update_run(run_id, status="running")
        for mode, chunk in graph.stream(graph_input, config, stream_mode=["updates", "messages"]):
            if mode == "messages":
                token, meta = chunk
                if meta.get("langgraph_node") == "agent" and isinstance(token.content, str) and token.content:
                    yield emit({"type": "token", "text": token.content})
                continue
            for node, update in chunk.items():
                if node == "__interrupt__":
                    status, payload = "awaiting", update[0].value
                    continue
                yield emit({"type": "step", "node": node})
                for event in describe(node, update or {}):
                    yield emit(event)
        if tracing.enabled():
            stored = (store.get_run(run_id) or {}).get("trace_ids") or []
            ids = list(dict.fromkeys([*stored, *tracing.wait_for_new(run_id, known)]))
            store.update_run(run_id, trace_ids=ids)
            yield emit({"type": "trace", "ids": ids, "url": tracing.trace_url(ids[-1]) if ids else tracing.ui_url()})
        if status == "awaiting":
            yield emit({"type": "awaiting_approval", **payload})
        else:
            values = graph.get_state(config).values
            yield emit({"type": "done", "outcome": values.get("outcome"), "attempts": values.get("attempts")})
            status, finished = "done", True
            store.update_run(run_id, finished_at=datetime.now(UTC), **summary(values))
    except Exception as e:  # show the problem in the UI instead of a silent dropped stream
        yield emit({"type": "error", "message": f"{type(e).__name__}: {e}"})
        status = "error"
    finally:
        store.add_events(run_id, log)
        store.update_run(run_id, status=status)
        if finished:
            RUNS.pop(run_id, None)


@app.get("/api/meta")
def meta():
    store = get_store()
    return {
        "model": MODEL,
        "max_attempts": MAX_ATTEMPTS,
        "rules": [dict(zip(("id", "name", "about"), r, strict=True)) for r in RULES],
        "sandbox": sandbox.mode(),
        "database": store.kind,
        "tracing": {"enabled": tracing.enabled(), "url": tracing.ui_url()},
    }


@app.get("/api/cases")
def cases():
    out = []
    for d in sorted(p for p in CASES.iterdir() if p.is_dir()):
        module = next(d.glob("*.py"))
        out.append({"name": d.name, "module": module.name, "source": module.read_text()})
    return out


class Custom(BaseModel):
    module: str
    source: str


@app.post("/api/custom")
def custom(body: Custom, request: Request):
    """Save code pasted into the UI as its own case, so the agent can run on it."""
    if request.headers.get("content-type", "").split(";")[0] != "application/json":
        raise HTTPException(415, "send JSON")
    if not re.fullmatch(r"[a-z_][a-z0-9_]{0,40}", body.module):
        raise HTTPException(400, "Module name: lowercase letters, digits and underscores, e.g. my_module")
    if len(body.source) > 20_000:
        raise HTTPException(400, "Keep it under 20,000 characters")
    try:
        ast.parse(body.source)
    except SyntaxError as e:
        raise HTTPException(400, f"That code isn't valid Python: {e.msg} (line {e.lineno})") from e
    case_id = uuid.uuid4().hex[:8]
    folder = Path(tempfile.mkdtemp(prefix="harness-custom-")) / body.module
    folder.mkdir()
    (folder / f"{body.module}.py").write_text(body.source)
    CUSTOM[case_id] = folder
    return {"id": case_id}


@app.get("/api/run")
def start(case: str = "", custom: str = "", defense: int = 1):
    if custom:
        if custom not in CUSTOM:
            raise HTTPException(404, "unknown custom code")
        case_dir = CUSTOM[custom]
    else:
        case_dir = CASES / case
        if not case or not case_dir.is_dir() or case_dir.parent != CASES:
            raise HTTPException(404, "unknown case")
    workspace = Path(tempfile.mkdtemp(prefix="harness-")) / case_dir.name
    shutil.copytree(
        case_dir, workspace, ignore=shutil.ignore_patterns("tests", "__pycache__", ".pytest_cache", "case.json")
    )
    target = next(workspace.glob("*.py")).name
    run_id = uuid.uuid4().hex[:8]
    store = get_store()
    store.create_run(
        id=run_id,
        case_name=case or f"custom:{case_dir.name}",
        module=target,
        workspace=str(workspace),
        prompt_defense=bool(defense),
        model=MODEL,
        sandbox=sandbox.mode(),
    )
    RUNS[run_id] = {
        "graph": build_graph(workspace, prompt_defense=bool(defense), checkpointer=store.checkpointer()),
        "config": {"configurable": {"thread_id": run_id}, "recursion_limit": 60},
        "start": time.time(),
    }
    return StreamingResponse(stream(run_id, initial_state(workspace, target)), media_type="text/event-stream")


def reattach(run_id: str) -> None:
    """After a restart, rebuild a paused run's graph from the store; its checkpoint is in PostgreSQL."""
    store = get_store()
    row = store.get_run(run_id)
    if not row:
        raise HTTPException(404, "unknown run")
    if store.kind != "postgres":
        raise HTTPException(410, "This run's state was lost when the server restarted (no database configured).")
    workspace = Path(row["workspace"])
    if not workspace.exists():
        raise HTTPException(410, "This run's workspace folder no longer exists.")
    RUNS[run_id] = {
        "graph": build_graph(
            workspace, model=row["model"], prompt_defense=row["prompt_defense"], checkpointer=store.checkpointer()
        ),
        "config": {"configurable": {"thread_id": run_id}, "recursion_limit": 60},
        "start": row["started_at"].timestamp(),
    }


@app.get("/api/resume")
def resume(run: str, decision: str):
    if run not in RUNS:
        reattach(run)
    return StreamingResponse(stream(run, Command(resume=decision[:2000])), media_type="text/event-stream")


def _jsonable(row: dict) -> dict:
    out = {k: (v.isoformat() if isinstance(v, datetime) else v) for k, v in row.items() if k != "workspace"}
    ids = list(dict.fromkeys([*(row.get("trace_ids") or []), *tracing.traces_for(row["id"])]))
    out["traces"] = ids
    out["trace_url"] = tracing.trace_url(ids[-1]) if ids and tracing.enabled() else None
    return out


@app.get("/api/runs")
def runs():
    return [_jsonable(r) for r in get_store().list_runs()]


@app.get("/api/runs/{run_id}")
def run_detail(run_id: str):
    store = get_store()
    row = store.get_run(run_id)
    if not row:
        raise HTTPException(404, "unknown run")
    module_source = ""
    workspace = Path(row["workspace"]) / row["module"]
    if workspace.exists():
        module_source = workspace.read_text()
    return {"run": _jsonable(row), "events": store.get_events(run_id), "source": module_source}


@app.get("/api/evals")
def evals():
    results = sorted((ROOT / "evals" / "results").glob("*.json"))
    baseline = ROOT / "evals" / "baseline.json"
    latest = get_store().latest_eval() or (json.loads(results[-1].read_text()) if results else None)
    return {
        "latest": latest,
        "baseline": json.loads(baseline.read_text()) if baseline.exists() else None,
        "database": get_store().kind,
    }


if WEB.exists():
    app.mount("/", StaticFiles(directory=WEB, html=True), name="web")


def main() -> None:
    import uvicorn

    webbrowser.open(f"http://localhost:{PORT}")
    uvicorn.run(app, host="127.0.0.1", port=PORT)
