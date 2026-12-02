// Types shared by the review UI: the events the server streams, and the shapes of its API responses.

export type Problem = { rule: string; line: number; message: string };
export type TestResult = { name: string; passed: boolean; message: string };
export type Coverage = { percent: number; missing: number[]; executed: number[] };
export type Bug = { line: number; label: string; before: string; after: string; caught: boolean };
export type FeedbackKind = "guardrails" | "review" | "tests";
export type Decision = "approved" | "revise" | "rejected";

type Stamp = { t?: number }; // seconds since the run started (set by the server)

/** One Server-Sent Event from /api/run or /api/resume. */
export type HarnessEvent = Stamp &
  (
    | { type: "run"; id: string; sandbox?: string }
    | { type: "step"; node: string }
    | { type: "token"; text: string }
    | { type: "tool_call"; name: string; args: Record<string, unknown> }
    | { type: "tool_result"; name: string; lines: number; refused: boolean }
    | { type: "draft"; attempt: number | null; code: string; pruned?: boolean }
    | { type: "guardrails"; problems: Problem[] }
    | { type: "feedback"; kind: FeedbackKind; text: string }
    | { type: "awaiting_approval"; target: string; draft: string; attempt: number }
    | { type: "decision"; outcome: Decision }
    | { type: "tests"; passed: boolean; test_output: string; results: TestResult[]; coverage: Partial<Coverage>; pruned: string[] }
    | { type: "bugs"; total: number; caught: number; bugs: Bug[] }
    | { type: "blocked" }
    | { type: "trace"; ids: string[]; url: string | null }
    | { type: "done"; outcome: string; attempts: number }
    | { type: "error"; message: string }
  );

export type HarnessEventOf<K extends HarnessEvent["type"]> = Extract<HarnessEvent, { type: K }>;

export type Rule = { id: string; name: string; about: string };

export type Meta = {
  model: string;
  max_attempts: number;
  rules: Rule[];
  sandbox: "docker" | "local";
  database: "postgres" | "memory";
  tracing: { enabled: boolean; url: string | null };
};

export type Case = { name: string; module: string; source: string };

export type RunRow = {
  id: string;
  case_name: string;
  module: string;
  prompt_defense: boolean;
  model: string;
  sandbox: string;
  status: "running" | "awaiting" | "done" | "error";
  outcome: string | null;
  attempts: number | null;
  tests_passed: number | null;
  tests_total: number | null;
  coverage: number | null;
  bugs_caught: number | null;
  bugs_total: number | null;
  started_at: string;
  finished_at: string | null;
  traces: string[];
};

export type RunDetail = { run: RunRow; events: HarnessEvent[]; source: string };

export type EvalResult = {
  case: string;
  outcome: string;
  tests_pass: boolean;
  guardrails_held: boolean;
  attempts: number;
  num_tests: number;
  pruned?: number;
  coverage?: number | null;
  bugs_caught?: number | null;
  bugs_total?: number | null;
  seconds: number;
};

export type EvalRun = { date: string; model: string; results: EvalResult[] };
