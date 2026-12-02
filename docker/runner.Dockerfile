# Sandbox image for agent-written tests: Python + pytest, nothing else.
# Containers from it run with no network, a read-only filesystem and no capabilities (see sandbox.py).
FROM python:3.13-slim
RUN pip install --no-cache-dir "pytest>=8" "pytest-cov>=6" \
 && mkdir -p /work && chmod 1777 /work
WORKDIR /work
USER 65534:65534
