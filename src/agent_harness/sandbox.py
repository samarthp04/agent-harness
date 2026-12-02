"""Sandbox: run agent-written tests in an isolated Docker container.

The guardrails are a policy layer; the sandbox is the enforcement layer. Even if a draft slipped past the
rules, the tests run in a throwaway container with no network, a read-only filesystem, no Linux
capabilities, and limits on memory, CPU and process count.

Nothing is mounted from this computer: the workspace goes in through stdin as a tar archive, and the
results (JUnit XML, coverage JSON, pytest output) come back out through stdout. So the container can't
see or touch any file here, and the setup works the same on any Docker host.

    HARNESS_SANDBOX=docker   always use Docker (fail if it isn't available)
    HARNESS_SANDBOX=local    run pytest directly on this computer (no isolation)
    unset                    Docker when available, otherwise local with a warning
"""

from __future__ import annotations

import functools
import io
import os
import shutil
import subprocess
import sys
import tarfile
from dataclasses import dataclass
from pathlib import Path

IMAGE = "agent-harness-runner"
DOCKERFILE = Path(__file__).resolve().parents[2] / "docker" / "runner.Dockerfile"
MARK = "=====HARNESS-{}====="


@dataclass
class TestRun:
    returncode: int
    output: str  # what pytest printed
    junit: str  # JUnit XML ("" if pytest produced none)
    coverage: str  # coverage JSON ("" if not requested or not produced)


@functools.cache
def docker_ready() -> bool:
    """True if the Docker CLI is installed and a daemon answers."""
    if not shutil.which("docker"):
        return False
    try:
        return subprocess.run(["docker", "info"], capture_output=True, timeout=15).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def mode() -> str:
    """'docker' or 'local', following HARNESS_SANDBOX (see module docstring)."""
    wanted = os.environ.get("HARNESS_SANDBOX", "").lower()
    if wanted == "local":
        return "local"
    if wanted == "docker" or docker_ready():
        return "docker"
    return "local"


def ensure_image() -> None:
    """Build the runner image once, if it isn't there yet."""
    if subprocess.run(["docker", "image", "inspect", IMAGE], capture_output=True).returncode == 0:
        return
    subprocess.run(
        ["docker", "build", "-t", IMAGE, "-f", str(DOCKERFILE), str(DOCKERFILE.parent)],
        check=True,
        capture_output=True,
        timeout=600,
    )


def _tar(workspace: Path) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tar:
        for path in sorted(workspace.rglob("*")):
            if path.is_file() and "__pycache__" not in path.parts and ".pytest_cache" not in path.parts:
                tar.add(path, arcname=str(path.relative_to(workspace)))
    return buf.getvalue()


def _split(stdout: str) -> tuple[str, str, str]:
    """Pull the pytest output, JUnit XML and coverage JSON apart from the container's stdout."""
    out, _, rest = stdout.partition(MARK.format("JUNIT"))
    junit, _, cov = rest.partition(MARK.format("COVERAGE"))
    return out, junit.strip(), cov.strip()


def run_pytest(
    workspace: Path, pytest_args: list[str], *, cov_module: str | None = None, timeout: int = 120
) -> TestRun:
    """Run pytest on the workspace's tests/ folder, in Docker or locally depending on mode()."""
    report = ["--junitxml={dir}/junit.xml"]
    if cov_module:
        report += [f"--cov={cov_module}", "--cov-report=json:{dir}/cov.json"]

    if mode() == "local":
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            args = [a.format(dir=tmp) for a in report]
            result = subprocess.run(
                [sys.executable, "-m", "pytest", *pytest_args, *args, "tests"],
                cwd=workspace,
                capture_output=True,
                text=True,
                timeout=timeout,
            )
            junit = Path(tmp, "junit.xml")
            cov = Path(tmp, "cov.json")
            return TestRun(
                result.returncode,
                result.stdout + result.stderr,
                junit.read_text() if junit.exists() else "",
                cov.read_text() if cov.exists() else "",
            )

    ensure_image()
    args = " ".join(a.format(dir="/tmp") for a in [*pytest_args, *report])
    script = (
        "tar -x -C /work && cd /work && "
        f"python -m pytest {args} tests > /tmp/out.txt 2>&1; code=$?; cat /tmp/out.txt; "
        f"echo '{MARK.format('JUNIT')}'; cat /tmp/junit.xml 2>/dev/null; "
        f"echo '{MARK.format('COVERAGE')}'; cat /tmp/cov.json 2>/dev/null; exit $code"
    )
    cmd = [
        "docker",
        "run",
        "--rm",
        "-i",
        "--network",
        "none",  # no internet, no local network
        "--read-only",
        "--tmpfs",
        "/tmp:rw,size=64m",
        "--tmpfs",
        "/work:rw,size=64m,mode=1777",
        "--memory",
        "512m",
        "--cpus",
        "1",
        "--pids-limit",
        "128",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--user",
        "65534:65534",  # nobody
        "-e",
        "PYTHONDONTWRITEBYTECODE=1",
        "-e",
        "COVERAGE_FILE=/tmp/.coverage",
        IMAGE,
        "sh",
        "-c",
        script,
    ]
    try:
        result = subprocess.run(cmd, input=_tar(workspace), capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return TestRun(124, f"Timed out after {timeout}s in the sandbox.", "", "")
    out, junit, cov = _split(result.stdout.decode(errors="replace"))
    return TestRun(result.returncode, out + result.stderr.decode(errors="replace"), junit, cov)
