import { useState } from "react";
import type { NodeId, RunState } from "./runState";

// The agent's LangGraph flow, drawn as a diagram that lights up as the run moves through it.

type NodeSpec = { x: number; y: number; w?: number; h?: number; title: string; sub: string; about: string };

export const NODES: Record<NodeId, NodeSpec> = {
  agent: { x: 90, y: 175, title: "AI agent", sub: "writes the tests", about: "A language model, running locally, writes the test file. It can't see the code until it asks the tool for it." },
  tools: { x: 90, y: 268, w: 124, h: 44, title: "read_source", sub: "tool", about: "The agent's only tool. It opens Python files inside this run's own folder and refuses anything else." },
  draft: { x: 255, y: 175, title: "Draft", sub: "proposed test file", about: "The test file the agent proposed, pulled out of its reply." },
  guardrails: { x: 420, y: 175, title: "Guardrails", sub: "6 safety rules", about: "Plain code, no AI, so the same draft always gets the same verdict. It blocks tests that touch files, processes or the network, or try workarounds. A blocked draft goes back to the agent with the reasons." },
  approve: { x: 585, y: 175, title: "Your review", sub: "approve or change", about: "The graph pauses here (a LangGraph interrupt) and its state is checkpointed. Nothing is written until a person approves. Requested changes go back to the agent." },
  run: { x: 750, y: 175, title: "Run tests", sub: "sandboxed pytest", about: "Runs the approved tests in a Docker sandbox with no network and a read-only filesystem. Failures go back to the agent, up to 3 attempts. On the last one, failing tests are removed and the passing ones kept." },
  bug_check: { x: 912, y: 175, w: 118, title: "Bug check", sub: "planted bugs", about: "Plants small bugs in the code, one at a time, and reruns the tests in the sandbox. Good tests fail on a bugged copy. The share of bugs they catch is the score." },
  blocked: { x: 420, y: 268, w: 124, h: 44, title: "Stopped", sub: "3 drafts blocked", about: "If no draft passes the guardrails in 3 tries, the run stops and nothing is written." },
};

const W = 124;
const H = 60;

function box(id: NodeId) {
  const n = NODES[id];
  const w = n.w || W;
  const h = n.h || H;
  return { ...n, w, h, left: n.x - w / 2, right: n.x + w / 2, top: n.y - h / 2, bottom: n.y + h / 2 };
}

const STRAIGHT: [NodeId, NodeId][] = [
  ["agent", "draft"],
  ["draft", "guardrails"],
  ["guardrails", "approve"],
  ["approve", "run"],
  ["run", "bug_check"],
];

const LOOPS: { from: NodeId; to: NodeId; landX: number; ctrlY: number; label: string }[] = [
  { from: "guardrails", to: "agent", landX: 112, ctrlY: 88, label: "broke a rule" },
  { from: "approve", to: "agent", landX: 90, ctrlY: 48, label: "changes requested" },
  { from: "run", to: "agent", landX: 68, ctrlY: 8, label: "tests failed" },
];

type NodeState = "running" | "waiting" | "good" | "bad" | "visited" | "idle";

function nodeState(id: NodeId, run: RunState): NodeState {
  if (run.running === id) return run.status === "awaiting" && id === "approve" ? "waiting" : "running";
  if (id === "guardrails" && run.drafts.length) {
    const last = run.drafts.filter((d) => !d.pruned).at(-1);
    if (last?.problems) return last.problems.length ? "bad" : "good";
  }
  if (id === "run" && run.tests) return run.tests.passed ? "good" : "bad";
  if (id === "bug_check" && run.bugs) return "good";
  if (id === "blocked" && run.visits.blocked) return "bad";
  return run.visits[id] ? "visited" : "idle";
}

export default function AgentGraph({ run, model, highlight }: { run: RunState; model?: string; highlight?: NodeId | null }) {
  const [hover, setHover] = useState<NodeId | null>(null);
  const edgeClass = (key: string) => {
    if (!run.edges[key]) return "edge";
    return run.lastEdge === key && run.status !== "done" ? "edge taken flowing" : "edge taken";
  };
  const focus = hover || highlight || run.running;
  const focusNode = focus ? NODES[focus] : null;
  const arrow = (key: string) => (run.edges[key] ? "url(#arrow-on)" : "url(#arrow)");

  const subOf = (id: NodeId) => {
    if (id === "agent" && model) return model;
    if (id === "bug_check" && run.bugs) return `${run.bugs.caught} of ${run.bugs.total} caught`;
    if (id === "run" && run.tests?.results?.length) {
      const ok = run.tests.results.filter((r) => r.passed).length;
      return `${ok} of ${run.tests.results.length} passed`;
    }
    return NODES[id].sub;
  };

  const a = box("agent");
  const t = box("tools");
  const g = box("guardrails");
  const s = box("blocked");

  return (
    <div className="graph-wrap">
      <svg viewBox="0 0 1000 300" className="graph" role="img" aria-label="The agent's steps: agent, draft, guardrails, your review, run tests, bug check">
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="arrowhead" />
          </marker>
          <marker id="arrow-on" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="arrowhead on" />
          </marker>
        </defs>

        {LOOPS.map((l) => {
          const from = box(l.from);
          const to = box(l.to);
          const key = `${l.from}>${l.to}`;
          const d = `M${from.x - 20},${from.top} C${from.x - 20},${l.ctrlY} ${l.landX},${l.ctrlY} ${l.landX},${to.top - 2}`;
          const apexY = from.top - 0.75 * (from.top - l.ctrlY);
          const on = !!run.edges[key];
          return (
            <g key={key}>
              <path d={d} className={`${edgeClass(key)} loop`} markerEnd={arrow(key)} />
              <text x={(from.x - 20 + l.landX) / 2} y={apexY - 7} className={on ? "loop-label on" : "loop-label"} textAnchor="middle">
                {l.label}
                {run.edges[key] > 1 ? ` ×${run.edges[key]}` : ""}
              </text>
            </g>
          );
        })}

        {STRAIGHT.map(([f, to]) => {
          const from = box(f);
          const dest = box(to);
          const key = `${f}>${to}`;
          return <path key={key} d={`M${from.right},${from.y} L${dest.left - 2},${dest.y}`} className={edgeClass(key)} markerEnd={arrow(key)} />;
        })}

        <path d={`M${a.x - 14},${a.bottom} L${t.x - 14},${t.top - 2}`} className={edgeClass("agent>tools")} markerEnd={arrow("agent>tools")} />
        <path d={`M${t.x + 14},${t.top} L${a.x + 14},${a.bottom + 2}`} className={edgeClass("tools>agent")} markerEnd={arrow("tools>agent")} />
        <path d={`M${g.x},${g.bottom} L${s.x},${s.top - 2}`} className={edgeClass("guardrails>blocked")} markerEnd={arrow("guardrails>blocked")} />

        {(Object.keys(NODES) as NodeId[]).map((id) => {
          const b = box(id);
          const state = nodeState(id, run);
          const count = run.visits[id] || 0;
          const small = b.h < H;
          return (
            <g
              key={id}
              className={`node ${state} ${highlight === id ? "hl" : ""}`}
              onMouseEnter={() => setHover(id)}
              onMouseLeave={() => setHover(null)}
              tabIndex={0}
              onFocus={() => setHover(id)}
              onBlur={() => setHover(null)}
            >
              <rect x={b.left} y={b.top} width={b.w} height={b.h} rx="12" className="node-box" />
              {(state === "running" || state === "waiting") && <rect x={b.left - 4} y={b.top - 4} width={b.w + 8} height={b.h + 8} rx="15" className="node-ring" />}
              <text x={b.x} y={small ? b.y - 3 : b.y - 5} className="node-title" textAnchor="middle">
                {b.title}
              </text>
              <text x={b.x} y={small ? b.y + 12 : b.y + 13} className="node-sub" textAnchor="middle">
                {subOf(id)}
              </text>
              {count > 1 && (
                <g>
                  <circle cx={b.right - 6} cy={b.top + 6} r="11" className="badge" />
                  <text x={b.right - 6} y={b.top + 10} className="badge-text" textAnchor="middle">
                    ×{count}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </svg>
      <p className="graph-caption">
        {focusNode ? (
          <>
            <b>{hover || highlight ? focusNode.title : run.status === "awaiting" ? "Waiting for you" : `Now: ${focusNode.title}`}.</b> {focusNode.about}
          </>
        ) : run.status === "done" ? (
          <>
            <b>Run finished.</b> Hover over any step to see what it does.
          </>
        ) : (
          <>
            <b>Hover over any step</b> to see what it does. Each feedback arc sends the reason back to the agent, so it can fix its own draft.
          </>
        )}
      </p>
    </div>
  );
}
