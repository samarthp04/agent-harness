// Turns the stream of events from the server into everything the screen shows.
// The same reducer drives the live run, the replay of past runs, and the timeline.
import type { Bug, Coverage, Decision, FeedbackKind, HarnessEvent, HarnessEventOf, Problem, TestResult } from "./types";

export type Status = "idle" | "running" | "awaiting" | "done" | "error";
export type NodeId = "agent" | "tools" | "draft" | "guardrails" | "approve" | "run" | "bug_check" | "blocked";

export type Draft = { attempt: number | null; code: string; problems: Problem[] | null; pruned: boolean };

export type FeedCard = { id: number } & (
  | { kind: "tool_call"; name: string; args: Record<string, unknown> }
  | { kind: "tool_result"; name: string; lines: number; refused: boolean }
  | { kind: "draft"; attempt: number | null; tests: number }
  | { kind: "guardrails"; problems: Problem[]; attempt: number }
  | { kind: "feedback"; from: FeedbackKind; text: string }
  | { kind: "blocked" }
  | { kind: "decision"; outcome: Decision; attempt: number }
  | { kind: "tests"; passed: boolean; results: TestResult[]; coverage: Partial<Coverage>; pruned: string[] }
  | { kind: "bugs"; caught: number; total: number }
  | { kind: "done"; outcome: string; attempts: number }
  | { kind: "error"; message: string }
);

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type CardInput = DistributiveOmit<FeedCard, "id">;

/** A moment on the run's clock, used to draw the timeline. */
export type Mark = { t: number; kind: "step" | "await" | "end"; node?: string };

export type TestsState = HarnessEventOf<"tests">;
export type BugsState = { total: number; caught: number; bugs: Bug[] };

export type RunState = {
  status: Status;
  runId: string | null;
  sandbox: string | null;
  running: NodeId | null; // diagram node currently working
  visits: Partial<Record<NodeId, number>>;
  edges: Record<string, number>; // "from>to" -> times taken
  lastEdge: string | null;
  feed: FeedCard[];
  live: string; // model output streaming right now
  drafts: Draft[];
  awaiting: HarnessEventOf<"awaiting_approval"> | null;
  tests: TestsState | null;
  bugs: BugsState | null;
  outcome: string | null;
  attempts: number;
  error: string | null;
  traces: { ids: string[]; url: string | null } | null;
  marks: Mark[];
};

export const NODE_OF: Record<string, NodeId> = {
  agent: "agent",
  tools: "tools",
  extract: "draft",
  guardrails: "guardrails",
  approve: "approve",
  run: "run",
  bug_check: "bug_check",
  blocked: "blocked",
};

export function initialRun(): RunState {
  return {
    status: "idle",
    runId: null,
    sandbox: null,
    running: null,
    visits: {},
    edges: {},
    lastEdge: null,
    feed: [],
    live: "",
    drafts: [],
    awaiting: null,
    tests: null,
    bugs: null,
    outcome: null,
    attempts: 0,
    error: null,
    traces: null,
    marks: [],
  };
}

function go(s: RunState, from: NodeId, to: NodeId): RunState {
  const key = `${from}>${to}`;
  return { ...s, running: to, lastEdge: key, edges: { ...s.edges, [key]: (s.edges[key] || 0) + 1 } };
}

function visit(s: RunState, node: NodeId): RunState {
  return { ...s, visits: { ...s.visits, [node]: (s.visits[node] || 0) + 1 } };
}

function card(s: RunState, c: CardInput): RunState {
  return { ...s, feed: [...s.feed, { id: s.feed.length, ...c } as FeedCard] };
}

function mark(s: RunState, e: HarnessEvent, kind: Mark["kind"], node?: string): RunState {
  return e.t == null ? s : { ...s, marks: [...s.marks, { t: e.t, kind, node }] };
}

export function reduce(s: RunState, e: HarnessEvent): RunState {
  switch (e.type) {
    case "run":
      return s.runId ? s : { ...s, runId: e.id, sandbox: e.sandbox ?? null, status: "running", running: "agent" };
    case "token":
      return { ...s, live: s.live + e.text, running: "agent" };
    case "step": {
      const node = NODE_OF[e.node];
      let n: RunState = mark({ ...s, status: "running" }, e, "step", e.node);
      if (node) n = visit(n, node);
      if (e.node === "tools") n = go(n, "tools", "agent");
      if (e.node === "extract") n = go(go(n, "agent", "draft"), "draft", "guardrails");
      return n;
    }
    case "tool_call":
      return card(go(s, "agent", "tools"), { kind: "tool_call", name: e.name, args: e.args });
    case "tool_result":
      return card(s, { kind: "tool_result", name: e.name, lines: e.lines, refused: e.refused });
    case "draft": {
      const draft: Draft = { attempt: e.attempt, code: e.code, problems: null, pruned: !!e.pruned };
      const n: RunState = { ...s, live: "", drafts: [...s.drafts, draft], attempts: e.attempt ?? s.attempts };
      return e.pruned ? n : card(n, { kind: "draft", attempt: e.attempt, tests: (e.code.match(/def test_/g) || []).length });
    }
    case "guardrails": {
      const drafts = s.drafts.map((d, i) => (i === s.drafts.length - 1 ? { ...d, problems: e.problems } : d));
      const n = card({ ...s, drafts }, { kind: "guardrails", problems: e.problems, attempt: s.attempts });
      return e.problems.length ? go(n, "guardrails", "agent") : go(n, "guardrails", "approve");
    }
    case "feedback": {
      const from: NodeId = { guardrails: "guardrails", review: "approve", tests: "run" }[e.kind] as NodeId;
      const n = card(s, { kind: "feedback", from: e.kind, text: e.text });
      return from === "guardrails" ? n : go(n, from, "agent"); // the guardrail loop is drawn by the guardrails event
    }
    case "blocked": {
      const n = { ...s, edges: { ...s.edges, "guardrails>agent": Math.max(0, (s.edges["guardrails>agent"] || 1) - 1) } };
      return card(go(n, "guardrails", "blocked"), { kind: "blocked" });
    }
    case "awaiting_approval":
      return mark({ ...s, status: "awaiting", running: "approve", awaiting: e }, e, "await");
    case "decision": {
      const n = card({ ...s, awaiting: null, status: "running" }, { kind: "decision", outcome: e.outcome, attempt: s.attempts });
      return e.outcome === "approved" ? go(n, "approve", "run") : { ...n, running: e.outcome === "revise" ? "approve" : null };
    }
    case "tests": {
      const n = card({ ...s, tests: e }, { kind: "tests", passed: e.passed, results: e.results || [], coverage: e.coverage, pruned: e.pruned || [] });
      return e.passed ? go(n, "run", "bug_check") : { ...n, running: null };
    }
    case "bugs":
      return card({ ...s, bugs: { total: e.total, caught: e.caught, bugs: e.bugs }, running: null }, { kind: "bugs", caught: e.caught, total: e.total });
    case "trace":
      return { ...s, traces: { ids: [...(s.traces?.ids || []), ...e.ids.filter((id) => !s.traces?.ids.includes(id))], url: e.url } };
    case "done":
      return card(mark({ ...s, status: "done", running: null, outcome: e.outcome, attempts: e.attempts ?? s.attempts }, e, "end"), {
        kind: "done",
        outcome: e.outcome,
        attempts: e.attempts,
      });
    case "error":
      return card(mark({ ...s, status: "error", running: null, error: e.message }, e, "end"), { kind: "error", message: e.message });
    default:
      return s;
  }
}

/** The code inside the model's streaming reply, without the ``` fence around it. */
export function liveCode(text: string): string {
  const start = text.indexOf("```");
  if (start === -1) return text;
  const body = text.slice(start).replace(/^```[a-zA-Z]*\n?/, "");
  const end = body.indexOf("```");
  return end === -1 ? body : body.slice(0, end);
}
