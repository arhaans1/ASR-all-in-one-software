"use client";
import { Globe, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Input, Label, Textarea } from "@/components/ui";
import { fillKnowledgeFromSiteAction } from "../actions";

/**
 * Business details for AI replies, with "Fill from website" (docs/CONVERSATIONS.md "Fill from a website"): the
 * account's AI reads the site and writes the details into the box; the person checks them and saves the form.
 */
export function KnowledgeField({ subAccountId, initial }: { subAccountId: string; initial: string }) {
  const [text, setText] = useState(initial);
  const [site, setSite] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    const r = await fillKnowledgeFromSiteAction(subAccountId, site, text);
    setBusy(false);
    if (!r.ok) return void toast.error(r.error);
    setText(r.data.details);
    toast.success(`Read ${r.data.pages} ${r.data.pages === 1 ? "page" : "pages"}. Check the details, then save.`);
  };
  return (
    <div>
      <Label htmlFor="ai-knowledge">Business details</Label>
      <Textarea
        id="ai-knowledge"
        name="knowledge"
        rows={8}
        maxLength={20000}
        placeholder="Services, prices, hours, address, links and common questions. The AI uses only these facts."
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="mt-2 flex gap-2">
        <Input
          value={site}
          maxLength={500}
          onChange={(e) => setSite(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (site.trim() && !busy) void run();
            }
          }}
          aria-label="Your website's address"
          placeholder="Or fill from your website, e.g. smiledental.in"
          className="h-8 flex-1 text-sm"
        />
        <Button type="button" size="sm" variant="secondary" disabled={busy || !site.trim()} onClick={() => void run()}>
          {busy ? <Loader2 className="animate-spin" /> : <Globe />} {busy ? "Reading…" : "Fill from website"}
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted">Reads the page and up to 4 linked pages (About, Services, Prices, Contact, FAQ) with your AI key. {text.trim() ? "What's already here is kept." : ""}</p>
    </div>
  );
}
