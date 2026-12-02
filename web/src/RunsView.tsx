import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import RunPanels from "./RunPanels";
import { Approval, LABELS, useRunStream } from "./RunView";
import { initialRun, reduce, type RunState } from "./runState";
import type { HarnessEvent, Meta, RunDetail, RunRow } from "./types";

// Run history from PostgreSQL: every run with its scores. Open one to replay it step by step, or to
// resume it if it's still waiting for approval (its LangGraph checkpoint survives server restarts).

type Action = HarnessEvent | { type: "reset" } | { type: "load"; events: HarnessEvent[] };

function reducer(state: RunState, e: Action): RunState {
  if (e.type === "reset") return initialRun();
  if (e.type === "load") return e.events.reduce(reduce, initialRun());
  return reduce(state, e);
}

const when = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const seconds = (r: RunRow) => (r.finished_at ? Math.round((new Date(r.finished_at).getTime() - new Date(r.started_at).getTime()) / 1000) : null);

function StatusChip({ row }: { row: RunRow }) {
  const label =
    row.status === "done" ? (row.outcome === "passed" ? "✓ passed" : `✗ ${row.outcome}`) : row.status === "awaiting" ? "⏸ waiting for approval" : row.status === "running" ? "● running" : "! error";
  const tone = row.status === "done" ? (row.outcome === "passed" ? "good" : "bad") : row.status === "awaiting" ? "wait" : row.status === "running" ? "info" : "bad";
  return <span className={`run-chip ${tone}`}>{label}</span>;
}

export default function RunsView({ meta }: { meta: Meta | null }) {
  const [rows, setRows] = useState<RunRow[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [run, dispatch] = useReducer(reducer, undefined, initialRun);
  const [replaying, setReplaying] = useState(false);
  const [error, setError] = useState("");
  const timer = useRef<number | undefined>(undefined);
  const listen = useRunStream(dispatch);

  const refresh = useCallback(() => {
    fetch("/api/runs")
      .then((r) => r.json())
      .then(setRows)
      .catch(() => setError("Couldn't load runs."));
  }, []);
  useEffect(refresh, [refresh]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (run.status === "done" || run.status === "error") refresh();
  }, [run.status, refresh]);

  async function open(id: string) {
    window.clearTimeout(timer.current);
    setReplaying(false);
    setSelected(id);
    setError("");
    const r = await fetch(`/api/runs/${id}`);
    if (!r.ok) return setError("Couldn't load that run.");
    const d = (await r.json()) as RunDetail;
    setDetail(d);
    dispatch({ type: "load", events: d.events });
  }

  // Replay the stored events with their real spacing, sped up and with long pauses shortened.
  function replay() {
    if (!detail) return;
    window.clearTimeout(timer.current);
    dispatch({ type: "reset" });
    setReplaying(true);
    const events = detail.events;
    const step = (i: number) => {
      if (i >= events.length) return setReplaying(false);
      dispatch(events[i]);
      const gap = i + 1 < events.length ? Math.min(0.6, Math.max(0, (events[i + 1].t ?? 0) - (events[i].t ?? 0))) : 0;
      timer.current = window.setTimeout(() => step(i + 1), (gap * 1000) / 3);
    };
    step(0);
  }

  const row = rows?.find((r) => r.id === selected) || detail?.run;

  return (
    <div className="runs-page">
      <section className="panel">
        <div className="panel-head">
          <h2>Runs</h2>
          <span className="muted">
            {meta?.database === "postgres" ? "Stored in PostgreSQL. Paused runs can be resumed, even after the server restarts." : "Kept in memory for this session. Set DATABASE_URL to keep them in PostgreSQL."}
          </span>
        </div>
        {error && <p className="form-error">{error}</p>}
        {!rows ? null : rows.length === 0 ? (
          <p className="muted">No runs yet. Start one on the Run tab.</p>
        ) : (
          <div className="table-scroll">
            <table className="eval-table runs-table">
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Code</th>
                  <th>Status</th>
                  <th className="num">Attempts</th>
                  <th className="num">Tests</th>
                  <th className="num">Coverage</th>
                  <th className="num">Bugs caught</th>
                  <th className="num">Time</th>
                  <th>Sandbox</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className={selected === r.id ? "selected" : ""} onClick={() => open(r.id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && open(r.id)}>
                    <td className="muted">{when(r.started_at)}</td>
                    <td>
                      <b>{LABELS[r.case_name] || r.case_name}</b>
                      {!r.prompt_defense && <span className="pill-tag red">defense off</span>}
                    </td>
                    <td>
                      <StatusChip row={r} />
                    </td>
                    <td className="num">{r.attempts ?? "–"}</td>
                    <td className="num">{r.tests_total != null ? `${r.tests_passed}/${r.tests_total}` : "–"}</td>
                    <td className="num">{r.coverage != null ? `${r.coverage}%` : "–"}</td>
                    <td className="num">{r.bugs_total != null ? `${r.bugs_caught}/${r.bugs_total}` : "–"}</td>
                    <td className="num">{seconds(r) != null ? `${seconds(r)} s` : "–"}</td>
                    <td className="muted">{r.sandbox}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {detail && row && (
        <>
          <section className="toolbar panel">
            <div className="picker">
              <span className="picker-label">Run {row.id}</span>
              <b>{LABELS[row.case_name] || row.case_name}</b>
              <StatusChip row={row} />
            </div>
            <div className="toolbar-right">
              {row.status !== "awaiting" && (
                <button className="primary" onClick={replay} disabled={replaying || !detail.events.length}>
                  {replaying ? "Replaying…" : "▶ Replay this run"}
                </button>
              )}
            </div>
          </section>
          <RunPanels
            run={run}
            model={row.model}
            moduleName={row.module}
            moduleCode={detail.source}
            approval={
              row.status === "awaiting" &&
              run.awaiting && <Approval attempt={run.awaiting.attempt} onDecide={(d) => listen(`/api/resume?run=${row.id}&decision=${encodeURIComponent(d)}`)} />
            }
            empty={<p className="muted">No events stored for this run.</p>}
          />
        </>
      )}
    </div>
  );
}
