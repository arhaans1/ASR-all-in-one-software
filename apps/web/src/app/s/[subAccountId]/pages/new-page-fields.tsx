"use client";

import { Sparkles } from "lucide-react";
import { useState } from "react";
import { Field, Label, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";

const EXAMPLES = [
  "Landing page for our teeth whitening offer at ₹4,999, for working professionals in Pune",
  "One-page website for a fitness coach: programmes, results, FAQ and a free consultation call",
  "Webinar sign-up page for a free masterclass on Meta ads for local businesses",
];

/** "Describe it to AI" or "start blank" choice inside the New page dialog. */
export function NewPageFields({ hasAiKey }: { hasAiKey: boolean }) {
  const [mode, setMode] = useState<"ai" | "blank">(hasAiKey ? "ai" : "blank");
  const [prompt, setPrompt] = useState("");
  return (
    <>
      <input type="hidden" name="mode" value={mode} />
      <div className="grid grid-cols-2 gap-2 rounded-lg bg-surface-muted p-1 text-sm font-medium" role="radiogroup" aria-label="How to start">
        {(["ai", "blank"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            onClick={() => setMode(m)}
            className={cn("rounded-md px-3 py-1.5", mode === m ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink")}
          >
            {m === "ai" ? "Write it with AI" : "Start blank"}
          </button>
        ))}
      </div>
      {mode === "ai" ? (
        hasAiKey ? (
          <div>
            <Label htmlFor="prompt">Describe the page</Label>
            <Textarea
              id="prompt"
              name="prompt"
              rows={5}
              required
              minLength={5}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Who is it for, what are you offering, what should visitors do?"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {EXAMPLES.map((ex) => (
                <button key={ex} type="button" onClick={() => setPrompt(ex)} className="rounded-full bg-surface-muted px-2.5 py-1 text-left text-xs text-muted hover:text-ink">
                  <Sparkles className="mr-1 inline size-3" />
                  {ex.length > 60 ? `${ex.slice(0, 58)}…` : ex}
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted">Takes 20–60 seconds. Uses your AI connection (Settings → AI); business details come from Custom values.</p>
          </div>
        ) : (
          <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning">
            Connect AI first in Settings → AI (an admin can do this), or start blank.
          </p>
        )
      ) : null}
      <Field label="Page name" hint={mode === "ai" ? "optional" : undefined} name="title" required={mode === "blank"} placeholder="e.g. Whitening offer" />
      <Field
        label="Web address"
        hint="optional (made from the name)"
        name="slug"
        placeholder="e.g. whitening-offer"
        pattern="[a-z0-9]([a-z0-9\-]{0,62}[a-z0-9])?"
        title="Lowercase letters, numbers and dashes"
        maxLength={64}
      />
    </>
  );
}
