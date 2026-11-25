import { parseMarkdown, type InlineRun } from "@/lib/documents/markdown";

/** Render the job description's markdown subset as plain React elements (no HTML injection). */
function Runs({ runs }: { runs: InlineRun[] }) {
  return <>{runs.map((r, i) => (r.bold ? <strong key={i}>{r.text}</strong> : <span key={i}>{r.text}</span>))}</>;
}

export function JobMarkdown({ source }: { source: string }) {
  const blocks = parseMarkdown(source);
  return (
    <div className="space-y-3 text-sm leading-relaxed">
      {blocks.map((b, i) => {
        switch (b.type) {
          case "heading":
            return b.level === 1 ? <h2 key={i} className="pt-2 text-lg font-semibold"><Runs runs={b.runs} /></h2> : <h3 key={i} className="pt-2 text-base font-semibold"><Runs runs={b.runs} /></h3>;
          case "paragraph":
            return <p key={i}><Runs runs={b.runs} /></p>;
          case "list":
            return b.ordered ? (
              <ol key={i} className="list-decimal space-y-1 ps-5">{b.items.map((it, j) => <li key={j}><Runs runs={it} /></li>)}</ol>
            ) : (
              <ul key={i} className="list-disc space-y-1 ps-5">{b.items.map((it, j) => <li key={j}><Runs runs={it} /></li>)}</ul>
            );
          case "table":
            return (
              <div key={i} className="overflow-x-auto">
                <table className="w-full text-sm"><tbody>{b.rows.map((row, j) => <tr key={j}>{row.map((c, k) => <td key={k} className="border border-border px-2 py-1">{c}</td>)}</tr>)}</tbody></table>
              </div>
            );
          case "rule":
            return <hr key={i} className="border-border" />;
        }
      })}
    </div>
  );
}
