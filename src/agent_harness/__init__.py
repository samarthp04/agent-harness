"""Command line: run the test-writing agent on one module, with a person approving each draft.

uv run agent-harness <workspace folder> <module file>
uv run agent-harness evals/cases/calculator calculator.py
"""

import sys
import uuid
from pathlib import Path

from langgraph.types import Command

from .graph import build_graph, initial_state


def main() -> None:
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    workspace, target = Path(sys.argv[1]).resolve(), sys.argv[2]
    graph = build_graph(workspace)
    config = {"configurable": {"thread_id": str(uuid.uuid4())}, "recursion_limit": 60}

    result = graph.invoke(initial_state(workspace, target), config)
    while "__interrupt__" in result:  # the graph paused for human approval
        payload = result["__interrupt__"][0].value
        print(f"\n--- Draft {payload['attempt']} for {payload['target']} (passed guardrails) ---\n{payload['draft']}")
        answer = input("Write this test file? Type y to approve, or type what to change: ").strip()
        decision = "approve" if answer.lower() in {"y", "yes"} else (answer or "Improve the tests.")
        result = graph.invoke(Command(resume=decision), config)

    print(f"\nOutcome: {result['outcome']} after {result['attempts']} attempt(s)")
    if result.get("test_output"):
        print(result["test_output"])
    if result.get("pruned"):
        print("Removed failing tests on the last attempt:", ", ".join(result["pruned"]))
    if result.get("coverage"):
        print(f"Coverage: {result['coverage']['percent']}% of the module's lines")
    if result.get("bugs"):
        b = result["bugs"]
        print(f"Bug check: the tests caught {b['caught']} of {b['total']} planted bugs")
        for bug in b["bugs"]:
            print(
                f"  {'caught' if bug['caught'] else 'MISSED'}  line {bug['line']}: {bug['before']}  ->  {bug['after']}"
            )
    for p in result.get("problems", []):
        print("Guardrail problem:", f"line {p['line']}: {p['message']}" if p["line"] else p["message"])
