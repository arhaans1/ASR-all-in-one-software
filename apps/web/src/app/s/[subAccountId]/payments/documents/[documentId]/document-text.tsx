"use client";

import { Loader2, Sparkles } from "lucide-react";
import { useState } from "react";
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
  const [note, setNote] = useState("");
  const [writing, setWriting] = useState(false);
  const [written, setWritten] = useState(false);
  const label = kind === "contract" ? "Agreement text" : "Proposal text";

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
      <Textarea name="body" aria-label={label} rows={12} maxLength={50000} value={body} onChange={(e) => setBody(e.target.value)} />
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
