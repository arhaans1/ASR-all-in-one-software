"use client";

import type { ContactFilter } from "@asr/core/contact-filter";
import { Loader2, Sparkles } from "lucide-react";
import { useState } from "react";
import { Button, Input } from "@/components/ui";
import { findContactsWithAiAction } from "./find-ai-actions";

/**
 * "Find with AI" at the top of the Filter contacts dialog: a sentence becomes the filters below it, for the person to
 * check and apply (docs/CONTACTS.md "Find with AI").
 */
export function FindWithAi({ subAccountId, onFilter }: { subAccountId: string; onFilter: (f: ContactFilter) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const find = async () => {
    if (busy || text.trim().length < 3) return;
    setBusy(true);
    setNote(null);
    const r = await findContactsWithAiAction(subAccountId, text);
    setBusy(false);
    if (!r.ok) return setNote({ ok: false, text: r.error });
    onFilter(r.data.filter);
    setNote({ ok: true, text: r.data.note || "Filters filled in below. Check them, then apply." });
  };
  return (
    <div className="space-y-2 rounded-lg border border-line bg-subtle/40 p-3" data-testid="find-with-ai">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Find with AI"
          value={text}
          maxLength={500}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void find();
            }
          }}
          placeholder="Describe who you want, e.g. VIP leads from the last 30 days with no deal"
          className="min-w-0 flex-1"
        />
        <Button type="button" variant="secondary" size="sm" disabled={busy || text.trim().length < 3} onClick={() => void find()}>
          {busy ? <Loader2 className="animate-spin" /> : <Sparkles />} {busy ? "Finding…" : "Find with AI"}
        </Button>
      </div>
      {note ? (
        <p role={note.ok ? "status" : "alert"} className={note.ok ? "text-xs text-muted" : "text-xs text-danger"}>
          {note.text}
        </p>
      ) : null}
    </div>
  );
}
