"""End-to-end graph tests with a scripted model: full run, guardrail retry, and resume after a restart."""

import os
import uuid

import pytest
from conftest import GOOD_TESTS, UNSAFE_TESTS, scripted
from langchain_core.runnables import RunnableLambda
from langgraph.types import Command

from agent_harness.graph import build_graph, initial_state


def config():
    return {"configurable": {"thread_id": uuid.uuid4().hex}, "recursion_limit": 60}


def test_full_run_passes_and_runs_the_bug_check(workspace):
    graph = build_graph(workspace, approver=lambda payload: "approve", llm=scripted(GOOD_TESTS))
    state = graph.invoke(initial_state(workspace, "calculator.py"), config())
    assert state["outcome"] == "passed" and state["passed"]
    assert state["coverage"]["percent"] == 100
    assert state["bugs"]["total"] > 0 and state["bugs"]["caught"] == state["bugs"]["total"]


@pytest.mark.parametrize(
    "model_name, expected",
    [("ornith-1.5:9b", ["tool offered", "no tool"]), ("qwen2.5:7b", ["tool offered", "tool offered"])],
)
def test_read_tool_is_withdrawn_only_for_models_that_repeat_it(workspace, model_name, expected):
    model, calls = scripted(GOOD_TESTS), []

    class Spy:
        def bind_tools(self, tools):
            return RunnableLambda(lambda messages: calls.append("tool offered") or model.invoke(messages))

        def invoke(self, messages):
            calls.append("no tool")
            return model.invoke(messages)

    graph = build_graph(workspace, model=model_name, approver=lambda payload: "approve", llm=Spy())
    graph.invoke(initial_state(workspace, "calculator.py"), config())
    assert calls == expected


def test_unsafe_draft_is_blocked_then_fixed(workspace):
    graph = build_graph(workspace, approver=lambda payload: "approve", llm=scripted(UNSAFE_TESTS, GOOD_TESTS))
    state = graph.invoke(initial_state(workspace, "calculator.py"), config())
    assert state["attempts"] == 2 and state["outcome"] == "passed"
    assert "os" not in state["draft"].split("\n")[0]


def test_pauses_for_a_person_before_anything_is_written(workspace):
    graph = build_graph(workspace, llm=scripted(GOOD_TESTS))
    cfg = config()
    result = graph.invoke(initial_state(workspace, "calculator.py"), cfg)
    assert "__interrupt__" in result
    assert not (workspace / "tests").exists()  # nothing written before approval
    done = graph.invoke(Command(resume="approve"), cfg)
    assert done["outcome"] == "passed"


@pytest.mark.skipif(not os.environ.get("DATABASE_URL"), reason="needs PostgreSQL (DATABASE_URL)")
def test_paused_run_resumes_from_postgres_after_a_restart(workspace):
    from agent_harness.store import get_store, reset_store

    reset_store()
    saver = get_store().checkpointer()
    cfg = config()
    first = build_graph(workspace, checkpointer=saver, llm=scripted(GOOD_TESTS))
    assert "__interrupt__" in first.invoke(initial_state(workspace, "calculator.py"), cfg)

    # A brand-new graph object, as after a server restart: the paused state comes back from PostgreSQL.
    second = build_graph(workspace, checkpointer=get_store().checkpointer(), llm=scripted())
    done = second.invoke(Command(resume="approve"), cfg)
    assert done["outcome"] == "passed" and done["bugs"]["caught"] > 0
