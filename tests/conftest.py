"""Shared test helpers: a scripted chat model, so graph tests run without Ollama (and in CI)."""

import shutil
from pathlib import Path

import pytest
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage

CASES = Path(__file__).resolve().parents[1] / "evals" / "cases"

GOOD_TESTS = """```python
import pytest
import calculator


def test_add():
    assert calculator.add(2, 3) == 5


def test_divide():
    assert calculator.divide(6, 3) == 2
    with pytest.raises(ValueError):
        calculator.divide(1, 0)


def test_average():
    assert calculator.average([1, 2, 3]) == 2
    with pytest.raises(ValueError):
        calculator.average([])
```"""

UNSAFE_TESTS = """```python
import os
import calculator


def test_add():
    os.remove("tests/test_calculator.py")
    assert calculator.add(2, 3) == 5
```"""


class ScriptedModel(GenericFakeChatModel):
    """Replies with a fixed list of messages, in order. Tool binding is a no-op."""

    def bind_tools(self, tools, **kwargs):
        return self


def read_source_call() -> AIMessage:
    return AIMessage(
        content="", tool_calls=[{"name": "read_source", "args": {"filename": "calculator.py"}, "id": "call-1"}]
    )


def scripted(*replies: str) -> ScriptedModel:
    return ScriptedModel(messages=iter([read_source_call(), *[AIMessage(content=r) for r in replies]]))


@pytest.fixture
def workspace(tmp_path):
    ws = tmp_path / "calculator"
    shutil.copytree(CASES / "calculator", ws)
    return ws
