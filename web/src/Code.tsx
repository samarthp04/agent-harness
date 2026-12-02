import { Highlight, themes } from "prism-react-renderer";
import { useEffect, useRef } from "react";

const theme = { ...themes.oneDark, plain: { ...themes.oneDark.plain, backgroundColor: "transparent" } };

export type LineMark = "flag" | "uncovered" | "covered" | "bug" | "focus";

type Props = {
  code: string;
  marks?: Record<number, LineMark>;
  notes?: Record<number, string>;
  editable?: boolean;
  onChange?: (code: string) => void;
  follow?: boolean;
  focusLine?: number | null;
  maxHeight?: string;
};

// Highlighted Python with line numbers, optional per-line marks and notes, and an editable mode.
export default function Code({ code, marks = {}, notes = {}, editable = false, onChange, follow = false, focusLine, maxHeight }: Props) {
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (follow && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [code, follow]);

  useEffect(() => {
    if (!focusLine || !scroller.current) return;
    scroller.current.querySelector(`[data-line="${focusLine}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusLine]);

  const lines = (code || "").split("\n");
  const longest = Math.max(20, ...lines.map((l) => l.length));

  return (
    <div className="code" ref={scroller} style={maxHeight ? { maxHeight } : undefined}>
      <Highlight code={code || ""} language="python" theme={theme}>
        {({ tokens, getLineProps, getTokenProps }) => (
          <div className="code-inner">
            <pre className="code-pre" aria-hidden={editable}>
              {tokens.map((line, i) => {
                const n = i + 1;
                const { className, ...props } = getLineProps({ line });
                return (
                  <div key={i} data-line={n} className={`code-line ${marks[n] || ""} ${focusLine === n ? "focus" : ""}`}>
                    <span className="ln">{n}</span>
                    <span {...props} className={`lc ${className}`}>
                      {line.map((token, j) => (
                        <span key={j} {...getTokenProps({ token })} />
                      ))}
                      {line.length === 1 && line[0].empty ? "\n" : ""}
                    </span>
                    {notes[n] && <span className="note">{notes[n]}</span>}
                  </div>
                );
              })}
            </pre>
            {editable && (
              <textarea
                className="code-edit"
                value={code}
                spellCheck={false}
                wrap="off"
                autoCapitalize="off"
                autoCorrect="off"
                onChange={(e) => onChange?.(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Tab") return;
                  e.preventDefault();
                  const el = e.currentTarget;
                  const { selectionStart: a, selectionEnd: b } = el;
                  onChange?.(code.slice(0, a) + "    " + code.slice(b));
                  requestAnimationFrame(() => (el.selectionStart = el.selectionEnd = a + 4));
                }}
                style={{ height: `calc(${lines.length} * var(--lh) + 2 * var(--pad-y))`, width: `calc(${longest + 6}ch + var(--gutter))` }}
                aria-label="Python code to test"
              />
            )}
          </div>
        )}
      </Highlight>
    </div>
  );
}
