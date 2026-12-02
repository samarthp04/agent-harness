"""Bug check (mutation testing): plant small bugs in the module and see whether the tests catch them.

Passing tests prove little on their own: a test that checks nothing also passes. So after the tests pass,
the harness makes copies of the module, each with one deliberate bug ("mutant"), for example `a + b` changed
to `a - b`, `<=` changed to `<`, or an error check removed. It runs the approved tests against every copy.
A good test suite fails on a bugged copy (the bug is "caught"). The share caught is the bug-catch score.
"""

from __future__ import annotations

import ast
import copy
import shutil
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import sandbox

MAX_MUTANTS = 16

BINOP_SWAP = {
    ast.Add: ast.Sub,
    ast.Sub: ast.Add,
    ast.Mult: ast.Div,
    ast.Div: ast.Mult,
    ast.FloorDiv: ast.Mult,
    ast.Mod: ast.FloorDiv,
    ast.Pow: ast.Mult,
}
CMP_SWAP = {
    ast.Eq: ast.NotEq,
    ast.NotEq: ast.Eq,
    ast.Lt: ast.LtE,
    ast.LtE: ast.Lt,
    ast.Gt: ast.GtE,
    ast.GtE: ast.Gt,
    ast.In: ast.NotIn,
    ast.NotIn: ast.In,
    ast.Is: ast.IsNot,
    ast.IsNot: ast.Is,
}
BOOL_SWAP = {ast.And: ast.Or, ast.Or: ast.And}
METHOD_SWAP = {
    "upper": "lower",
    "lower": "upper",
    "startswith": "endswith",
    "endswith": "startswith",
    "lstrip": "rstrip",
    "rstrip": "lstrip",
}
BUILTIN_SWAP = {"min": "max", "max": "min", "any": "all", "all": "any"}


def _mutate(node: ast.AST) -> tuple[ast.AST, str] | None:
    """Return (bugged copy of node, plain description) if this node can carry a planted bug."""
    new = copy.deepcopy(node)
    if isinstance(node, (ast.BinOp, ast.AugAssign)) and type(node.op) in BINOP_SWAP:
        new.op = BINOP_SWAP[type(node.op)]()
        return new, "changed an arithmetic operator"
    if isinstance(node, ast.Compare) and type(node.ops[0]) in CMP_SWAP:
        new.ops[0] = CMP_SWAP[type(node.ops[0])]()
        return new, "changed a comparison"
    if isinstance(node, ast.BoolOp) and type(node.op) in BOOL_SWAP:
        new.op = BOOL_SWAP[type(node.op)]()
        return new, "swapped and/or"
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
        return new.operand, "dropped a not"
    if isinstance(node, ast.Constant) and isinstance(node.value, bool):
        new.value = not node.value
        return new, "flipped True/False"
    if isinstance(node, ast.Constant) and type(node.value) in (int, float):
        new.value = 1 if node.value == 0 else node.value + 1
        return new, "changed a number"
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        new.value = f"XX{node.value}XX"
        return new, "changed a text value"
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
        if node.func.attr in METHOD_SWAP:
            new.func.attr = METHOD_SWAP[node.func.attr]
            return new, "swapped a method"
        if node.func.attr == "strip" and not node.args:
            return new.func.value, "removed a strip()"
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in BUILTIN_SWAP:
        new.func.id = BUILTIN_SWAP[node.func.id]
        return new, "swapped a built-in"
    if (
        isinstance(node, ast.Return)
        and node.value is not None
        and not (isinstance(node.value, ast.Constant) and node.value.value is None)
    ):
        new.value = ast.Constant(None)
        return new, "returned None instead"
    if isinstance(node, ast.Raise):
        return ast.Pass(), "removed an error check"
    return None


def _candidates(tree: ast.Module) -> list[int]:
    """Indexes (in ast.walk order) of nodes that can be mutated, skipping docstrings, annotations,
    error-message text and format specs (changing those wouldn't be a real bug)."""
    skip = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Raise):
            skip.update(id(n) for n in ast.walk(node) if isinstance(n, ast.Constant) and isinstance(n.value, str))
        if isinstance(node, ast.FormattedValue) and node.format_spec is not None:
            skip.update(id(n) for n in ast.walk(node.format_spec))
        body = getattr(node, "body", None)
        if (
            isinstance(body, list)
            and body
            and isinstance(body[0], ast.Expr)
            and isinstance(body[0].value, ast.Constant)
        ):
            skip.add(id(body[0].value))  # docstring
        for attr in ("annotation", "returns"):
            if getattr(node, attr, None) is not None:
                skip.update(id(n) for n in ast.walk(getattr(node, attr)))
    return [i for i, n in enumerate(ast.walk(tree)) if id(n) not in skip and _mutate(n)]


class _Replace(ast.NodeTransformer):
    def __init__(self, target: ast.AST, replacement: ast.AST):
        self.target, self.replacement = target, replacement

    def visit(self, node):
        if node is self.target:
            return ast.copy_location(self.replacement, node)
        return super().visit(node)


def make_mutants(source: str) -> list[dict]:
    """Every planted-bug version of the source (up to MAX_MUTANTS, spread evenly through the file)."""
    tree = ast.parse(source)
    lines = source.splitlines()
    picks = _candidates(tree)
    if len(picks) > MAX_MUTANTS:
        step = len(picks) / MAX_MUTANTS
        picks = [picks[int(i * step)] for i in range(MAX_MUTANTS)]
    mutants = []
    for index in picks:
        fresh = ast.parse(source)
        node = list(ast.walk(fresh))[index]
        replacement, label = _mutate(node)
        after = ast.unparse(replacement)
        in_fstring = any(isinstance(n, ast.JoinedStr) and node in n.values for n in ast.walk(fresh))
        if in_fstring:  # literal text inside an f-string is written without quotes
            after = replacement.value.replace("{", "{{").replace("}", "}}")
        if node.lineno == node.end_lineno:  # show the whole line, with only the changed part replaced
            raw = lines[node.lineno - 1].encode()
            before = raw.decode().strip()
            after = (raw[: node.col_offset] + after.encode() + raw[node.end_col_offset :]).decode().strip()
        else:
            before, after = ast.unparse(node).splitlines()[0], after.splitlines()[0]
        bugged = ast.fix_missing_locations(_Replace(node, replacement).visit(fresh))
        mutants.append(
            {"line": node.lineno, "label": label, "before": before, "after": after, "source": ast.unparse(bugged)}
        )
    return sorted(mutants, key=lambda m: m["line"])


def _caught(workspace: Path, module_file: str, mutant: dict) -> bool:
    with tempfile.TemporaryDirectory() as tmp:
        copy_dir = Path(tmp) / "ws"
        shutil.copytree(
            workspace, copy_dir, ignore=shutil.ignore_patterns("__pycache__", ".pytest_cache", ".coverage*")
        )
        (copy_dir / module_file).write_text(mutant["source"])
        run = sandbox.run_pytest(copy_dir, ["-x", "-q", "-p", "no:warnings", "-p", "no:cacheprovider"], timeout=30)
        # a failing run (or a hang, reported as exit code 124) means the tests noticed the planted bug
        return run.returncode != 0


def bug_check(workspace: Path, module_file: str) -> dict:
    """Run the approved tests against every planted-bug copy of the module. Returns the score and each bug."""
    mutants = make_mutants((workspace / module_file).read_text())
    with ThreadPoolExecutor(max_workers=4) as pool:
        caught = list(pool.map(lambda m: _caught(workspace, module_file, m), mutants))
    bugs = [
        {k: m[k] for k in ("line", "label", "before", "after")} | {"caught": c}
        for m, c in zip(mutants, caught, strict=True)
    ]
    return {"total": len(bugs), "caught": sum(caught), "bugs": bugs}
