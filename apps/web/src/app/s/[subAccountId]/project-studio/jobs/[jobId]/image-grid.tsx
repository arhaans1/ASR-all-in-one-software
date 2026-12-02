"use client";

import { CheckCheck, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { approveImagesAction, redoImagesAction } from "@/app/generator-actions";
import { Badge, Button, Textarea } from "@/components/ui";

export type GridImage = { key: string; label: string; title: string; status: string; url: string | null; w: number; h: number; quality: string | null; issues: string[]; hq: boolean };
const STATUS: Record<string, [string, "neutral" | "warning" | "success" | "danger"]> = {
  pending: ["Waiting", "neutral"],
  batched: ["In the batch", "neutral"],
  raw: ["Checking", "warning"],
  done: ["Passed checks", "success"],
  flagged: ["Needs a look", "danger"],
};

/** Generated images: pick some to redo with a note, or approve them for the high-quality render. */
export function ImageGrid({ subAccountId, jobId, images, canAct }: { subAccountId: string; jobId: string; images: GridImage[]; canAct: boolean }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [busy, start] = useTransition();
  const router = useRouter();
  const toggle = (k: string) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  const act = (fn: () => Promise<{ ok?: boolean; error?: string }>, done: string) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error ?? "Something went wrong.");
      toast.success(done);
      setPicked([]);
      setNote("");
      router.refresh();
    });
  const ready = images.filter((i) => i.url);
  return (
    <div className="space-y-4">
      {canAct && ready.length ? (
        <div className="space-y-2 rounded-lg border border-line p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span>{picked.length ? `${picked.length} selected` : "Select images below."}</span>
            <button type="button" className="text-brand hover:underline" onClick={() => setPicked(ready.map((i) => i.key))}>
              Select all
            </button>
            <button type="button" className="text-brand hover:underline" onClick={() => setPicked(ready.filter((i) => i.status === "flagged").map((i) => i.key))}>
              Select the ones that need a look
            </button>
          </div>
          <Textarea aria-label="What to change" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional note for a redo, e.g. Use the darker blue and make the title bigger." />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={busy || !picked.length} onClick={() => act(() => redoImagesAction(subAccountId, jobId, picked, note), "Redoing those images. The rest stay as they are.")}>
              <RotateCcw /> Redo selected
            </Button>
            <Button size="sm" disabled={busy || !picked.length} onClick={() => act(() => approveImagesAction(subAccountId, jobId, picked), "Approved. They're being re-rendered at high quality (the drafts are kept).")}>
              <CheckCheck /> Approve: render high quality
            </Button>
          </div>
        </div>
      ) : null}
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {images.map((i) => {
          const [label, tone] = STATUS[i.status] ?? STATUS.pending!;
          return (
            <li key={i.key} className={`overflow-hidden rounded-lg border ${picked.includes(i.key) ? "border-brand ring-2 ring-brand/30" : "border-line"}`}>
              <button type="button" disabled={!canAct || !i.url} onClick={() => toggle(i.key)} className="block w-full text-left">
                {i.url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={i.url} alt={i.label} loading="lazy" className="w-full bg-surface-muted object-contain" style={{ aspectRatio: `${i.w} / ${i.h}` }} />
                ) : (
                  <div className="flex items-center justify-center bg-surface-muted text-xs text-muted" style={{ aspectRatio: `${i.w} / ${i.h}` }}>
                    Not made yet
                  </div>
                )}
              </button>
              <div className="space-y-1 p-2 text-xs">
                <p className="font-medium text-ink">{i.label}</p>
                <p className="flex flex-wrap items-center gap-1 text-muted">
                  {i.w}×{i.h} <Badge tone={tone}>{label}</Badge>
                  {i.quality === "high" ? <Badge tone="success">High quality</Badge> : i.url ? <Badge tone="neutral">Draft</Badge> : null}
                  {i.hq ? <Badge tone="warning">Rendering high quality</Badge> : null}
                </p>
                {i.issues.length ? <p className="text-danger">{i.issues.join("; ")}</p> : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
