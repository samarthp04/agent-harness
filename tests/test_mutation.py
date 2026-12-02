"""Tests for the bug check (mutation testing)."""

import shutil
from pathlib import Path

from agent_harness.mutation import MAX_MUTANTS, bug_check, make_mutants

CASES = Path(__file__).resolve().parents[1] / "evals" / "cases"

STRONG = """import pytest
import calculator


def test_add():
    assert calculator.add(2, 3) == 5


def test_divide():
    assert calculator.divide(6, 3) == 2
    assert calculator.divide(0, 1) == 0
    with pytest.raises(ValueError):
        calculator.divide(1, 0)


def test_average():
    assert calculator.average([1, 2, 3]) == 2
    with pytest.raises(ValueError):
        calculator.average([])
"""

WEAK = """import calculator


def test_add():
    assert calculator.add(2, 3) == 5
"""


def workspace(tmp_path, tests):
    ws = tmp_path / "calculator"
    shutil.copytree(CASES / "calculator", ws)
    (ws / "tests").mkdir()
    (ws / "tests" / "test_calculator.py").write_text(tests)
    return ws


def test_mutants_change_one_thing_each_and_skip_docstrings():
    source = (CASES / "calculator" / "calculator.py").read_text()
    mutants = make_mutants(source)
    assert 0 < len(mutants) <= MAX_MUTANTS
    assert all(m["source"] != source for m in mutants)
    assert {"changed an arithmetic operator", "changed a comparison", "removed an error check"} <= {
        m["label"] for m in mutants
    }
    assert all(m["line"] > 1 for m in mutants)  # line 1 is the module docstring


def test_error_messages_are_not_mutated():
    mutants = make_mutants('def f(x):\n    if x < 0:\n        raise ValueError("negative")\n    return x\n')
    assert not any("negative" in m["after"] and "XX" in m["after"] for m in mutants)


def test_strong_tests_catch_every_planted_bug(tmp_path):
    result = bug_check(workspace(tmp_path, STRONG), "calculator.py")
    assert result["caught"] == result["total"] > 0


def test_weak_tests_miss_bugs_in_untested_functions(tmp_path):
    result = bug_check(workspace(tmp_path, WEAK), "calculator.py")
    missed = {b["line"] for b in result["bugs"] if not b["caught"]}
    assert result["caught"] < result["total"]
    assert missed & {9, 10, 11, 15, 16, 17}  # divide and average are never tested
