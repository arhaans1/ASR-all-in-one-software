"use client";

import { renderTemplate, unknownTags, type MergeContext, type MergeTag } from "@asr/core/merge-fields";
import { AlertTriangle } from "lucide-react";
import { useRef, useState } from "react";
import { Badge, Card, CardBody, CardHeader, Textarea } from "@/components/ui";

const START = "Hi {{contact.first_name | there}}, thanks for reaching out to {{location.name}}!\n\nBook your visit here: {{custom_values.booking_link}}";

/** Try out a message with merge tags and see it filled in for a real contact. */
export function TemplatePreview({ tags, context, sampleName }: { tags: MergeTag[]; context: MergeContext; sampleName: string | null }) {
  const [text, setText] = useState(START);
  const ref = useRef<HTMLTextAreaElement>(null);
  const missing = unknownTags(text, new Set(tags.map((t) => t.tag)));
  const groups = [...new Set(tags.map((t) => t.group))];

  function insert(tag: string) {
    const el = ref.current;
    const token = `{{${tag}}}`;
    if (!el) return setText((t) => t + token);
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;
    const next = text.slice(0, start) + token + text.slice(end);
    setText(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }

  return (
    <Card>
      <CardHeader
        title="Try a message"
        description={sampleName ? `Preview filled in for ${sampleName}. Messages and automations (coming next) use these same tags.` : "Add a contact to preview with real data."}
      />
      <CardBody className="grid gap-5 lg:grid-cols-2">
        <div>
          <Textarea ref={ref} value={text} onChange={(e) => setText(e.target.value)} rows={7} aria-label="Message template" className="font-mono text-xs" />
          <div className="mt-3 space-y-2">
            {groups.map((g) => (
              <div key={g} className="flex flex-wrap items-center gap-1.5">
                <span className="w-full text-[11px] font-medium tracking-wide text-subtle uppercase sm:w-auto sm:pr-1">{g}</span>
                {tags
                  .filter((t) => t.group === g)
                  .map((t) => (
                    <button key={t.tag} type="button" onClick={() => insert(t.tag)} title={`{{${t.tag}}}`}>
                      <Badge className="hover:ring-brand/40">{t.label}</Badge>
                    </button>
                  ))}
              </div>
            ))}
          </div>
        </div>
        <div>
          <div className="min-h-40 rounded-xl bg-surface-muted/60 p-4 text-sm whitespace-pre-wrap text-ink ring-1 ring-line" aria-live="polite">
            {renderTemplate(text, context)}
          </div>
          {missing.length ? (
            <p className="mt-2 flex gap-1.5 text-xs text-warning">
              <AlertTriangle className="size-3.5 shrink-0" /> Unknown tags (they'll be blank): {missing.map((m) => `{{${m}}}`).join(", ")}
            </p>
          ) : null}
          <p className="mt-2 text-xs text-muted">
            Tip: add a fallback for empty values, e.g. <code className="font-mono">{"{{contact.first_name | there}}"}</code>.
          </p>
        </div>
      </CardBody>
    </Card>
  );
}
