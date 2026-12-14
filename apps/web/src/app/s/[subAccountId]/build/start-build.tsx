"use client";

import { Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Label, Textarea } from "@/components/ui";
import { startBuildAction } from "./actions";

const FUNNEL_EXAMPLES = [
  "A masterclass funnel: opt-in page with a registration form that opens as a pop-up from every button, a thank-you page with a WhatsApp group link, a replay sales page for my ₹4,999 course, checkout, and a VIP-day upsell.",
  "A 3-step assessment that scores how ready someone is to start a home bakery, saves the answers to the contact and sends high scorers to a 30-minute discovery call booking page.",
];
const WEBSITE_EXAMPLES = [
  "A 5-page website for a dental clinic: home, services, about, reviews and contact, with an appointment form.",
  "A one-page website for a yoga studio in Bengaluru: classes, timings, teachers, prices and a WhatsApp enquiry button.",
];
const EDIT_EXAMPLES = [
  "Make the headline speak to working mothers and add a short FAQ before the last button.",
  "Add a testimonials section with three placeholders and make the page feel warmer.",
  "Make every call-to-action button open the registration form as a pop-up.",
];

type Subject = {
  kind: "page" | "website";
  id: string;
  name: string;
  mode: "html" | "blocks";
};

/**
 * The start box: describe it, pick custom HTML (default) or builder blocks, and the build opens with that message. With
 * a subject (Edit with AI on a page or website) the build is about it and its pages keep their own kind.
 */
export function StartBuild({ subAccountId, focus = null, subject = null }: { subAccountId: string; focus?: "funnel" | "website" | null; subject?: Subject | null }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"html" | "blocks">(subject?.mode ?? "html");
  const [busy, setBusy] = useState(false);
  const examples = subject ? EDIT_EXAMPLES : focus === "funnel" ? FUNNEL_EXAMPLES : focus === "website" ? WEBSITE_EXAMPLES : [...FUNNEL_EXAMPLES, WEBSITE_EXAMPLES[0]!];
  const start = async () => {
    setBusy(true);
    try {
      const res = await startBuildAction(
        subAccountId,
        subject
          ? {
              mode,
              targetKind: subject.kind,
              targetId: subject.id,
              title: `Edit ${subject.name}`,
            }
          : { mode },
      );
      if (!res.ok) return void toast.error(res.error);
      router.push(`/s/${subAccountId}/build/${res.data.id}?q=${encodeURIComponent(text.trim())}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-xs">
      <Label htmlFor="build-prompt">{subject ? "What should change?" : "What should we build?"}</Label>
      <Textarea
        id="build-prompt"
        rows={4}
        maxLength={20_000}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={
          subject
            ? `What to change on this ${subject.kind}: the copy, the design, a new section, a form…`
            : focus === "website"
              ? "Describe the website: the business, its pages, what visitors should do…"
              : focus === "funnel"
                ? "Describe the funnel: who it's for, the offer, the steps…"
                : "Describe the funnel, website or page: who it's for, the offer, the steps…"
        }
      />
      <div className="mt-2 flex flex-wrap gap-1.5">
        {examples.map((e) => (
          <button key={e} type="button" className="rounded-full border border-line px-2.5 py-1 text-left text-xs text-muted hover:bg-surface-muted" onClick={() => setText(e)}>
            {e.length > 70 ? `${e.slice(0, 68)}…` : e}
          </button>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {subject ? null : (
          <fieldset className="flex gap-3 text-sm">
            <legend className="sr-only">Pages made as</legend>
            <label className="inline-flex items-center gap-1.5">
              <input type="radio" name="mode" checked={mode === "html"} onChange={() => setMode("html")} /> Custom HTML <span className="text-xs text-muted">(full design freedom)</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input type="radio" name="mode" checked={mode === "blocks"} onChange={() => setMode("blocks")} /> Builder blocks <span className="text-xs text-muted">(edit by clicking)</span>
            </label>
          </fieldset>
        )}
        <Button type="button" className="ml-auto" disabled={busy || text.trim().length < 10} onClick={() => void start()}>
          <Sparkles /> {busy ? "Starting…" : subject ? "Start editing" : "Start building"}
        </Button>
      </div>
    </div>
  );
}
