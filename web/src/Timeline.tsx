import { useState } from "react";
import { NODES } from "./AgentGraph";
import { NODE_OF, type NodeId, type RunState } from "./runState";

// A trace waterfall, like the ones in Phoenix or LangSmith: one row per graph step, positioned on the
// run's clock. Built from the timestamps on the streamed events; the full OpenTelemetry trace (every
// model and tool call) is one click away in Phoenix.

type Span = { node: NodeId; start: number; end: number; waiting: boolean };

// Categorical slots in fixed order (reference palette, dark steps): identity is also carried by the row label.
const CATEGORY: Record<NodeId, { slot: string; group: string }> = {
  agent: { slot: "var(--series-1)", group: "Model" },
  bug_check: { slot: "var(--series-2)", group: "Bug check" },
  draft: { slot: "var(--series-3)", group: "Checks" },
  guardrails: { slot: "var(--series-3)", group: "Checks" },
  blocked: { slot: "var(--series-3)", group: "Checks" },
  approve: { slot: "var(--series-4)", group: "Waiting for you" },
  tools: { slot: "var(--series-5)", group: "Tool" },
  run: { slot: "var(--series-6)", group: "Sandboxed tests" },
};

export function spansOf(run: RunState): { spans: Span[]; total: number } {
  const spans: Span[] = [];
  let cursor = 0;
  let awaitStart: number | null = null;
  for (const m of run.marks) {
    if (m.kind === "await") {
      awaitStart = m.t;
      continue;
    }
    if (m.kind !== "step" || !m.node) continue;
    const node = NODE_OF[m.node];
    if (!node) {
      cursor = m.t; // agent_retry and other bookkeeping steps
      continue;
    }
    const waiting = node === "approve" && awaitStart != null;
    spans.push({ node, start: waiting ? (awaitStart as number) : cursor, end: m.t, waiting });
    if (waiting) awaitStart = null;
    cursor = m.t;
  }
  const end = run.marks.at(-1)?.t ?? 0;
  if (awaitStart != null) spans.push({ node: "approve", start: awaitStart, end: Math.max(end, awaitStart), waiting: true });
  return { spans, total: Math.max(end, ...spans.map((s) => s.end), 0.001) };
}

const fmt = (s: number) => (s >= 10 ? `${s.toFixed(1)} s` : s >= 1 ? `${s.toFixed(2)} s` : `${Math.round(s * 1000)} ms`);

export default function Timeline({ run, onHover }: { run: RunState; onHover?: (node: NodeId | null) => void }) {
  const [active, setActive] = useState<number | null>(null);
  const { spans, total } = spansOf(run);
  if (!spans.length) return <p className="muted small">The timeline fills in as the run moves through the graph.</p>;

  const groups = [...new Map(spans.map((s) => [CATEGORY[s.node].group, CATEGORY[s.node].slot])).entries()];
  const traceIds = run.traces?.ids || [];
  const phoenix = run.traces?.url;

  return (
    <div className="timeline">
      <div className="timeline-head">
        <div className="legend">
          {groups.map(([name, color]) => (
            <span key={name} className="legend-item">
              <span className="sw" style={{ background: color }} /> {name}
            </span>
          ))}
        </div>
        {phoenix && traceIds.length > 0 && (
          <a className="trace-link" href={phoenix} target="_blank" rel="noreferrer" title={`Trace ${traceIds.at(-1)}`}>
            Open full trace in Phoenix ↗
          </a>
        )}
      </div>
      <div className="wf" role="list" aria-label="Run timeline">
        <div className="wf-axis" aria-hidden>
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <span key={f} style={{ left: `${f * 100}%` }}>
              {fmt(f * total)}
            </span>
          ))}
        </div>
        {spans.map((s, i) => {
          const left = (100 * s.start) / total;
          const width = Math.max(0.6, (100 * (s.end - s.start)) / total);
          return (
            <div
              key={i}
              role="listitem"
              className={`wf-row ${active === i ? "on" : ""}`}
              onMouseEnter={() => {
                setActive(i);
                onHover?.(s.node);
              }}
              onMouseLeave={() => {
                setActive(null);
                onHover?.(null);
              }}
            >
              <span className="wf-label">{s.waiting ? "Waiting for you" : NODES[s.node].title}</span>
              <span className="wf-track">
                <span className={`wf-bar ${s.waiting ? "waiting" : ""}`} style={{ left: `${left}%`, width: `${width}%`, background: CATEGORY[s.node].slot }} />
                {active === i && (
                  <span className="wf-tip" style={{ left: `${Math.min(left, 70)}%` }}>
                    <b>{s.waiting ? "Waiting for your approval" : NODES[s.node].title}</b> · {fmt(s.end - s.start)} · from {fmt(s.start)} to {fmt(s.end)}
                  </span>
                )}
              </span>
              <span className="wf-dur">{fmt(s.end - s.start)}</span>
            </div>
          );
        })}
      </div>
      <p className="muted small">
        Total {fmt(total)}. {phoenix ? "Each graph step, model call and tool call is also recorded as an OpenTelemetry span in Phoenix." : "Tracing is off: set PHOENIX_COLLECTOR_ENDPOINT to record OpenTelemetry spans."}
      </p>
    </div>
  );
}
