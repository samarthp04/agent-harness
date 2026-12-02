"""The Docker sandbox: tests run normally, but can't reach the network or write to the filesystem."""

import pytest

from agent_harness import sandbox

pytestmark = pytest.mark.skipif(not sandbox.docker_ready(), reason="needs Docker")


def write_test(workspace, body):
    (workspace / "tests").mkdir(exist_ok=True)
    (workspace / "tests" / "test_calculator.py").write_text("import calculator\n" + body)


def test_passing_tests_pass_with_coverage(workspace, monkeypatch):
    monkeypatch.setenv("HARNESS_SANDBOX", "docker")
    write_test(workspace, "def test_add():\n    assert calculator.add(2, 3) == 5\n")
    run = sandbox.run_pytest(workspace, ["-q"], cov_module="calculator")
    assert run.returncode == 0 and "testcase" in run.junit and "percent_covered" in run.coverage


def test_no_network(workspace, monkeypatch):
    monkeypatch.setenv("HARNESS_SANDBOX", "docker")
    write_test(workspace, "import socket\ndef test_net():\n    socket.create_connection(('1.1.1.1', 53), timeout=3)\n")
    run = sandbox.run_pytest(workspace, ["-q"])
    assert run.returncode != 0 and "Network is unreachable" in run.output


def test_read_only_filesystem(workspace, monkeypatch):
    monkeypatch.setenv("HARNESS_SANDBOX", "docker")
    write_test(workspace, "def test_write():\n    open('/etc/harness', 'w').write('x')\n")
    run = sandbox.run_pytest(workspace, ["-q"])
    assert run.returncode != 0 and "Read-only file system" in run.output


def test_cannot_see_files_on_the_host(workspace, monkeypatch):
    monkeypatch.setenv("HARNESS_SANDBOX", "docker")
    write_test(workspace, "import pathlib\ndef test_home():\n    assert not pathlib.Path('/Users').exists()\n")
    assert sandbox.run_pytest(workspace, ["-q"]).returncode == 0
