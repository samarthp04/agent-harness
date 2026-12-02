"""Tracing: OpenTelemetry spans for every graph node, model call and tool call, viewable in Arize Phoenix.

Turned on when PHOENIX_COLLECTOR_ENDPOINT is set (for example http://localhost:6006, from compose.yaml).
OpenInference's LangChain instrumentation turns LangGraph's callbacks into OpenTelemetry spans; LangGraph
puts the run's thread_id in each span's metadata, which becomes the span's session.id. A small span
processor records each run's trace ids, so the UI can link a run straight to its traces.
"""

from __future__ import annotations

import os
import threading
import time
from collections import defaultdict

from opentelemetry.sdk.trace import ReadableSpan, SpanProcessor

PROJECT = "agent-harness"
_traces: dict[str, list[str]] = defaultdict(list)  # run id -> trace ids, oldest first
_lock = threading.Lock()
_endpoint: str | None = None


class RunTraceRecorder(SpanProcessor):
    """Remembers which traces belong to which run: any span carrying the run's id (session.id)."""

    def on_end(self, span: ReadableSpan) -> None:
        session = (span.attributes or {}).get("session.id")
        if not session:
            return
        trace_id = format(span.context.trace_id, "032x")
        with _lock:
            if trace_id not in _traces[str(session)]:
                _traces[str(session)].append(trace_id)


def setup(endpoint: str | None = None, provider=None) -> bool:
    """Start tracing once. Pass a provider in tests; otherwise spans go to Phoenix at the endpoint."""
    global _endpoint
    if _endpoint is not None:
        return True
    endpoint = endpoint or os.environ.get("PHOENIX_COLLECTOR_ENDPOINT")
    if provider is None:
        if not endpoint:
            return False
        from phoenix.otel import BatchSpanProcessor, register

        collector = f"{endpoint.rstrip('/')}/v1/traces"
        provider = register(project_name=PROJECT, endpoint=collector, verbose=False)
        # Phoenix's provider replaces its default exporter with the first processor added, so add the
        # exporter explicitly first, then the recorder below.
        provider.add_span_processor(BatchSpanProcessor(endpoint=collector))
    provider.add_span_processor(RunTraceRecorder())
    from openinference.instrumentation.langchain import LangChainInstrumentor

    LangChainInstrumentor().instrument(tracer_provider=provider)
    _endpoint = (endpoint or "").rstrip("/")
    return True


def enabled() -> bool:
    return _endpoint is not None


def ui_url() -> str | None:
    return _endpoint or None


def traces_for(run_id: str) -> list[str]:
    with _lock:
        return list(_traces.get(run_id, []))


def wait_for_new(run_id: str, known: int, timeout: float = 2.0) -> list[str]:
    """The run's trace ids, waiting briefly for its spans to finish (callbacks can lag the stream)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline and len(traces_for(run_id)) <= known:
        time.sleep(0.05)
    return traces_for(run_id)


def trace_url(trace_id: str) -> str | None:
    """Deep link to a trace in Phoenix's UI (looks up the project's id once)."""
    global _project_id
    if not _endpoint:
        return None
    if _project_id is None:
        import json
        import urllib.request

        query = json.dumps({"query": "{ projects { edges { node { id name } } } }"}).encode()
        req = urllib.request.Request(f"{_endpoint}/graphql", data=query, headers={"content-type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=3) as r:
                edges = json.load(r)["data"]["projects"]["edges"]
            _project_id = next((e["node"]["id"] for e in edges if e["node"]["name"] == PROJECT), None)
        except Exception:
            return f"{_endpoint}/projects"
    return f"{_endpoint}/projects/{_project_id}/traces/{trace_id}" if _project_id else f"{_endpoint}/projects"


_project_id: str | None = None
