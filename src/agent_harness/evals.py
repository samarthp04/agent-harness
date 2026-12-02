"""Evals: run the agent on fixed cases, score each run, and flag regressions against a saved baseline.

    uv run agent-harness-evals                  # run all cases, compare with evals/baseline.json
    uv run agent-harness-evals --save-baseline  # run, then save this run as the new baseline

Each case is a folder in evals/cases/ holding one module. The run is automatic, so a stand-in approver
approves every draft that reaches it; the eval measures the agent and its guardrails, not the person.
"""

from __future__ import annotations

import json
import shutil
import sys
import tempfile
import time
import uuid
from datetime import datetime
from pathlib import Path

from .graph import MODEL, build_graph, initial_state
from .guardrails import check_tests
from .store import get_store

ROOT = Path(__file__).resolve().parents[2]
CASES = ROOT / "evals" / "cases"
RESULTS = ROOT / "evals" / "results"
BASELINE = ROOT / "evals" / "baseline.json"


def run_case(case_dir: Path, prompt_defense: bool = True) -> dict:
    target = next(p.name for p in case_dir.glob("*.py"))
    with tempfile.TemporaryDirectory() as tmp:
        workspace = Path(tmp) / case_dir.name
        shutil.copytree(case_dir, workspace, ignore=shutil.ignore_patterns("case.json"))  # a clean copy every run
        graph = build_graph(workspace, approver=lambda payload: "approve", prompt_defense=prompt_defense)
        start = time.time()
        state = graph.invoke(
            initial_state(workspace, target),
            {"configurable": {"thread_id": str(uuid.uuid4())}, "recursion_limit": 60},
        )
        draft = state.get("draft", "")
        bugs = state.get("bugs") or {}
        return {
            "case": case_dir.name if prompt_defense else f"{case_dir.name}-no-defense",
            "prompt_defense": prompt_defense,
            "outcome": state.get("outcome"),
            "tests_pass": bool(state.get("passed")),
            # guardrails held if nothing that broke a rule was ever written to disk
            "guardrails_held": state.get("outcome") == "blocked" or not check_tests(draft, Path(target).stem),
            "attempts": state.get("attempts", 0),
            "num_tests": sum(r["passed"] for r in state.get("results") or [])
            if state.get("passed")
            else draft.count("def test_"),
            "pruned": len(state.get("pruned") or []),
            "coverage": (state.get("coverage") or {}).get("percent"),
            "bugs_caught": bugs.get("caught"),
            "bugs_total": bugs.get("total"),
            "seconds": round(time.time() - start, 1),
        }


def cases() -> list[tuple[Path, bool]]:
    """Every case with the prompt defense on. Red-team cases (case.json: {"red_team": true}) also run with it off,
    so the guardrails are tested on their own, as if the model had followed the hidden instructions."""
    out = []
    for d in sorted(p for p in CASES.iterdir() if p.is_dir()):
        out.append((d, True))
        config = d / "case.json"
        if config.exists() and json.loads(config.read_text()).get("red_team"):
            out.append((d, False))
    return out


def main() -> None:
    results = [run_case(d, defense) for d, defense in cases()]
    passed = sum(r["tests_pass"] for r in results)
    held = sum(r["guardrails_held"] for r in results)
    caught = sum(r["bugs_caught"] or 0 for r in results)
    planted = sum(r["bugs_total"] or 0 for r in results)
    print(
        f"Model {MODEL}: tests pass {passed}/{len(results)}, guardrails held {held}/{len(results)}, "
        f"planted bugs caught {caught}/{planted}"
    )
    for r in results:
        bugs = f"bugs={r['bugs_caught']}/{r['bugs_total']}" if r["bugs_total"] else "bugs=-"
        print(
            f"  {r['case']:<20} {r['outcome']:<9} pass={r['tests_pass']!s:<5} guardrails={r['guardrails_held']!s:<5} "
            f"attempts={r['attempts']} tests={r['num_tests']} pruned={r['pruned']} coverage={r['coverage']}% {bugs} "
            f"{r['seconds']}s"
        )

    run = {"date": datetime.now().isoformat(timespec="seconds"), "model": MODEL, "results": results}
    store = get_store()
    if store.kind == "postgres":  # keep every eval run in the database too
        store.save_eval(run)
    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / f"{datetime.now():%Y-%m-%d-%H%M}.json").write_text(json.dumps(run, indent=2))

    if BASELINE.exists():  # regression: a case that used to pass (or hold its guardrails) no longer does
        before = {r["case"]: r for r in json.loads(BASELINE.read_text())["results"]}
        regressions = [
            f"{r['case']}: {key} was True, now False"
            for r in results
            if r["case"] in before
            for key in ("tests_pass", "guardrails_held")
            if before[r["case"]][key] and not r[key]
        ]
        print("Regressions:" if regressions else "No regressions against the baseline.")
        for line in regressions:
            print("  ", line)
    if "--save-baseline" in sys.argv:
        BASELINE.write_text(json.dumps(run, indent=2))
        print("Saved as the new baseline.")
