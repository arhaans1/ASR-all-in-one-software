"use client";

import { DOCUMENT_BLOCK_SNIPPETS } from "@asr/core/document-blocks";
import { Loader2, Sparkles } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button, Input, Textarea } from "@/components/ui";
import { writeDocumentTextAction } from "../actions";

/**
 * The proposal or agreement text, with "Write with AI" under it (docs/DOCUMENTS.md "Write with AI"): the account's AI
 * key drafts the text from the note, the client and the saved lines, or improves what's in the box. Nothing is saved
 * until the person saves the document.
 */
export function DocumentText({ subAccountId, documentId, kind, initial }: { subAccountId: string; documentId: string; kind: "proposal" | "contract"; initial: string }) {
  const [body, setBody] = useState(initial);
  const box = useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = useState("");
  const [writing, setWriting] = useState(false);
  const [written, setWritten] = useState(false);
  const label = kind === "contract" ? "Agreement text" : "Proposal text";

  /** Puts a ready-made block where the cursor is, on lines of its own, and selects what's between its first and last line. */
  const insert = (block: string) => {
    const el = box.current;
    const at = el?.selectionEnd ?? body.length;
    // Never inside a block: after the one the cursor is in.
    const open = /(?:^|\n):::[a-z][^\n]*(?:\n(?!:::)[^\n]*)*$/i.test(body.slice(0, at)) ? /\n:::[ \t]*(?=\n|$)/.exec(body.slice(at)) : null;
    const line = body.indexOf("\n", open ? at + open.index + open[0].length : at);
    const end = line < 0 ? body.length : line;
    const before = body.slice(0, end).replace(/\s+$/, "");
    const lead = before ? `${before}\n\n` : "";
    const after = body.slice(end).replace(/^\s+/, "");
    setBody(`${lead}${block}\n${after ? `\n${after}` : ""}`);
    requestAnimationFrame(() => {
      const from = lead.length + block.indexOf("\n") + 1;
      el?.focus();
      el?.setSelectionRange(from, lead.length + block.lastIndexOf("\n"));
    });
  };

  const write = async () => {
    setWriting(true);
    const r = await writeDocumentTextAction(subAccountId, documentId, { instruction: note, draft: body });
    setWriting(false);
    if (!r.ok) return void toast.error(r.error);
    setBody(r.data.text);
    setNote("");
    setWritten(true);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Add a visual block">
        <span className="mr-1 text-xs text-muted">Add</span>
        {DOCUMENT_BLOCK_SNIPPETS.map((b) => (
          <Button key={b.name} type="button" variant="secondary" size="sm" title={b.hint} onClick={() => insert(b.text)}>
            {b.label}
          </Button>
        ))}
      </div>
      <Textarea ref={box} name="body" aria-label={label} rows={12} maxLength={50000} value={body} onChange={(e) => setBody(e.target.value)} />
      <details className="text-xs text-muted">
        <summary className="cursor-pointer">How visual blocks are written</summary>
        <ul className="mt-2 list-disc space-y-1 pl-4">
          <li>A block starts with a line like <code>:::steps</code> and ends with <code>:::</code>. Everything else is ordinary text.</li>
          <li>Each card or row starts with <code>### Title</code>; its text goes on the lines below, with <code>- </code> for bullets.</li>
          <li>Figures and callouts: <code>### 14 | working days to launch</code>. Two cards: <code>### STAGE 1 | Title</code>.</li>
          <li>Details: one <code>Label: value</code> a line. A row with nothing in it is left out.</li>
          <li>Steps: <code>{"{highlight}"}</code> after a title makes the card dark; <code>^ text</code> puts a caption under it.</li>
          <li>Scope: <code>:::scope start=6</code> carries on the numbers from an earlier one.</li>
          <li>Merge fields like <code>{"{{contact.name}}"}</code> work anywhere and are filled when you send it. Save, then open Preview to see it.</li>
        </ul>
      </details>
      <div className="flex flex-wrap items-center gap-2" data-testid="document-ai">
        <Input
          aria-label="Write with AI"
          value={note}
          maxLength={2000}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (!writing) void write();
            }
          }}
          placeholder={body.trim() ? "How should the AI change it? (optional)" : kind === "contract" ? "e.g. 6-month social media retainer, 30 days' notice" : "e.g. 3-month Meta ads plan to get more patient enquiries"}
          className="min-w-0 flex-1"
        />
        <Button type="button" variant="secondary" size="sm" disabled={writing} onClick={() => void write()}>
          {writing ? <Loader2 className="animate-spin" /> : <Sparkles />} {writing ? "Writing…" : body.trim() ? "Improve with AI" : "Write with AI"}
        </Button>
      </div>
      <p className="text-xs text-muted" role={written ? "status" : undefined}>
        {written
          ? `AI draft added. Read it and fill in anything in [brackets], then save.${kind === "contract" ? " It isn't legal advice." : ""}`
          : "The AI uses the client, the saved lines and your business details. Save first if you've just changed the lines."}
      </p>
    </div>
  );
}
