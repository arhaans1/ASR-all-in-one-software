"use client";

import type { CamInputs, JobKind } from "@asr/core";
import type { LibraryPickKind } from "@asr/core/library-client";
import { Boxes, FileText, Image as ImageIcon, Images, LayoutTemplate, Mail, Megaphone, MonitorPlay, Settings2, Sparkles } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { saveCamInputsAction, startJobAction } from "@/app/generator-actions";
import { Badge, Button, Card, Input, Label, Select, Textarea } from "@/components/ui";
import { Sheet } from "@/components/ui/overlay";
import { LibraryPicker } from "@/components/library-picker";

type Job = { id: string; kind: string; status: string; costUsd: string; itemId: string | null; funnelId: string | null; error: string | null; createdAt: string };
type CopyKind = "sales_copy" | "ad_copy" | "nurture" | "page_build";
type ImgKind = "mockups" | "lms_banners" | "image_ads";
const IMAGE: Record<ImgKind, { label: string; icon: typeof FileText; help: string }> = {
  mockups: { label: "Product mockups", icon: Boxes, help: "A 3D box per module and bonus, then the mega bundle. Saved to Product Boxes." },
  lms_banners: { label: "LMS banners", icon: MonitorPlay, help: "1280x720 banners for the course, each module and bonus, in the mockups' style. Needs the mockups first." },
  image_ads: { label: "Meta image ads", icon: ImageIcon, help: "Every approved ad concept in 1:1, 4:5 and 9:16, recomposed for each size. Needs approved ad copy." },
};
const KIND: Record<CopyKind, { label: string; icon: typeof FileText; help: string }> = {
  sales_copy: { label: "Sales page copy", icon: FileText, help: "Long-form CAM letter, scored against the playbook (90+ or it shows what's weak)." },
  ad_copy: { label: "Image ad copy", icon: Megaphone, help: "5 buying-angle concepts: on-image copy, caption, Meta headlines." },
  nurture: { label: "Nurture sequences", icon: Mail, help: "15 recovery and 20 buyer emails, the assessment unlock and call-booking messages, six weeks of WhatsApp group posts." },
  page_build: { label: "Build sales + thank-you pages", icon: LayoutTemplate, help: "From the APPROVED sales copy, into this funnel's draft pages. Never publishes." },
};
const TONE: Record<string, "neutral" | "warning" | "success" | "danger"> = { queued: "neutral", running: "warning", revising: "warning", needs_review: "success", completed: "success", failed: "danger", cancelled: "neutral", stuck: "danger" };
const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);

const ALL_LABELS: Record<string, string> = { ...Object.fromEntries(Object.entries(KIND).map(([k, v]) => [k, v.label])), ...Object.fromEntries(Object.entries(IMAGE).map(([k, v]) => [k, v.label])) };

export function Generators({
  subAccountId,
  funnels,
  funnelId,
  inputs,
  jobs,
  canGenerate,
  canEdit,
  imageProvider,
}: {
  subAccountId: string;
  funnels: { id: string; name: string; type: string }[];
  funnelId: string | null;
  inputs: CamInputs;
  jobs: Job[];
  canGenerate: boolean;
  canEdit: boolean;
  imageProvider: string;
}) {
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
  /** `pick`: "Add from Library" beside it (a box with one address per line gets the file's address on a new line). */
  const field = (k: keyof typeof f, label: string, opts: { area?: boolean; hint?: string; pick?: LibraryPickKind } = {}) => (
    <div>
      <Label htmlFor={`cam-${k}`} hint={opts.hint}>
        {label}
      </Label>
      <div className={opts.pick ? "flex items-start gap-2" : undefined}>
        {opts.area ? <Textarea id={`cam-${k}`} rows={3} className={opts.pick ? "min-w-0 flex-1" : undefined} value={String(f[k] ?? "")} onChange={(e) => set(k, e.target.value)} /> : <Input id={`cam-${k}`} className={opts.pick ? "min-w-0 flex-1" : undefined} value={String(f[k] ?? "")} onChange={(e) => set(k, e.target.value)} />}
        {opts.pick ? (
          <LibraryPicker
            kind={opts.pick}
            onPick={(file) => {
              const now = String(f[k] ?? "").trim();
              set(k, opts.area && now ? `${now}\n${file.url}` : file.url);
            }}
          />
        ) : null}
      </div>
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
        unlockModule: Math.min(30, Math.max(1, Number(f.unlockModule) || 3)),
      });
      if (!res.ok) return void toast.error(res.error);
      toast.success("Inputs saved.");
      setOpen(false);
      router.refresh();
    });
  const run = (kind: JobKind, batch = false) =>
    start(async () => {
      const res = await startJobAction(subAccountId, kind, funnelId, { batch });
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
        <div className="grid gap-3 p-5 md:grid-cols-2 xl:grid-cols-4">
          {(Object.keys(KIND) as CopyKind[]).map((k) => {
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
      ) : null}
      {canGenerate ? (
        <div className="border-t border-line p-5">
          <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted uppercase">
            <Images className="size-4" /> Images
          </p>
          <div className="grid gap-3 md:grid-cols-3">
            {(Object.keys(IMAGE) as ImgKind[]).map((k) => {
              const K = IMAGE[k];
              const needsMockups = k === "lms_banners" && !jobs.some((j) => j.kind === "mockups" && j.funnelId === funnelId && (j.status === "needs_review" || j.status === "completed"));
              const off = busy || !funnelId || needsMockups;
              return (
                <div key={k} className={`rounded-lg border border-line p-4 ${off ? "opacity-60" : ""}`}>
                  <K.icon className="size-5 text-brand" />
                  <p className="mt-2 text-sm font-semibold text-ink">{K.label}</p>
                  <p className="mt-1 text-xs text-muted">{K.help}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" disabled={off} onClick={() => run(k)}>
                      Draft now
                    </Button>
                    <Button size="sm" variant="secondary" disabled={off || imageProvider !== "openai"} title={imageProvider !== "openai" ? "Batch needs OpenAI as the image provider (Agency → AI settings)" : undefined} onClick={() => run(k, true)}>
                      Batch, cheaper, later
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-xs text-muted">
            Drafts are made at medium quality and checked by AI (title, logo, consistency, artifacts). Approve the ones you like to re-render them at high quality. Batch is half price and returns within 24 hours.{" "}
            <Link href={`/s/${subAccountId}/media`} className="text-brand hover:underline">
              Open the Library
            </Link>
          </p>
        </div>
      ) : (
        <p className="px-5 py-3 text-sm text-muted">Running generators needs the &quot;Generate with AI&quot; permission (the platform owner switches it on for the agency).</p>
      )}
      {jobs.length ? (
        <ul className="divide-y divide-line border-t border-line">
          {jobs.slice(0, 8).map((j) => (
            <li data-click-row="" key={j.id} className="flex items-center justify-between gap-3 px-5 py-2 text-sm">
              <RowLink href={`/s/${subAccountId}/project-studio/jobs/${j.id}`} className="font-medium text-ink hover:underline">
                {ALL_LABELS[j.kind] ?? j.kind}
              </RowLink>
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
            {field("unlockModule", "Module that unlocks the assessment call", { hint: "Nurture sequences; default 3" })}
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
            {field("vslUrl", "VSL (unlisted YouTube URL or a Library video)", { pick: "video" })}
            {field("whatsappGroupLink", "WhatsApp group link")}
            {field("lmsLoginLink", "Course / community login link")}
            {field("logoUrl", "Logo URL (transparent PNG)", { pick: "image" })}
            {field("colorsText", "Brand colours", { hint: "#hex, comma-separated" })}
            {field("fonts", "Fonts")}
          </div>
          {field("photosText", "Coach photo URLs, one per line", { area: true, pick: "image" })}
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
