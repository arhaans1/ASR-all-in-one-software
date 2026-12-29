"use client";

import { videoEmbed } from "@asr/core/course-video";
import { FileVideo } from "@/components/video/file-video";
import type { StepGuide } from "@asr/core/project-guides";
import { Check, ChevronDown, ExternalLink, Loader2, Lock, MapPin, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";
import { toast } from "sonner";
import { CopyText } from "@/components/copy-text";
import { Badge, Button, buttonClass } from "@/components/ui";
import { cn } from "@/components/ui/cn";

export type ClientStep = {
  id: string;
  name: string;
  done: boolean;
  isApproval: boolean;
  isOnboarding: boolean;
  /** The task it waits for, while that isn't done (docs/ONBOARDING-REVAMP.md "Task timing and order"). */
  waitingFor?: string | null;
  guide: StepGuide;
  /** Resolved links for the guide's actions and embed. */
  actions: { label: string; url: string; primary?: boolean }[];
  embedUrl: string | null;
};

/** The client's steps: each opens to a short guide with the links they need and a "done" button. */
export function ClientSteps({ steps, done, onSet, quiet }: { /** Something else on the page still waits for them: don't say nothing does. */ quiet?: boolean; steps: ClientStep[]; done: ClientStep[]; onSet: (taskId: string, done: boolean) => Promise<{ ok: true; data: boolean } | { ok?: false; error: string }> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [ticks, setTick] = useOptimistic<Record<string, boolean>, { id: string; done: boolean }>({}, (s, a) => ({ ...s, [a.id]: a.done }));
  const [open, setOpen] = useState<string | null>(steps[0]?.id ?? null);
  const [showDone, setShowDone] = useState(false);

  const set = (id: string, value: boolean) =>
    start(async () => {
      setTick({ id, done: value });
      const res = await onSet(id, value);
      if (!res.ok) return void toast.error(res.error);
      if (value) toast.success("Done. Thank you!");
      const next = steps.find((s) => s.id !== id && !(ticks[s.id] ?? s.done));
      setOpen(next?.id ?? null);
      router.refresh();
    });

  const openSteps = steps.filter((s) => !(ticks[s.id] ?? s.done));
  const doneSteps = [...done, ...steps.filter((s) => ticks[s.id] ?? s.done)].filter((s, i, a) => a.findIndex((x) => x.id === s.id) === i && (ticks[s.id] ?? s.done));

  return (
    <div className="space-y-3">
      {openSteps.length === 0 && !quiet ? <p className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">Nothing is waiting on you right now. 🎉 We'll let you know here when there is.</p> : null}
      {openSteps.map((s, i) => {
        const expanded = open === s.id;
        const embed = videoEmbed(s.embedUrl);
        return (
          <div key={s.id} className={cn("rounded-xl border bg-surface shadow-xs", expanded ? "border-brand/40 ring-2 ring-brand/10" : "border-line")}>
            <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : s.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand/10 text-xs font-semibold text-brand">{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-[11px] font-semibold tracking-wide text-muted uppercase">{s.guide.eyebrow}</span>
                <span className="block font-medium text-ink">{s.name}</span>
              </span>
              {s.isApproval ? <Badge tone="warning">Your approval</Badge> : null}
              <ChevronDown className={cn("size-4 shrink-0 text-muted transition-transform", expanded && "rotate-180")} />
            </button>
            {expanded ? (
              <div className="space-y-4 border-t border-line px-4 py-4 text-sm">
                <p className="text-ink">{s.guide.summary}</p>
                {embed?.kind === "iframe" ? <iframe src={embed.src} title={s.name} className="aspect-video w-full rounded-lg border border-line" allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen /> : null}
                {embed?.kind === "video" ? <FileVideo src={embed.src} fallback={embed.fallback} title={s.name} className="aspect-video w-full rounded-lg border border-line bg-black" /> : null}
                {s.guide.bullets?.length ? (
                  s.guide.numbered ? (
                    <ol className="list-decimal space-y-1 pl-5 text-ink">{s.guide.bullets.map((b) => <li key={b}>{b}</li>)}</ol>
                  ) : (
                    <ul className="list-disc space-y-1 pl-5 text-ink">{s.guide.bullets.map((b) => <li key={b}>{b}</li>)}</ul>
                  )
                ) : null}
                {s.guide.copyValue ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-muted px-3 py-2">
                    <span className="text-muted">{s.guide.copyValue.label}:</span>
                    <code className="font-mono font-medium text-ink">{s.guide.copyValue.value}</code>
                    <CopyText text={s.guide.copyValue.value} />
                  </div>
                ) : null}
                {s.guide.where ? <p className="flex items-center gap-1.5 text-xs text-muted"><MapPin className="size-3.5" /> {s.guide.where}</p> : null}
                {s.guide.note ? <p className="rounded-lg bg-warning/10 px-3 py-2 text-warning">{s.guide.note}</p> : null}
                <div className="flex flex-wrap items-center gap-2">
                  {s.actions.map((a) => (
                    a.url.startsWith("/") ? (
                      // The in-app onboarding form opens here, not in a new tab.
                      <a key={a.label} href={a.url} className={buttonClass(a.primary ? "secondary" : "ghost", "sm")}>
                        {a.label}
                      </a>
                    ) : (
                      <a key={a.label} href={a.url} target="_blank" rel="noreferrer" className={buttonClass(a.primary ? "secondary" : "ghost", "sm")}>
                        {a.label} <ExternalLink />
                      </a>
                    )
                  ))}
                  {s.waitingFor ? (
                    <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-muted" data-testid="step-waiting">
                      <Lock className="size-3.5" /> Opens once “{s.waitingFor}” is done
                    </span>
                  ) : (
                    <Button size="sm" className="ml-auto" disabled={pending} onClick={() => set(s.id, true)}>
                      {pending ? <Loader2 className="animate-spin" /> : <Check />} {s.guide.doneLabel}
                    </Button>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
      {doneSteps.length ? (
        <div className="pt-1">
          <button type="button" onClick={() => setShowDone(!showDone)} aria-expanded={showDone} className="flex items-center gap-1 text-sm font-medium text-muted hover:text-ink">
            <ChevronDown className={cn("size-4 transition-transform", showDone && "rotate-180")} /> Done ({doneSteps.length})
          </button>
          {showDone ? (
            <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-surface">
              {doneSteps.map((s) => (
                <li key={s.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <Check className="size-4 text-success" />
                  <span className="min-w-0 flex-1 text-muted line-through">{s.name}</span>
                  <button type="button" disabled={pending} onClick={() => set(s.id, false)} className="inline-flex items-center gap-1 text-xs text-muted hover:text-ink">
                    <RotateCcw className="size-3" /> Undo
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
