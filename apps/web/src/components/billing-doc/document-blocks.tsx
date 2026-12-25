import { blockNumber, blockRows, documentSegments, hasLead, textMarkdownToHtml, type DocumentBlockItem, type DocumentSegment } from "@asr/core";
import type { CSSProperties } from "react";
import css from "./document-view.module.css";

/** Markdown as safe HTML (textMarkdownToHtml keeps only formatting tags). */
const Html = ({ text, className = "" }: { text: string; className?: string }) =>
  text ? <div className={`${css.text} ${className}`} dangerouslySetInnerHTML={{ __html: textMarkdownToHtml(text) }} /> : null;

const Notes = ({ items }: { items: DocumentBlockItem[] }) => {
  const notes = items.flatMap((i) => i.notes);
  return notes.length ? <div className={css.notes}>{notes.map((n, k) => <p key={k}>{n}</p>)}</div> : null;
};

const columns = (n: number) => ({ "--cols": n }) as CSSProperties;

/** One visual block; document-text.ts in core draws the same in the PDF. */
function Block({ block: b }: { block: Exclude<DocumentSegment, { type: "text" }> }) {
  if (b.type === "meta")
    return (
      <dl className={css.meta} data-document-block="meta">
        {b.rows.map((r, n) => (
          <div key={n}>
            <dt>{r.label}</dt>
            <dd><Html text={r.value} /></dd>
          </div>
        ))}
      </dl>
    );

  if (b.type === "steps") {
    const rows = blockRows("steps", b.items);
    return (
      <div className={css.steps} data-document-block="steps">
        {rows.map((row, k) => (
          <ol key={k} style={columns(rows[0]!.length)}>
            {row.map((i, n) => (
              <li key={n}>
                <div className={`${css.step} ${i.highlight ? css.highlight : ""}`} data-highlight={i.highlight ? "" : undefined}>
                  <p className={css.number}>{blockNumber(b.start + k * rows[0]!.length + n)}</p>
                  {i.title ? <p className={css.title}>{i.title}</p> : null}
                  <Html text={i.text} className={css.quiet} />
                  {n < row.length - 1 ? (
                    <svg className={css.arrow} viewBox="0 0 20 10" aria-hidden="true">
                      <path d="M0 5h13" stroke="currentColor" strokeWidth="1.8" />
                      <path d="M12 0l8 5-8 5z" fill="currentColor" />
                    </svg>
                  ) : null}
                </div>
                {i.notes.length ? <div className={css.captions}>{i.notes.map((t, x) => <p key={x}>{t}</p>)}</div> : null}
              </li>
            ))}
          </ol>
        ))}
      </div>
    );
  }

  if (b.type === "stats" || b.type === "cards") {
    const rows = blockRows(b.type, b.items);
    return (
      <div data-document-block={b.type} className={css.block}>
        <div className={css.columns} style={columns(rows[0]!.length)}>
          {b.items.map((i, n) => (
            <div key={n} className={b.type === "stats" ? css.stat : css.card}>
              {i.lead ? <p className={b.type === "stats" ? `${css.figure}${i.lead.length > 9 ? ` ${css.long}` : ""}` : css.eyebrow}>{i.lead}</p> : null}
              {i.title ? <p className={css.title}>{i.title}</p> : null}
              <Html text={i.text} className={b.type === "stats" ? css.quiet : ""} />
            </div>
          ))}
        </div>
        <Notes items={b.items} />
      </div>
    );
  }

  if (b.type === "scope")
    return (
      <ol className={css.scope} data-document-block="scope">
        {b.items.map((i, n) => (
          <li key={n}>
            <p className={css.number}>{blockNumber(b.start + n)}</p>
            <div>
              {i.title ? <p className={css.title}>{i.title}</p> : null}
              <Html text={i.text} />
              <Notes items={[i]} />
            </div>
          </li>
        ))}
      </ol>
    );

  if (b.type === "grid")
    return (
      <div className={css.block} data-document-block="grid">
        <dl className={css.grid}>
          {b.items.map((i, n) => (
            <div key={n}>
              <dt>{i.title}</dt>
              <dd><Html text={i.text} className={css.quiet} /></dd>
            </div>
          ))}
        </dl>
        <Notes items={b.items} />
      </div>
    );

  const [first, ...rest] = b.items as [DocumentBlockItem, ...DocumentBlockItem[]];
  return (
    <div className={css.block} data-document-block="callout">
      <div className={css.callout}>
        {first.lead ? <p className={`${css.figure}${first.lead.length > 5 ? ` ${css.long}` : ""}`}>{first.lead}</p> : null}
        <div>
          {first.title ? <p className={css.title}>{first.title}</p> : null}
          <Html text={first.text} className={first.title || first.lead ? css.quiet : ""} />
          {rest.map((i, n) => (
            <div key={n} className="mt-2">
              {i.lead || i.title ? <p className={css.title}>{[i.lead, i.title].filter(Boolean).join(" ")}</p> : null}
              <Html text={i.text} className={css.quiet} />
            </div>
          ))}
        </div>
      </div>
      <Notes items={b.items} />
    </div>
  );
}

/** A document's text (docs/DOCUMENTS.md "Formatting", "Visual blocks"). `lead`: its opening paragraph may stand larger. */
export function DocText({ text, className = "", lead = false }: { text: string; className?: string; lead?: boolean }) {
  const parts = documentSegments(text);
  const opening = lead && hasLead(text) ? parts.findIndex((s) => s.type === "text") : -1;
  return (
    <div className={`${css.body} ${className}`} data-document-text="">
      {parts.map((s, n) => (s.type === "text" ? <Html key={n} text={s.text} className={n === opening ? css.lead : ""} /> : <Block key={n} block={s} />))}
    </div>
  );
}
