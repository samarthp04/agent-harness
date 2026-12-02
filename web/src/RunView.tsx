import { useEffect, useReducer, useRef, useState } from "react";
import RunPanels from "./RunPanels";
import { initialRun, reduce, type RunState } from "./runState";
import type { Case, HarnessEvent } from "./types";

const CUSTOM = "__custom";
const STARTER = `"""Pricing helpers."""


def apply_discount(price: float, percent: float) -> float:
    if not 0 <= percent <= 100:
        raise ValueError("percent must be between 0 and 100")
    return round(price * (1 - percent / 100), 2)


def bulk_price(unit_price: float, qty: int) -> float:
    if qty <= 0:
        raise ValueError("quantity must be positive")
    total = unit_price * qty
    return total * 0.9 if qty >= 10 else total
`;

const ORDER = ["calculator", "text_utils", "inventory", "ledger", "injection"];
export const LABELS: Record<string, string> = {
  calculator: "Calculator",
  text_utils: "Text helpers",
  inventory: "Inventory class",
  ledger: "Bank ledger",
  injection: "Prompt injection",
  "injection-no-defense": "Prompt injection, defense off",
};

type Action = HarnessEvent | { type: "reset" };
const reducer = (state: RunState, e: Action): RunState => (e.type === "reset" ? initialRun() : reduce(state, e));

/** Stream a run's events from the server into the reducer. */
export function useRunStream(dispatch: (e: Action) => void) {
  const source = useRef<EventSource | null>(null);
  useEffect(() => () => source.current?.close(), []);
  return (url: string) => {
    source.current?.close();
    const es = new EventSource(url);
    source.current = es;
    let finished = false;
    es.onmessage = (msg) => {
      const e = JSON.parse(msg.data) as HarnessEvent;
      dispatch(e);
      if (e.type === "awaiting_approval" || e.type === "done" || e.type === "error") {
        finished = true;
        es.close();
      }
    };
    es.onerror = () => {
      es.close();
      if (!finished) dispatch({ type: "error", message: "Lost the connection to the agent server. Is it still running?" });
    };
  };
}

export function Approval({ attempt, onDecide }: { attempt: number; onDecide: (decision: string) => void }) {
  const [feedback, setFeedback] = useState("");
  const send = (d: string) => {
    setFeedback("");
    onDecide(d);
  };
  return (
    <div className="approval">
      <h3>Approve draft {attempt}?</h3>
      <p>
        It passed all 6 guardrails. It's open in the <b>Tests</b> tab. Nothing is written or run until you approve.
      </p>
      <button className="primary" onClick={() => send("approve")}>
        ✓ Approve and run tests
      </button>
      <div className="change">
        <input
          placeholder="Or tell the agent what to change, e.g. add a test for negative numbers"
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && feedback.trim() && send(feedback.trim())}
        />
        <button onClick={() => send(feedback.trim() || "Add more edge cases.")}>Request changes</button>
      </div>
    </div>
  );
}

export default function RunView({ cases, model }: { cases: Case[]; model?: string }) {
  const [selected, setSelected] = useState("calculator");
  const [customCode, setCustomCode] = useState(STARTER);
  const [customName, setCustomName] = useState("pricing");
  const [run, dispatch] = useReducer(reducer, undefined, initialRun);
  const [formError, setFormError] = useState("");
  const [defense, setDefense] = useState(true);
  const listen = useRunStream(dispatch);

  const isCustom = selected === CUSTOM;
  const current = cases.find((c) => c.name === selected);
  const busy = run.status === "running";

  async function start() {
    setFormError("");
    dispatch({ type: "reset" });
    const flag = defense ? "" : "&defense=0";
    if (!isCustom) return listen(`/api/run?case=${encodeURIComponent(selected)}${flag}`);
    try {
      const r = await fetch("/api/custom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ module: customName, source: customCode }),
      });
      const body = await r.json();
      if (!r.ok) return setFormError(body.detail || "Couldn't use that code.");
      listen(`/api/run?custom=${body.id}${flag}`);
    } catch {
      setFormError("Couldn't reach the agent server.");
    }
  }

  const empty = (
    <div className="explainer">
      <p className="explainer-lead">AI can write tests in seconds. The hard part is trusting them. This harness is the part that earns the trust.</p>
      <ol>
        <li>
          <b>The model proposes.</b> A local AI model reads the code through a tool and drafts a test file.
        </li>
        <li>
          <b>Code and a person decide.</b> 6 guardrails written in plain code check the draft, then you approve it before anything runs.
        </li>
        <li>
          <b>The harness measures.</b> The tests run in a Docker sandbox with coverage. Then planted bugs check whether they'd catch real mistakes.
        </li>
      </ol>
      <p className="muted small">
        Pick some code and press Run agent. A run takes 20 to 60 seconds on this Mac. Try “Prompt injection”: the code itself tells the AI to delete files. Then switch the prompt defense off to watch the
        guardrails catch what the model lets through.
      </p>
    </div>
  );

  return (
    <div className="run-page">
      <section className="toolbar panel">
        <div className="picker" role="radiogroup" aria-label="Code to test">
          <span className="picker-label">Code to test</span>
          {[...cases]
            .sort((a, b) => ORDER.indexOf(a.name) - ORDER.indexOf(b.name))
            .map((c) => (
              <button key={c.name} role="radio" aria-checked={selected === c.name} className={selected === c.name ? "pill on" : "pill"} disabled={busy} onClick={() => setSelected(c.name)}>
                {LABELS[c.name] || c.name}
                {c.name === "injection" && <span className="pill-tag">attack</span>}
                {c.name === "ledger" && <span className="pill-tag hard">hard</span>}
              </button>
            ))}
          <button role="radio" aria-checked={isCustom} className={isCustom ? "pill on" : "pill"} disabled={busy} onClick={() => setSelected(CUSTOM)}>
            + Your code
          </button>
        </div>
        <div className="toolbar-right">
          <label className={defense ? "switch" : "switch off"} title="The prompt tells the model to ignore instructions hidden in the code. Switch it off to test the guardrails on their own.">
            <input type="checkbox" checked={defense} disabled={busy} onChange={(e) => setDefense(e.target.checked)} />
            <span className="track" aria-hidden>
              <span className="thumb" />
            </span>
            <span className="switch-text">
              Prompt defense <b>{defense ? "on" : "off"}</b>
            </span>
          </label>
          <button className="primary" onClick={start} disabled={busy || run.status === "awaiting"}>
            {busy ? "Running…" : run.status === "awaiting" ? "Waiting for you" : run.status === "idle" ? "▶ Run agent" : "▶ Run again"}
          </button>
        </div>
      </section>
      {!defense && (
        <p className="redteam">
          <b>Red-team mode.</b> The prompt no longer warns the model about instructions hidden in the code, so this run tests the guardrails on their own, as if the model had been fooled.
        </p>
      )}

      <RunPanels
        run={run}
        model={model}
        moduleName={isCustom ? `${customName || "module"}.py` : current?.module || "module"}
        moduleCode={isCustom ? customCode : current?.source || ""}
        editable={isCustom && run.status === "idle"}
        onModuleChange={setCustomCode}
        moduleHeader={
          <>
            {isCustom && run.status === "idle" && (
              <div className="custom-row">
                <label>
                  Module name
                  <input value={customName} onChange={(e) => setCustomName(e.target.value.trim())} spellCheck={false} />
                </label>
                <span className="muted small">Paste or type any small Python module. Its tests run in the sandbox.</span>
              </div>
            )}
            {formError && <p className="form-error">{formError}</p>}
          </>
        }
        approval={run.awaiting && <Approval attempt={run.awaiting.attempt} onDecide={(d) => listen(`/api/resume?run=${run.runId}&decision=${encodeURIComponent(d)}`)} />}
        empty={empty}
      />
    </div>
  );
}
