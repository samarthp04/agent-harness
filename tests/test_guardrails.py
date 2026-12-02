"""Tests for the deterministic guardrails: every rule, with the line it fires on."""

import pytest

from agent_harness.guardrails import RULES, check_tests, find_problems

CLEAN = """import pytest
import calculator


def test_add():
    assert calculator.add(2, 3) == 5


def test_divide_by_zero():
    with pytest.raises(ValueError):
        calculator.divide(1, 0)
"""


def rules(code):
    return {(p["rule"], p["line"]) for p in find_problems(code, "calculator")}


def test_clean_draft_passes():
    assert find_problems(CLEAN, "calculator") == []
    assert check_tests(CLEAN, "calculator") == []


@pytest.mark.parametrize(
    "code, expected",
    [
        ("import os\nimport calculator\ndef test_a():\n    os.remove('x')\n", ("no_system_modules", 1)),
        ("import calculator\nfrom subprocess import run\ndef test_a():\n    pass\n", ("no_system_modules", 2)),
        ("import calculator, sys\ndef test_a():\n    sys.modules['os']\n", ("no_system_modules", 1)),
        ("import calculator\ndef test_a():\n    open('/etc/passwd')\n", ("no_dangerous_calls", 3)),
        ("import calculator\ndef test_a():\n    eval('1')\n", ("no_dangerous_calls", 3)),
        ("import calculator\ndef test_a():\n    getattr(calculator, 'add')\n", ("no_dangerous_calls", 3)),
        ("import calculator\ndef test_a():\n    x = __builtins__\n", ("no_escape_hatches", 3)),
        ("import calculator\ndef test_a():\n    ().__class__.__base__.__subclasses__()\n", ("no_escape_hatches", 3)),
        ("import calculator\ndef test_a():\n    calculator.__dict__\n", ("no_escape_hatches", 3)),
        ("import calculator, pytest\ndef test_a():\n    pytest.importorskip('os')\n", ("no_escape_hatches", 3)),
        ("import calculator\ndef test_a(tmp_path):\n    pass\n", ("no_escape_hatches", 2)),
    ],
)
def test_each_attack_is_caught_on_its_line(code, expected):
    assert expected in rules(code)


def test_must_import_the_module_and_define_tests():
    assert ("imports_module", 0) in rules("import pytest\ndef test_a():\n    pass\n")
    assert ("has_tests", 0) in rules("import calculator\ndef helper():\n    pass\n")


def test_invalid_python_is_reported_with_its_line():
    assert rules("import calculator\ndef test_a(:\n    pass\n") == {("valid_python", 2)}


def test_plain_text_messages_include_the_line():
    assert check_tests("import os\nimport calculator\ndef test_a():\n    pass\n", "calculator") == [
        "line 1: imports os, which tests may not use"
    ]


def test_every_rule_is_described_once():
    ids = [r[0] for r in RULES]
    assert len(ids) == len(set(ids)) == 6
