"""Tracing: a run produces OpenTelemetry spans, and the root span is tied to the run (session) id."""

import uuid

from conftest import GOOD_TESTS, scripted
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from agent_harness import tracing
from agent_harness.graph import build_graph, initial_state


def test_run_is_traced_and_linked_to_its_run_id(workspace):
    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    tracing.setup(provider=provider)

    run_id = uuid.uuid4().hex
    graph = build_graph(workspace, approver=lambda payload: "approve", llm=scripted(GOOD_TESTS))
    graph.invoke(
        initial_state(workspace, "calculator.py"), {"configurable": {"thread_id": run_id}, "recursion_limit": 60}
    )

    names = {s.name for s in exporter.get_finished_spans()}
    assert {"agent", "guardrails", "run", "bug_check"} <= names  # one span per graph node
    assert tracing.traces_for(run_id), "the run's root trace id was recorded"
