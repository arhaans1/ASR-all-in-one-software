"use client";

import type { CamInputs, JobKind } from "@asr/core";
import { FileText, LayoutTemplate, Megaphone, Settings2, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { saveCamInputsAction, startJobAction } from "@/app/generator-actions";
import { Badge, Button, Card, Input, Label, Select, Textarea } from "@/components/ui";
import { Sheet } from "@/components/ui/overlay";

type Job = { id: string; kind: string; status: string; costUsd: string; itemId: string | null; error: string | null; createdAt: string };
const KIND: Record<JobKind, { label: string; icon: typeof FileText; help: string }> = {
  sales_copy: { label: "Sales page copy", icon: FileText, help: "Long-form CAM letter, scored against the playbook (90+ or it shows what's weak)." },
  ad_copy: { label: "Image ad copy", icon: Megaphone, help: "5 buying-angle concepts: on-image copy, caption, Meta headlines." },
  page_build: { label: "Build sales + thank-you pages", icon: LayoutTemplate, help: "From the APPROVED sales copy, into this funnel's draft pages. Never publishes." },
};
const TONE: Record<string, "neutral" | "warning" | "success" | "danger"> = { queued: "neutral", running: "warning", revising: "warning", needs_review: "success", completed: "success", failed: "danger", cancelled: "neutral" };
const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);

export function Generators({ subAccountId, funnels, funnelId, inputs, jobs, canGenerate, canEdit }: { subAccountId: string; funnels: { id: string; name: string; type: string }[]; funnelId: string | null; inputs: CamInputs; jobs: Job[]; canGenerate: boolean; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  const router = useRouter();
  const [f, setF] = useState({
    ...inputs,
    modulesText: inputs.modules.join("\n"),
    bonusesText: inputs.bonuses.map((b) => (b.value ? `${b.title} | ${b.value}` : b.title)).join("\n"),
    testimonialsText: inputs.testimonials.map((t) => `${t.name} | ${t.quote}${t.result ? ` | ${t.result}` : ""}`).join("\n"),
    photosText: inputs.coachPhotoUrls.join("\n"),
    colorsText: inputs.brandColors.join(", "),
  });
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  const field = (k: keyof typeof f, label: string, opts: { area?: boolean; hint?: string } = {}) => (
    <div>
      <Label htmlFor={`cam-${k}`} hint={opts.hint}>
        {label}
      </Label>
      {opts.area ? <Textarea id={`cam-${k}`} rows={3} value={String(f[k] ?? "")} onChange={(e) => set(k, e.target.value)} /> : <Input id={`cam-${k}`} value={String(f[k] ?? "")} onChange={(e) => set(k, e.target.value)} />}
    </div>
  );
  const save = () =>
    start(async () => {
      const res = await saveCamInputsAction(subAccountId, funnelId, {
        courseName: f.courseName,
        umName: f.umName,
        price: f.price,
        guarantee: f.guarantee,
        modules: lines(f.modulesText),
        bonuses: lines(f.bonusesText).map((l) => {
          const [title, value] = l.split("|").map((x) => x.trim());
          return { title: title ?? "", value: value || undefined };
        }),
        testimonials: lines(f.testimonialsText).map((l) => {
          const [name, quote, result] = l.split("|").map((x) => x.trim());
          return { name: name ?? "", quote: quote ?? "", result: result || undefined };
        }),
        coachPhotoUrls: lines(f.photosText),
        brandColors: f.colorsText.split(/[\s,]+/).filter((c) => /^#[0-9a-fA-F]{6}$/.test(c)),
        coachName: f.coachName,
        originStory: f.originStory,
        credentials: f.credentials,
        buyerNotes: f.buyerNotes,
        nextProgramme: f.nextProgramme,
        vslUrl: f.vslUrl,
        whatsappGroupLink: f.whatsappGroupLink,
        lmsLoginLink: f.lmsLoginLink,
        logoUrl: f.logoUrl,
        fonts: f.fonts,
      });
      if (!res.ok) return void toast.error(res.error);
      toast.success("Inputs saved.");
      setOpen(false);
      router.refresh();
    });
  const run = (kind: JobKind) =>
    start(async () => {
      const res = await startJobAction(subAccountId, kind, funnelId);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Started. It runs in the background; this list updates as it goes.");
      router.push(`/s/${subAccountId}/project-studio/jobs/${res.data}`);
    });

  return (
    <Card className="mb-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <div>
          <p className="flex items-center gap-1.5 text-sm font-semibold text-ink">
            <Sparkles className="size-4 text-brand" /> Generators
          </p>
          <p className="text-xs text-muted">Generated copy is saved as a draft here; send it for review, then build pages from the approved version.</p>
        </div>
        <div className="flex items-center gap-2">
          <Select aria-label="Funnel" className="h-8 w-56 py-0 text-xs" value={funnelId ?? ""} onChange={(e) => router.push(`/s/${subAccountId}/project-studio${e.target.value ? `?funnel=${e.target.value}` : ""}`)}>
            <option value="">No funnel</option>
            {funnels.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
                {x.type === "cam" ? " (CAM)" : ""}
              </option>
            ))}
          </Select>
          {canEdit ? (
            <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
              <Settings2 /> CAM inputs
            </Button>
          ) : null}
        </div>
      </div>
      {canGenerate ? (
        <div className="grid gap-3 p-5 md:grid-cols-3">
          {(Object.keys(KIND) as JobKind[]).map((k) => {
            const K = KIND[k];
            return (
              <button key={k} type="button" disabled={busy || (k === "page_build" && !funnelId)} onClick={() => run(k)} className="rounded-lg border border-line p-4 text-left transition hover:border-brand disabled:opacity-50">
                <K.icon className="size-5 text-brand" />
                <p className="mt-2 text-sm font-semibold text-ink">{K.label}</p>
                <p className="mt-1 text-xs text-muted">{K.help}</p>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="px-5 py-3 text-sm text-muted">Running generators needs the &quot;Generate with AI&quot; permission (the platform owner switches it on for the agency).</p>
      )}
      {jobs.length ? (
        <ul className="divide-y divide-line border-t border-line">
          {jobs.slice(0, 8).map((j) => (
            <li key={j.id} className="flex items-center justify-between gap-3 px-5 py-2 text-sm">
              <Link href={`/s/${subAccountId}/project-studio/jobs/${j.id}`} className="font-medium text-ink hover:underline">
                {KIND[j.kind as JobKind]?.label ?? j.kind}
              </Link>
              <span className="flex items-center gap-2 text-xs text-muted">
                ${Number(j.costUsd).toFixed(2)} <Badge tone={TONE[j.status] ?? "neutral"}>{j.status.replace("_", " ")}</Badge>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <Sheet open={open} onOpenChange={setOpen} wide title="CAM inputs" description="Used by every generator for this funnel. Nothing is invented: leave a field empty and the generator asks for it.">
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            {field("courseName", "Course name")}
            {field("umName", "Unique mechanism (UM) name")}
            {field("price", "Price", { hint: "CAM default ₹699" })}
            {field("coachName", "Coach name")}
          </div>
          {field("modulesText", "Module titles, exact, one per line, in order", { area: true })}
          {field("bonusesText", "Bonus titles, one per line", { area: true, hint: "Title | value (optional)" })}
          {field("guarantee", "Refund / guarantee terms", { area: true })}
          {field("originStory", "Origin story", { area: true })}
          {field("credentials", "Credentials with hard numbers", { area: true })}
          {field("testimonialsText", "Testimonials, one per line", { area: true, hint: "Name | quote | result (optional)" })}
          {field("buyerNotes", "Buyer notes", { area: true })}
          <div className="grid gap-3 sm:grid-cols-2">
            {field("nextProgramme", "Next programme (for \"why so cheap\")")}
            {field("vslUrl", "VSL (unlisted YouTube URL)")}
            {field("whatsappGroupLink", "WhatsApp group link")}
            {field("lmsLoginLink", "Course / community login link")}
            {field("logoUrl", "Logo URL (transparent PNG)")}
            {field("colorsText", "Brand colours", { hint: "#hex, comma-separated" })}
            {field("fonts", "Fonts")}
          </div>
          {field("photosText", "Coach photo URLs, one per line", { area: true })}
          <div className="flex justify-end">
            <Button disabled={busy} onClick={save}>
              Save inputs
            </Button>
          </div>
        </div>
      </Sheet>
    </Card>
  );
}
