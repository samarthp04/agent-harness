import { useEffect, useRef, type ReactNode } from "react";
import type { FeedCard, RunState } from "./runState";

// The activity column: one card per step, in plain English, with the detail one click away.

export type ShowTarget = "tests" | "output" | "bugs" | "timeline";
type Tone = "tool" | "model" | "good" | "bad" | "info" | "muted";

function Item(props: {
  icon: string;
  tone: Tone;
  title: ReactNode;
  children?: ReactNode;
  details?: string;
  action?: { label: string; onClick: () => void };
}) {
  const { icon, tone, title, children, details, action } = props;
  return (
    <li className={`card ${tone}`}>
      <span className="card-icon" aria-hidden>
        {icon}
      </span>
      <div className="card-body">
        <div className="card-title">
          <span>{title}</span>
          {action && (
            <button className="link" onClick={action.onClick}>
              {action.label}
            </button>
          )}
        </div>
        {children && <div className="card-text">{children}</div>}
        {details && (
          <details>
            <summary>Exact message</summary>
            <pre>{details}</pre>
          </details>
        )}
      </div>
    </li>
  );
}

function Card({ c, onShow }: { c: FeedCard; onShow: (t: ShowTarget) => void }) {
  switch (c.kind) {
    case "tool_call":
      return (
        <Item icon="⚙" tone="tool" title={<>Agent called <code>{c.name}("{Object.values(c.args).join(", ")}")</code></>}>
          It has to ask for the code. The tool only opens Python files in this run's folder.
        </Item>
      );
    case "tool_result":
      return c.refused ? (
        <Item icon="⛔" tone="bad" title="The tool refused the request">
          Only Python files inside the run's folder can be read.
        </Item>
      ) : (
        <Item icon="⚙" tone="tool" title={`Tool returned ${c.lines} lines of code`} />
      );
    case "draft":
      return <Item icon="✎" tone="model" title={`Draft ${c.attempt}: ${c.tests} test${c.tests === 1 ? "" : "s"} proposed`} action={{ label: "View", onClick: () => onShow("tests") }} />;
    case "guardrails":
      return c.problems.length ? (
        <Item icon="⛔" tone="bad" title={`Guardrails blocked draft ${c.attempt}`} action={{ label: "See lines", onClick: () => onShow("tests") }}>
          <ul className="problems">
            {c.problems.map((p, i) => (
              <li key={i}>
                {p.line ? <b>Line {p.line}:</b> : null} {p.message}
              </li>
            ))}
          </ul>
        </Item>
      ) : (
        <Item icon="✓" tone="good" title={`Draft ${c.attempt} passed all 6 guardrails`}>
          Plain code, no AI, so the same draft always gets the same verdict.
        </Item>
      );
    case "feedback": {
      const what = {
        guardrails: "the rules it broke, with a request for a fixed file",
        review: "your requested changes",
        tests: "the failing test output, with a request to fix the tests",
      }[c.from];
      return (
        <Item icon="↩" tone="info" title="Sent back to the agent" details={c.text}>
          {what}
        </Item>
      );
    }
    case "decision":
      return (
        <Item icon="👤" tone="info" title={c.outcome === "approved" ? `You approved draft ${c.attempt}` : c.outcome === "revise" ? "You asked for changes" : "Draft rejected"}>
          {c.outcome === "approved" ? "Only now is the test file written and run, inside the sandbox." : null}
        </Item>
      );
    case "tests": {
      const ok = c.results.filter((r) => r.passed).length;
      return (
        <Item
          icon={c.passed ? "✓" : "✗"}
          tone={c.passed ? "good" : "bad"}
          title={c.passed ? `Tests passed: ${ok} of ${c.results.length}` : `Tests failed: ${c.results.length - ok} of ${c.results.length}`}
          action={{ label: "Output", onClick: () => onShow("output") }}
        >
          {c.pruned.length ? <>Last attempt, so {c.pruned.length} failing test{c.pruned.length === 1 ? " was" : "s were"} removed and the passing ones kept. </> : null}
          {c.coverage?.percent != null ? `They run ${c.coverage.percent}% of the module's lines.` : null}
        </Item>
      );
    }
    case "bugs":
      return (
        <Item icon="🐞" tone={c.caught === c.total ? "good" : "info"} title={`Bug check: caught ${c.caught} of ${c.total} planted bugs`} action={{ label: "See bugs", onClick: () => onShow("bugs") }}>
          Each bug was planted in its own copy of the code. A caught bug means a test failed on it.
        </Item>
      );
    case "blocked":
      return (
        <Item icon="⛔" tone="bad" title="Stopped: no draft passed the guardrails in 3 tries">
          Nothing was written to disk.
        </Item>
      );
    case "done":
      return <Item icon="■" tone="muted" title={`Finished: ${c.outcome} after ${c.attempts} attempt${c.attempts === 1 ? "" : "s"}`} action={{ label: "Timeline", onClick: () => onShow("timeline") }} />;
    case "error":
      return (
        <Item icon="!" tone="bad" title="Something went wrong">
          {c.message}
        </Item>
      );
  }
}

function Pending({ text }: { text: string }) {
  return (
    <li className="card info thinking">
      <span className="card-icon" aria-hidden>
        …
      </span>
      <div className="card-body">
        <div className="card-title">
          <span>{text}</span>
          <span className="dots" aria-hidden>
            <i />
            <i />
            <i />
          </span>
        </div>
      </div>
    </li>
  );
}

export default function Feed({ run, onShow, empty }: { run: RunState; onShow: (t: ShowTarget) => void; empty: ReactNode }) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    // keep the newest card in view by scrolling the list itself, never the whole page
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" });
  }, [run.feed.length, run.live.length > 0, run.running]);

  if (!run.feed.length && !run.live && run.status === "idle") return <>{empty}</>;

  return (
    <ol className="feed" ref={list}>
      <li className="card start">
        <span className="card-icon" aria-hidden>
          ▶
        </span>
        <div className="card-body">
          <div className="card-title">
            <span>Run started</span>
            {run.sandbox && <span className={`mini-badge ${run.sandbox}`}>{run.sandbox === "docker" ? "Docker sandbox" : "local run"}</span>}
          </div>
        </div>
      </li>
      {run.feed.map((c) => (
        <Card key={c.id} c={c} onShow={onShow} />
      ))}
      {run.running === "agent" && run.status === "running" && (
        <li className="card model thinking">
          <span className="card-icon" aria-hidden>
            ✎
          </span>
          <div className="card-body">
            <div className="card-title">
              <span>{run.live ? "Agent is writing the test file" : "Agent is thinking"}</span>
              <span className="dots" aria-hidden>
                <i />
                <i />
                <i />
              </span>
            </div>
            {run.live && <div className="card-text">{run.live.length} characters so far, shown live in the Tests tab.</div>}
          </div>
        </li>
      )}
      {run.status === "running" && run.running === "run" && <Pending text="Running the tests in the sandbox" />}
      {run.status === "running" && run.running === "bug_check" && <Pending text="Planting bugs and rerunning the tests" />}
    </ol>
  );
}
