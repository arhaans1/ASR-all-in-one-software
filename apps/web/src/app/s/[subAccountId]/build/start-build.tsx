"use client";

import { Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Label, Textarea } from "@/components/ui";
import { startBuildAction } from "./actions";

const EXAMPLES = [
  "A masterclass funnel: opt-in page with a registration form that opens as a pop-up from every button, a thank-you page with a WhatsApp group link, a replay sales page for my ₹4,999 course, checkout, and a VIP-day upsell.",
  "A 3-step assessment that scores how ready someone is to start a home bakery, saves the answers to the contact and sends high scorers to a 30-minute discovery call booking page.",
  "A 5-page website for a dental clinic: home, services, about, reviews and contact, with an appointment form.",
];

/** The start box: describe it, pick custom HTML (default) or builder blocks, and the build opens with that message. */
export function StartBuild({ subAccountId }: { subAccountId: string }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"html" | "blocks">("html");
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      const res = await startBuildAction(subAccountId, { mode });
      if (!res.ok) return void toast.error(res.error);
      router.push(`/s/${subAccountId}/build/${res.data.id}?q=${encodeURIComponent(text.trim())}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-xs">
      <Label htmlFor="build-prompt">What should we build?</Label>
      <Textarea id="build-prompt" rows={4} maxLength={20_000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Describe the funnel, website or page: who it's for, the offer, the steps…" />
      <div className="mt-2 flex flex-wrap gap-1.5">
        {EXAMPLES.map((e) => (
          <button key={e} type="button" className="rounded-full border border-line px-2.5 py-1 text-left text-xs text-muted hover:bg-surface-muted" onClick={() => setText(e)}>
            {e.length > 70 ? `${e.slice(0, 68)}…` : e}
          </button>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <fieldset className="flex gap-3 text-sm">
          <legend className="sr-only">Pages made as</legend>
          <label className="inline-flex items-center gap-1.5">
            <input type="radio" name="mode" checked={mode === "html"} onChange={() => setMode("html")} /> Custom HTML <span className="text-xs text-muted">(full design freedom)</span>
          </label>
          <label className="inline-flex items-center gap-1.5">
            <input type="radio" name="mode" checked={mode === "blocks"} onChange={() => setMode("blocks")} /> Builder blocks <span className="text-xs text-muted">(edit by clicking)</span>
          </label>
        </fieldset>
        <Button type="button" className="ml-auto" disabled={busy || text.trim().length < 10} onClick={() => void start()}>
          <Sparkles /> {busy ? "Starting…" : "Start building"}
        </Button>
      </div>
    </div>
  );
}
