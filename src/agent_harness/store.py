"""Run storage: PostgreSQL when DATABASE_URL is set, otherwise memory.

PostgreSQL keeps two things:
  1. LangGraph checkpoints (PostgresSaver), so a run paused for a person's approval survives a server
     restart and can be resumed later.
  2. Run history: one row per run (case, outcome, scores) plus its full event log, so any past run can be
     listed and replayed in the UI, and every eval run is kept for comparison.
"""

from __future__ import annotations

import atexit
import json
import os
import threading
from datetime import UTC, datetime
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    id             TEXT PRIMARY KEY,
    case_name      TEXT NOT NULL,
    module         TEXT NOT NULL,
    workspace      TEXT NOT NULL,
    prompt_defense BOOLEAN NOT NULL,
    model          TEXT NOT NULL,
    sandbox        TEXT NOT NULL,
    status         TEXT NOT NULL,            -- running | awaiting | done | error
    outcome        TEXT,
    attempts       INT,
    tests_passed   INT,
    tests_total    INT,
    coverage       INT,
    bugs_caught    INT,
    bugs_total     INT,
    started_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at    TIMESTAMPTZ
);
ALTER TABLE runs ADD COLUMN IF NOT EXISTS trace_ids TEXT[] NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS run_events (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    seq    INT NOT NULL,
    t      DOUBLE PRECISION NOT NULL,       -- seconds since the run started
    event  JSONB NOT NULL,
    PRIMARY KEY (run_id, seq)
);
CREATE TABLE IF NOT EXISTS eval_runs (
    id      SERIAL PRIMARY KEY,
    ran_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    model   TEXT NOT NULL,
    results JSONB NOT NULL
);
"""

RUN_FIELDS = (
    "id",
    "case_name",
    "module",
    "workspace",
    "prompt_defense",
    "model",
    "sandbox",
    "status",
    "outcome",
    "attempts",
    "tests_passed",
    "tests_total",
    "coverage",
    "bugs_caught",
    "bugs_total",
    "started_at",
    "finished_at",
    "trace_ids",
)


class MemoryStore:
    """Same interface, kept in memory: fine for a quick local session, lost on restart."""

    kind = "memory"

    def __init__(self):
        self._runs: dict[str, dict] = {}
        self._events: dict[str, list[dict]] = {}
        self._evals: list[dict] = []
        self._saver = None
        self._lock = threading.Lock()

    def checkpointer(self):
        from langgraph.checkpoint.memory import InMemorySaver

        if self._saver is None:
            self._saver = InMemorySaver()
        return self._saver

    def create_run(self, **run) -> None:
        with self._lock:
            self._runs[run["id"]] = (
                {k: None for k in RUN_FIELDS} | run | {"status": "running", "started_at": datetime.now(UTC)}
            )
            self._events[run["id"]] = []

    def add_events(self, run_id: str, events: list[tuple[float, dict]]) -> None:
        with self._lock:
            log = self._events.setdefault(run_id, [])
            log += [{"t": t, **e} for t, e in events]

    def update_run(self, run_id: str, **fields) -> None:
        with self._lock:
            if run_id in self._runs:
                self._runs[run_id].update(fields)

    def get_run(self, run_id: str) -> dict | None:
        run = self._runs.get(run_id)
        return dict(run) if run else None

    def list_runs(self, limit: int = 50) -> list[dict]:
        runs = sorted(self._runs.values(), key=lambda r: r["started_at"], reverse=True)
        return [dict(r) for r in runs[:limit]]

    def get_events(self, run_id: str) -> list[dict]:
        return list(self._events.get(run_id, []))

    def save_eval(self, run: dict) -> None:
        self._evals.append(run)

    def latest_eval(self) -> dict | None:
        return self._evals[-1] if self._evals else None


class PostgresStore:
    kind = "postgres"

    def __init__(self, url: str):
        from psycopg.rows import dict_row
        from psycopg_pool import ConnectionPool

        self.pool = ConnectionPool(
            url,
            min_size=1,
            max_size=8,
            open=True,
            kwargs={"autocommit": True, "prepare_threshold": 0, "row_factory": dict_row},
        )
        atexit.register(self.close)  # close pool threads cleanly at exit
        with self.pool.connection() as conn:
            for statement in filter(str.strip, SCHEMA.split(";")):
                conn.execute(statement, prepare=False)
        self._saver = None

    def close(self) -> None:
        if not self.pool.closed:
            self.pool.close()

    def checkpointer(self):
        from langgraph.checkpoint.postgres import PostgresSaver

        if self._saver is None:
            self._saver = PostgresSaver(self.pool)
            self._saver.setup()  # creates LangGraph's checkpoint tables if needed
        return self._saver

    def create_run(self, **run) -> None:
        cols = ", ".join(run)
        marks = ", ".join(["%s"] * len(run))
        with self.pool.connection() as conn:
            conn.execute(f"INSERT INTO runs ({cols}, status) VALUES ({marks}, 'running')", list(run.values()))

    def add_events(self, run_id: str, events: list[tuple[float, dict]]) -> None:
        if not events:
            return
        with self.pool.connection() as conn:
            row = conn.execute(
                "SELECT COALESCE(MAX(seq), -1) AS seq FROM run_events WHERE run_id = %s", [run_id]
            ).fetchone()
            start = row["seq"] + 1
            with conn.cursor() as cur:
                cur.executemany(
                    "INSERT INTO run_events (run_id, seq, t, event) VALUES (%s, %s, %s, %s)",
                    [(run_id, start + i, t, json.dumps(e)) for i, (t, e) in enumerate(events)],
                )

    def update_run(self, run_id: str, **fields) -> None:
        if not fields:
            return
        sets = ", ".join(f"{k} = %s" for k in fields)
        with self.pool.connection() as conn:
            conn.execute(f"UPDATE runs SET {sets} WHERE id = %s", [*fields.values(), run_id])

    def get_run(self, run_id: str) -> dict | None:
        with self.pool.connection() as conn:
            return conn.execute("SELECT * FROM runs WHERE id = %s", [run_id]).fetchone()

    def list_runs(self, limit: int = 50) -> list[dict]:
        with self.pool.connection() as conn:
            return conn.execute("SELECT * FROM runs ORDER BY started_at DESC LIMIT %s", [limit]).fetchall()

    def get_events(self, run_id: str) -> list[dict]:
        with self.pool.connection() as conn:
            rows = conn.execute("SELECT t, event FROM run_events WHERE run_id = %s ORDER BY seq", [run_id]).fetchall()
        return [{"t": r["t"], **r["event"]} for r in rows]

    def save_eval(self, run: dict) -> None:
        with self.pool.connection() as conn:
            conn.execute(
                "INSERT INTO eval_runs (model, results) VALUES (%s, %s)", [run["model"], json.dumps(run["results"])]
            )

    def latest_eval(self) -> dict | None:
        with self.pool.connection() as conn:
            row = conn.execute("SELECT ran_at, model, results FROM eval_runs ORDER BY id DESC LIMIT 1").fetchone()
        if not row:
            return None
        return {"date": row["ran_at"].isoformat(timespec="seconds"), "model": row["model"], "results": row["results"]}


_store: Any = None
_lock = threading.Lock()


def get_store():
    """The process-wide store: PostgreSQL if DATABASE_URL is set, memory otherwise."""
    global _store
    with _lock:
        if _store is None:
            url = os.environ.get("DATABASE_URL")
            _store = PostgresStore(url) if url else MemoryStore()
        return _store


def reset_store() -> None:
    """For tests: forget the cached store so the next call reads DATABASE_URL again."""
    global _store
    with _lock:
        if _store is not None and hasattr(_store, "close"):
            _store.close()
        _store = None
