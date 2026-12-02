import type { RunState } from "./runState";

// Results of a run: headline numbers, then each planted bug and each test.

export function Meter({ value, label }: { value: number; label: string }) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label} title={`${label}: ${pct}%`}>
      <div className="meter-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Tile({ label, value, sub, meter, status }: { label: string; value: string; sub?: string; meter?: number | null; status?: "good" | "bad" }) {
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className="tile-value">
        {status && (
          <span className={`status-dot ${status}`} aria-hidden>
            {status === "good" ? "✓" : "✗"}
          </span>
        )}
        {value}
      </div>
      {meter != null && <Meter value={meter} label={label} />}
      {sub && <div className="tile-sub">{sub}</div>}
    </div>
  );
}

export default function Results({ run, onFocusLine }: { run: RunState; onFocusLine: (line: number) => void }) {
  const { tests, bugs } = run;
  if (!tests) return null;
  const results = tests.results || [];
  const ok = results.filter((r) => r.passed).length;
  const cov = tests.coverage?.percent;
  const missed = bugs ? bugs.bugs.filter((b) => !b.caught) : [];
  const caught = bugs ? bugs.bugs.filter((b) => b.caught) : [];

  return (
    <section className="panel results">
      <div className="panel-head">
        <h2>Results</h2>
        <span className="muted">How good are the tests the agent wrote?</span>
      </div>
      <div className="tiles">
        <Tile label="Tests passed" value={`${ok} of ${results.length}`} status={tests.passed ? "good" : "bad"} sub={tests.pruned?.length ? `${tests.pruned.length} failing removed on the last attempt` : "every test kept"} />
        <Tile label="Code the tests run" value={cov != null ? `${cov}%` : "–"} meter={cov} sub={tests.coverage?.missing?.length ? `${tests.coverage.missing.length} line(s) never run` : "every line run at least once"} />
        <Tile
          label="Planted bugs caught"
          value={bugs ? `${bugs.caught} of ${bugs.total}` : run.status === "running" ? "checking…" : "–"}
          meter={bugs && bugs.total ? Math.round((100 * bugs.caught) / bugs.total) : null}
          sub={bugs ? (missed.length ? `${missed.length} would slip through` : "every planted bug was caught") : "runs after the tests pass"}
        />
        <Tile label="Attempts" value={`${run.attempts} of 3`} sub="drafts the agent needed" />
      </div>

      {bugs && (
        <div className="bug-list">
          <h3>
            Planted bugs <span className="muted">· click one to see its line</span>
          </h3>
          <p className="muted small">Each bug went into its own copy of the code. If a test failed on that copy, the bug was caught. A missed bug points to a test that's missing.</p>
          <ul>
            {[...missed, ...caught].map((b, i) => (
              <li key={i} className={b.caught ? "bug caught" : "bug missed"}>
                <button onClick={() => onFocusLine(b.line)}>
                  <span className="bug-status">{b.caught ? "✓ Caught" : "✗ Missed"}</span>
                  <span className="bug-label">
                    Line {b.line}: {b.label}
                  </span>
                  <span className="bug-diff">
                    <code className="del">{b.before}</code>
                    <code className="add">{b.after}</code>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {results.length > 0 && (
        <div className="test-list">
          <h3>Tests</h3>
          <ul>
            {results.map((r) => (
              <li key={r.name} className={r.passed ? "chip good" : "chip bad"} title={r.message || "passed"}>
                {r.passed ? "✓" : "✗"} {r.name}
              </li>
            ))}
            {(tests.pruned || []).map((name) => (
              <li key={name} className="chip removed" title="failed on the last attempt, so it was removed">
                – {name} (removed)
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
