"use client";

import type { StudioContent } from "@asr/db";
import { MessageSquarePlus } from "lucide-react";
import { useRef, useState } from "react";
import { Button, Textarea } from "../ui";

export type Anchor = { type: "text"; block: number; start: number; end: number; quote: string } | { type: "region"; block: number; x: number; y: number; w: number; h: number } | null;
export type ReviewNote = { id: string; kind: string; body: string; anchor: Anchor | Record<string, unknown> | null; author: string | null; at: string | Date };

const KIND: Record<string, string> = { approved: "approved", changes_requested: "asked for changes", copy_edit: "edited the copy" };
const TIME = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });

/**
 * The content under review, with comments: select text to comment on that range, or click an image
 * to comment on that spot. Used in the app and on the guest review page.
 */
export function ReviewDocument({ content, notes, canComment, onComment }: { content: StudioContent; notes: ReviewNote[]; canComment: boolean; onComment?: (body: string, anchor: Anchor) => Promise<boolean> }) {
  const [anchor, setAnchor] = useState<Anchor>(null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const pickText = (block: number) => {
    if (!canComment) return;
    const sel = window.getSelection();
    const quote = sel?.toString().trim() ?? "";
    if (!sel || !quote || !sel.anchorNode) return;
    const start = Math.min(sel.anchorOffset, sel.focusOffset);
    setAnchor({ type: "text", block, start, end: start + quote.length, quote: quote.slice(0, 1000) });
  };
  const pickRegion = (block: number, e: React.MouseEvent<HTMLImageElement>) => {
    if (!canComment) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 100;
    const y = ((e.clientY - r.top) / r.height) * 100;
    setAnchor({ type: "region", block, x: Math.max(0, x - 5), y: Math.max(0, y - 5), w: 10, h: 10 });
  };
  const regionsFor = (block: number) => notes.filter((n) => (n.anchor as Anchor)?.type === "region" && (n.anchor as Anchor)!.block === block);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]" ref={box}>
      <article className="space-y-4 rounded-xl border border-line bg-surface p-6">
        {content.blocks.map((b, i) =>
          b.type === "text" ? (
            <p key={i} className="whitespace-pre-wrap text-[15px] leading-relaxed text-ink" onMouseUp={() => pickText(i)}>
              {b.text}
            </p>
          ) : (
            <div key={i} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={b.url} alt={b.alt ?? ""} className={`w-full rounded-lg border border-line ${canComment ? "cursor-crosshair" : ""}`} onClick={(e) => pickRegion(i, e)} />
              {[...regionsFor(i), ...(anchor?.type === "region" && anchor.block === i ? [{ id: "new", anchor }] : [])].map((n) => {
                const a = n.anchor as Extract<Anchor, { type: "region" }>;
                return <span key={n.id} className="pointer-events-none absolute rounded border-2 border-warning bg-warning/10" style={{ left: `${a.x}%`, top: `${a.y}%`, width: `${a.w}%`, height: `${a.h}%` }} />;
              })}
            </div>
          ),
        )}
      </article>
      <aside className="space-y-3">
        {canComment && onComment ? (
          <div className="rounded-xl border border-line bg-surface p-3">
            <p className="mb-2 text-xs text-muted">
              {anchor ? (anchor.type === "text" ? <>On &ldquo;{anchor.quote.slice(0, 80)}&rdquo;</> : "On the marked spot in the image") : "Select text or click an image to comment on it, or write a general comment."}
              {anchor ? (
                <button type="button" className="ml-2 text-brand" onClick={() => setAnchor(null)}>
                  clear
                </button>
              ) : null}
            </p>
            <Textarea aria-label="Comment" rows={3} value={body} onChange={(e) => setBody(e.target.value)} maxLength={5000} placeholder="Your comment" />
            <div className="mt-2 flex justify-end">
              <Button
                size="sm"
                disabled={busy || !body.trim()}
                onClick={async () => {
                  setBusy(true);
                  const ok = await onComment(body, anchor);
                  setBusy(false);
                  if (ok) {
                    setBody("");
                    setAnchor(null);
                  }
                }}
              >
                <MessageSquarePlus /> Comment
              </Button>
            </div>
          </div>
        ) : null}
        <ul className="space-y-2">
          {notes.length === 0 ? <li className="text-sm text-muted">No comments yet.</li> : null}
          {notes.map((n) => {
            const a = n.anchor as Anchor;
            return (
              <li key={n.id} className="rounded-lg border border-line bg-surface p-3 text-sm">
                <p className="text-xs text-muted">
                  <span className="font-medium text-ink">{n.author ?? "Someone"}</span> {KIND[n.kind] ?? ""} · {TIME.format(new Date(n.at))}
                </p>
                {a?.type === "text" ? <p className="mt-1 border-l-2 border-warning pl-2 text-xs italic text-muted">&ldquo;{a.quote.slice(0, 160)}&rdquo;</p> : null}
                {a?.type === "region" ? <p className="mt-1 text-xs text-muted">On an image</p> : null}
                {n.body ? <p className="mt-1 whitespace-pre-wrap text-ink">{n.body}</p> : null}
              </li>
            );
          })}
        </ul>
      </aside>
    </div>
  );
}
