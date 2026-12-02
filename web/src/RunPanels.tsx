import { useEffect, useRef, useState, type ReactNode } from "react";
import AgentGraph from "./AgentGraph";
import Code, { type LineMark } from "./Code";
import DraftPicker from "./DraftPicker";
import Feed, { type ShowTarget } from "./Feed";
import Results from "./Results";
import Timeline from "./Timeline";
import { liveCode, type NodeId, type RunState } from "./runState";

// The run screen: diagram, code, activity, timeline and results. Shared by the live run and by the
// replay of past runs, so both look and behave the same.

type Tab = "module" | "tests" | "output";

type Props = {
  run: RunState;
  model?: string;
  moduleName: string;
  moduleCode: string;
  editable?: boolean;
  onModuleChange?: (code: string) => void;
  moduleHeader?: ReactNode;
  approval?: ReactNode;
  empty: ReactNode;
};

export default function RunPanels({ run, model, moduleName, moduleCode, editable, onModuleChange, moduleHeader, approval, empty }: Props) {
  const [tab, setTab] = useState<Tab>("module");
  const [focusLine, setFocusLine] = useState<number | null>(null);
  const [draftView, setDraftView] = useState<number | null>(null);
  const [hoverNode, setHoverNode] = useState<NodeId | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLElement>(null);

  // A new run starts clean.
  useEffect(() => {
    setTab("module");
    setFocusLine(null);
    setDraftView(null);
  }, [run.runId]);

  // Show whatever is happening.
  const streaming = run.live.length > 0;
  useEffect(() => {
    if (streaming || run.status === "awaiting") setTab("tests");
  }, [streaming, run.status]);
  useEffect(() => {
    if (run.bugs) setTab("module");
  }, [run.bugs]);

  const show = (t: ShowTarget) => {
    if (t === "bugs") resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    else if (t === "timeline") timelineRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    else setTab(t);
  };

  // Marks on the module: coverage after the tests run, and the lines where planted bugs slipped through.
  const moduleMarks: Record<number, LineMark> = {};
  const moduleNotes: Record<number, string> = {};
  const cov = run.tests?.coverage;
  if (cov?.executed && cov.missing) {
    cov.executed.forEach((n) => (moduleMarks[n] = "covered"));
    cov.missing.forEach((n) => (moduleMarks[n] = "uncovered"));
  }
  (run.bugs?.bugs || [])
    .filter((b) => !b.caught)
    .forEach((b) => {
      moduleMarks[b.line] = "bug";
      moduleNotes[b.line] = moduleNotes[b.line] ? `${moduleNotes[b.line]}   ·   ${b.after}` : `Missed bug: the tests still pass with   ${b.after}`;
    });

  const lastDraft = run.drafts.at(-1);
  const picked = draftView != null ? run.drafts[draftView] : null;
  const shownDraft = picked || (streaming ? null : lastDraft);
  const testCode = picked ? picked.code : streaming ? liveCode(run.live) : lastDraft?.code || "";
  const testMarks: Record<number, LineMark> = {};
  const testNotes: Record<number, string> = {};
  for (const p of shownDraft?.problems || []) {
    if (!p.line) continue;
    testMarks[p.line] = "flag";
    testNotes[p.line] = testNotes[p.line] ? `${testNotes[p.line]}; ${p.message}` : p.message;
  }
  const fileProblems = (shownDraft?.problems || []).filter((p) => !p.line);
  const statusLabel = { idle: "", running: "running", awaiting: "waiting for you", done: "finished", error: "error" }[run.status];

  return (
    <>
      <section className="panel graph-panel">
        <AgentGraph run={run} model={model} highlight={hoverNode} />
      </section>

      <div className="split">
        <section className="panel code-panel">
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === "module"} className={tab === "module" ? "tab on" : "tab"} onClick={() => setTab("module")}>
              {moduleName}
            </button>
            <button role="tab" aria-selected={tab === "tests"} className={tab === "tests" ? "tab on" : "tab"} onClick={() => setTab("tests")} disabled={!testCode}>
              Tests {streaming ? <span className="live-dot">live</span> : lastDraft ? (lastDraft.pruned ? "(final)" : `(draft ${lastDraft.attempt})`) : ""}
            </button>
            <button role="tab" aria-selected={tab === "output"} className={tab === "output" ? "tab on" : "tab"} onClick={() => setTab("output")} disabled={!run.tests}>
              pytest output
            </button>
          </div>

          {tab === "module" && (
            <>
              {moduleHeader}
              <Code code={moduleCode} editable={editable} onChange={onModuleChange} marks={moduleMarks} notes={moduleNotes} focusLine={focusLine} maxHeight="520px" />
              {cov?.executed && (
                <p className="legend">
                  <span className="sw covered" /> run by the tests <span className="sw uncovered" /> never run <span className="sw bug" /> a planted bug here slipped through
                </p>
              )}
            </>
          )}
          {tab === "tests" && (
            <>
              <DraftPicker drafts={run.drafts} streaming={streaming} value={draftView} onChange={setDraftView} />
              {fileProblems.length > 0 && (
                <ul className="file-problems">
                  {fileProblems.map((p, i) => (
                    <li key={i}>⛔ {p.message}</li>
                  ))}
                </ul>
              )}
              <Code code={testCode} marks={testMarks} notes={testNotes} follow={streaming && !picked} maxHeight="520px" />
              {shownDraft?.pruned && <p className="legend">Final file after removing the tests that still failed on the last attempt.</p>}
            </>
          )}
          {tab === "output" && <pre className="output">{run.tests?.test_output}</pre>}
        </section>

        <section className="panel activity-panel">
          <div className="panel-head">
            <h2>Activity</h2>
            {statusLabel && <span className={`status ${run.status}`}>{statusLabel}</span>}
          </div>
          {run.status === "awaiting" && approval}
          <Feed run={run} onShow={show} empty={empty} />
        </section>
      </div>

      {run.marks.length > 0 && (
        <section className="panel" ref={timelineRef}>
          <div className="panel-head">
            <h2>Timeline</h2>
            <span className="muted">Where the time went, step by step. Hover a row to find it on the diagram.</span>
          </div>
          <Timeline run={run} onHover={setHoverNode} />
        </section>
      )}

      <div ref={resultsRef}>
        <Results
          run={run}
          onFocusLine={(n) => {
            setTab("module");
            setFocusLine(n);
          }}
        />
      </div>
    </>
  );
}
