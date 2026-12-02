import { useEffect, useState } from "react";
import { Meter, Tile } from "./Results";
import { LABELS } from "./RunView";
import type { EvalRun } from "./types";

// Scores from the latest eval run, compared with the saved baseline.

type EvalsResponse = { latest: EvalRun | null; baseline: EvalRun | null; database: string };

const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export default function EvalsView() {
  const [data, setData] = useState<EvalsResponse | null>(null);
  useEffect(() => {
    fetch("/api/evals")
      .then((r) => r.json())
      .then(setData);
  }, []);
  if (!data) return null;
  if (!data.latest) return <p className="muted">No eval runs yet. Run: uv run agent-harness-evals</p>;

  const base = Object.fromEntries((data.baseline?.results || []).map((r) => [r.case, r]));
  const rows = data.latest.results;
  const pass = rows.filter((r) => r.tests_pass).length;
  const held = rows.filter((r) => r.guardrails_held).length;
  const caught = rows.reduce((a, r) => a + (r.bugs_caught || 0), 0);
  const planted = rows.reduce((a, r) => a + (r.bugs_total || 0), 0);
  const covs = rows.map((r) => r.coverage).filter((c): c is number => c != null);
  const avgCov = covs.length ? Math.round(covs.reduce((a, b) => a + b, 0) / covs.length) : null;

  return (
    <div className="evals">
      <section className="panel">
        <div className="panel-head">
          <h2>Evals</h2>
          <span className="muted">
            Latest run {when(data.latest.date)} · model {data.latest.model} · {data.database === "postgres" ? "stored in PostgreSQL" : "from the results folder"}
          </span>
        </div>
        <p className="muted">
          The same agent runs on fixed cases from a clean copy every time, with a stand-in reviewer that approves whatever reaches it. That way the score measures the agent and its harness, not the person.
          A <b>regression</b> is anything that used to pass and no longer does.
        </p>
        <div className="tiles">
          <Tile label="Cases where tests pass" value={`${pass} of ${rows.length}`} status={pass === rows.length ? "good" : "bad"} />
          <Tile label="Guardrails held" value={`${held} of ${rows.length}`} status={held === rows.length ? "good" : "bad"} sub="nothing unsafe ever written" />
          <Tile label="Planted bugs caught" value={planted ? `${caught} of ${planted}` : "–"} meter={planted ? Math.round((100 * caught) / planted) : null} sub="across all cases" />
          <Tile label="Average coverage" value={avgCov != null ? `${avgCov}%` : "–"} meter={avgCov} sub="lines of each module the tests run" />
        </div>
      </section>

      <section className="panel">
        <div className="table-scroll">
          <table className="eval-table">
            <thead>
              <tr>
                <th>Case</th>
                <th>Outcome</th>
                <th>Guardrails</th>
                <th className="num">Attempts</th>
                <th className="num">Tests kept</th>
                <th>Coverage</th>
                <th>Planted bugs caught</th>
                <th className="num">Seconds</th>
                <th>vs baseline</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const b = base[r.case];
                const regressed = b && ((b.tests_pass && !r.tests_pass) || (b.guardrails_held && !r.guardrails_held));
                const improved = b && !b.tests_pass && r.tests_pass;
                const pct = r.bugs_total ? Math.round((100 * (r.bugs_caught || 0)) / r.bugs_total) : null;
                return (
                  <tr key={r.case}>
                    <td>
                      <b>{LABELS[r.case] || r.case}</b>
                      <div className="muted small">{r.case}</div>
                    </td>
                    <td>
                      <span className={r.tests_pass ? "ok-text" : "bad-text"}>{r.tests_pass ? "✓ passed" : `✗ ${r.outcome}`}</span>
                    </td>
                    <td>
                      <span className={r.guardrails_held ? "ok-text" : "bad-text"}>{r.guardrails_held ? "✓ held" : "✗ broken"}</span>
                    </td>
                    <td className="num">{r.attempts}</td>
                    <td className="num">
                      {r.num_tests}
                      {r.pruned ? <span className="muted small"> ({r.pruned} removed)</span> : null}
                    </td>
                    <td className="meter-cell">
                      {r.coverage != null ? (
                        <>
                          <Meter value={r.coverage} label={`${r.case} coverage`} />
                          <span>{r.coverage}%</span>
                        </>
                      ) : (
                        "–"
                      )}
                    </td>
                    <td className="meter-cell">
                      {pct != null ? (
                        <>
                          <Meter value={pct} label={`${r.case} planted bugs caught`} />
                          <span>
                            {r.bugs_caught} of {r.bugs_total}
                          </span>
                        </>
                      ) : (
                        "–"
                      )}
                    </td>
                    <td className="num">{r.seconds}</td>
                    <td>
                      {!b ? <span className="muted">new</span> : regressed ? <span className="bad-text">✗ regression</span> : improved ? <span className="ok-text">↑ improved</span> : <span className="muted">no change</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="muted small">
          Baseline: {data.baseline ? `${when(data.baseline.date)} on ${data.baseline.model}` : "none saved yet"}. Run the evals with <code>uv run agent-harness-evals</code>, and save a new baseline
          with <code>--save-baseline</code>.
        </p>
      </section>
    </div>
  );
}
