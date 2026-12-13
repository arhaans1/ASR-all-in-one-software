"use client";

import { Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Label, Textarea } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { buildCourseWithAiAction } from "./actions";

const EXAMPLES = [
  "A 30-day home workout course for busy working women in India, no equipment, 20 minutes a day.",
  "Instagram Reels for local businesses: plan, shoot on a phone, edit in CapCut and post to get enquiries.",
  "Spoken English for job interviews: introductions, common questions, body language and mock interviews.",
];

/**
 * "Build with AI": describe the course; the account's own AI key drafts the title, description, modules and lessons
 * with short notes, saved as a draft that opens in the course editor (docs/COURSES.md "Build with AI").
 */
export function BuildCourseWithAi({ subAccountId }: { subAccountId: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const build = async () => {
    setBusy(true);
    try {
      const res = await buildCourseWithAiAction(subAccountId, { description: text });
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Planned "${res.data.title}": ${res.data.modules} modules, ${res.data.lessons} lessons. ${res.data.summary}`, { duration: 12_000 });
      router.push(`/s/${subAccountId}/learning/courses/${res.data.id}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !busy && setOpen(o)}
      title="Plan a course with AI"
      description="Describe the course: who it's for and what they'll learn. Your AI key drafts the modules and lessons with notes to record from; it's saved as a draft for you to add videos and publish."
      trigger={
        <Button type="button" variant="secondary">
          <Sparkles /> Build with AI
        </Button>
      }
    >
      <div className="space-y-3">
        <div>
          <Label htmlFor="course-ai">What's the course about?</Label>
          <Textarea id="course-ai" rows={5} maxLength={3000} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. A beginner's course on baking eggless cakes at home to sell to neighbours." />
        </div>
        <div className="flex flex-wrap gap-1.5" aria-label="Examples">
          {EXAMPLES.map((e) => (
            <button key={e} type="button" className="rounded-full border border-line px-2.5 py-1 text-left text-xs text-muted hover:bg-surface-muted" onClick={() => setText(e)}>
              {e.length > 70 ? `${e.slice(0, 68)}…` : e}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted">Lessons come with talking points and an action for students, and [placeholders] for your own stories. One AI request from your plan.</p>
        <div className="flex justify-end">
          <Button type="button" disabled={busy || text.trim().length < 10} onClick={() => void build()}>
            {busy ? "Planning…" : "Plan course"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
