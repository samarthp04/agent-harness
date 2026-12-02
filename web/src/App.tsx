import { useEffect, useState } from "react";
import EvalsView from "./EvalsView";
import RunsView from "./RunsView";
import RunView from "./RunView";
import type { Case, Meta } from "./types";

type Tab = "run" | "runs" | "evals";

function Badges({ meta }: { meta: Meta }) {
  return (
    <div className="badges">
      <span className="badge-pill" title="The model runs on this computer through Ollama. Nothing is sent to an outside service.">
        <span className="dot good" /> {meta.model} · local
      </span>
      <span className="badge-pill" title={meta.sandbox === "docker" ? "Agent-written tests run in a Docker container with no network, a read-only filesystem and resource limits." : "Docker isn't available, so tests run directly on this computer."}>
        <span className={`dot ${meta.sandbox === "docker" ? "good" : "warn"}`} /> {meta.sandbox === "docker" ? "Docker sandbox · no network" : "Local tests · no sandbox"}
      </span>
      <span className="badge-pill" title={meta.database === "postgres" ? "Runs, events and checkpoints are stored in PostgreSQL." : "Runs are kept in memory and lost on restart."}>
        <span className={`dot ${meta.database === "postgres" ? "good" : "warn"}`} /> {meta.database === "postgres" ? "PostgreSQL" : "In-memory"}
      </span>
      {meta.tracing.enabled && meta.tracing.url ? (
        <a className="badge-pill link" href={meta.tracing.url} target="_blank" rel="noreferrer" title="Every graph step, model call and tool call is traced with OpenTelemetry.">
          <span className="dot good" /> Tracing · Phoenix ↗
        </a>
      ) : (
        <span className="badge-pill" title="Set PHOENIX_COLLECTOR_ENDPOINT to trace runs with OpenTelemetry.">
          <span className="dot off" /> Tracing off
        </span>
      )}
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState<Tab>("run");
  const [cases, setCases] = useState<Case[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  useEffect(() => {
    fetch("/api/cases")
      .then((r) => r.json())
      .then(setCases);
    fetch("/api/meta")
      .then((r) => r.json())
      .then(setMeta);
  }, []);

  const tabs: [Tab, string][] = [
    ["run", "Run"],
    ["runs", "Runs"],
    ["evals", "Evals"],
  ];

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <div className="logo" aria-hidden>
            ◇
          </div>
          <div>
            <h1>Agent Harness</h1>
            <p>An AI agent writes unit tests. The harness decides what it may do, and proves whether the tests are any good.</p>
          </div>
        </div>
        <nav className="nav" role="tablist">
          {tabs.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </nav>
      </header>
      {meta && <Badges meta={meta} />}
      <main>
        {/* RunView stays mounted so a live run keeps streaming while you look at other tabs */}
        <div hidden={tab !== "run"}>
          <RunView cases={cases} model={meta?.model} />
        </div>
        {tab === "runs" && <RunsView meta={meta} />}
        {tab === "evals" && <EvalsView />}
      </main>
    </div>
  );
}
