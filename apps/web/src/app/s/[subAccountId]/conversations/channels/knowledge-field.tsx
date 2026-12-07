"use client";

import { FileText, Globe } from "lucide-react";
import { useState, useTransition } from "react";
import { Button, Input, Label, Select, Textarea } from "@/components/ui";
import { aiKnowledgeImportAction } from "../actions";

const MAX = 20000;

/**
 * Business details for AI replies, with "Add from a page": the text of one of the account's pages, or of a public
 * web page, is added at the end for the person to trim before saving (docs/CONVERSATIONS.md "AI replies").
 */
export function KnowledgeField({ subAccountId, defaultValue, pages }: { subAccountId: string; defaultValue: string; pages: { id: string; title: string; published: boolean }[] }) {
  const [value, setValue] = useState(defaultValue);
  const [from, setFrom] = useState<"page" | "url">(pages.length ? "page" : "url");
  const [pageId, setPageId] = useState(pages[0]?.id ?? "");
  const [url, setUrl] = useState("");
  const [note, setNote] = useState<{ error?: string; ok?: string } | null>(null);
  const [pending, start] = useTransition();

  const add = () =>
    start(async () => {
      setNote(null);
      const res = await aiKnowledgeImportAction(subAccountId, from === "page" ? { pageId } : { url });
      if (!res.ok) return setNote({ error: res.error });
      const block = `From ${res.data.title}:\n${res.data.text}`;
      const joined = value.trim() ? `${value.trimEnd()}\n\n${block}` : block;
      const room = joined.length > MAX;
      setValue(room ? joined.slice(0, MAX) : joined);
      setNote({ ok: room || res.data.truncated ? `Added the start of "${res.data.title}" (business details hold ${MAX.toLocaleString("en-IN")} characters). Trim what the AI doesn't need.` : `Added the text of "${res.data.title}". Check it and remove anything the AI shouldn't say, then Save.` });
    });

  return (
    <div className="space-y-2">
      <Label htmlFor="ai-knowledge" hint={`${value.length.toLocaleString("en-IN")} / ${MAX.toLocaleString("en-IN")}`}>
        Business details
      </Label>
      <Textarea id="ai-knowledge" name="knowledge" rows={8} maxLength={MAX} placeholder="Services, prices, hours, address, links and common questions. The AI uses only these facts." value={value} onChange={(e) => setValue(e.target.value)} />
      <div className="space-y-2 rounded-xl border border-line bg-surface-muted/40 p-3" data-testid="ai-knowledge-import">
        <p className="text-xs font-medium text-ink">Add from a page</p>
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Add from" value={from} onChange={(e) => setFrom(e.target.value as "page" | "url")} className="w-auto">
            <option value="page" disabled={!pages.length}>
              One of your pages
            </option>
            <option value="url">A website address</option>
          </Select>
          {from === "page" ? (
            <Select aria-label="Page" value={pageId} onChange={(e) => setPageId(e.target.value)} className="min-w-0 flex-1">
              {pages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                  {p.published ? "" : " (draft)"}
                </option>
              ))}
            </Select>
          ) : (
            <Input aria-label="Website address" type="url" inputMode="url" placeholder="https://yourbusiness.com/pricing" value={url} onChange={(e) => setUrl(e.target.value)} className="min-w-0 flex-1" />
          )}
          <Button type="button" variant="secondary" size="sm" onClick={add} disabled={pending || (from === "page" ? !pageId : !url.trim())}>
            {from === "page" ? <FileText /> : <Globe />} {pending ? "Reading…" : "Add text"}
          </Button>
        </div>
        {note?.error ? (
          <p role="alert" className="text-xs text-danger">
            {note.error}
          </p>
        ) : note?.ok ? (
          <p role="status" className="text-xs text-muted">
            {note.ok}
          </p>
        ) : (
          <p className="text-xs text-muted">Reads the page&apos;s words (not images) into the box above, so you can trim them before saving.</p>
        )}
      </div>
    </div>
  );
}
