import type { Draft } from "./runState";

// Chips above the test file: look back at any earlier draft (with the lines the guardrails flagged),
// or follow the latest one as it's written.
export default function DraftPicker(props: { drafts: Draft[]; streaming: boolean; value: number | null; onChange: (index: number | null) => void }) {
  const { drafts, streaming, value, onChange } = props;
  if (drafts.length + (streaming ? 1 : 0) < 2) return null;
  return (
    <div className="draft-picker" role="group" aria-label="Drafts">
      {drafts.map((d, i) => {
        const verdict = d.problems == null ? "" : d.problems.length ? "blocked" : "passed";
        return (
          <button key={i} className={`dchip ${verdict} ${value === i ? "on" : ""}`} onClick={() => onChange(i)} aria-pressed={value === i}>
            {d.pruned ? "Final" : `Draft ${d.attempt}`}
            {verdict && <span aria-hidden>{verdict === "blocked" ? " ⛔" : " ✓"}</span>}
          </button>
        );
      })}
      <button className={`dchip ${value == null ? "on" : ""}`} onClick={() => onChange(null)} aria-pressed={value == null}>
        {streaming ? "● Live" : "Latest"}
      </button>
    </div>
  );
}
