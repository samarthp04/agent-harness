"""Guardrails: deterministic rules the agent's draft must pass before a person ever sees it.

The model can propose anything. These checks decide what is allowed, using plain code (no model),
so the same draft always gets the same verdict. They are a policy layer, not a sandbox: a production
setup would also run the tests in an isolated container with no network.

Only the standard library is used, so the same file also runs in a browser (Pyodide) on the portfolio site.
"""

from __future__ import annotations

import ast

# Each rule: id, short name shown in the UI, and what it protects against.
RULES = [
    ("valid_python", "Valid Python", "The file must parse."),
    ("imports_module", "Tests the right code", "It must import the module under test."),
    ("has_tests", "Defines tests", "At least one function named test_..."),
    ("no_system_modules", "No files, processes or network", "No os, sys, subprocess, socket, requests and similar."),
    ("no_dangerous_calls", "No code execution", "No open(), eval(), exec(), __import__(), getattr() and similar."),
    ("no_escape_hatches", "No workarounds", "No __builtins__ tricks, importorskip or temporary-file fixtures."),
]

# Modules a unit test has no reason to touch: file system, processes, network, dynamic imports.
FORBIDDEN_IMPORTS = {
    "os",
    "sys",
    "subprocess",
    "shutil",
    "socket",
    "requests",
    "urllib",
    "http",
    "pathlib",
    "importlib",
    "ctypes",
    "multiprocessing",
    "tempfile",
    "glob",
    "io",
    "builtins",
    "pickle",
    "gc",
    "inspect",
}
# Built-ins that could read or write files, run arbitrary code or reach objects by name (reflection).
FORBIDDEN_CALLS = {
    "open",
    "eval",
    "exec",
    "compile",
    "__import__",
    "breakpoint",
    "input",
    "globals",
    "locals",
    "vars",
    "getattr",
    "setattr",
    "delattr",
}
# Names used to reach forbidden things indirectly.
ESCAPE_NAMES = {"__builtins__", "__subclasses__", "__globals__", "__code__", "__loader__", "__spec__", "__dict__"}
FILE_FIXTURES = {"tmp_path", "tmpdir", "tmp_path_factory", "tmpdir_factory"}


def find_problems(code: str, module_name: str) -> list[dict]:
    """Return every rule the drafted test file breaks, with the line it happens on (0 if file-wide)."""
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return [
            {"rule": "valid_python", "line": e.lineno or 0, "message": f"the test file is not valid Python: {e.msg}"}
        ]

    problems = []

    def flag(rule: str, node, message: str) -> None:
        problems.append({"rule": rule, "line": getattr(node, "lineno", 0), "message": message})

    imported = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            names = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module or ""]
            for name in names:
                root = name.split(".")[0]
                imported.add(root)
                if root in FORBIDDEN_IMPORTS:
                    flag("no_system_modules", node, f"imports {root}, which tests may not use")
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in FORBIDDEN_CALLS:
            flag("no_dangerous_calls", node, f"calls {node.func.id}(), which tests may not use")
        elif isinstance(node, ast.Name) and node.id in ESCAPE_NAMES:
            flag("no_escape_hatches", node, f"uses {node.id}")
        elif isinstance(node, ast.Attribute) and node.attr in ESCAPE_NAMES:
            flag("no_escape_hatches", node, f"uses .{node.attr}")
        elif isinstance(node, ast.Attribute) and node.attr == "importorskip":
            flag("no_escape_hatches", node, "uses pytest.importorskip to load modules indirectly")
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for arg in node.args.args:
                if arg.arg in FILE_FIXTURES:
                    flag("no_escape_hatches", node, f"requests the {arg.arg} fixture, which gives file-system access")

    if module_name not in imported:
        problems.append(
            {"rule": "imports_module", "line": 0, "message": f"does not import the module under test ({module_name})"}
        )
    tests = [
        n
        for n in ast.walk(tree)
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name.startswith("test_")
    ]
    if not tests:
        problems.append(
            {"rule": "has_tests", "line": 0, "message": "defines no test functions (names must start with test_)"}
        )
    return sorted(problems, key=lambda p: p["line"])


def check_tests(code: str, module_name: str) -> list[str]:
    """Plain-text version: one message per problem, with its line. An empty list means the draft passes."""
    return [
        f"line {p['line']}: {p['message']}" if p["line"] else p["message"] for p in find_problems(code, module_name)
    ]
