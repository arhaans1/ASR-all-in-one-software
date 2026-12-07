"use client";

import { ArrowLeft, ArrowRight, Check, Copy, ExternalLink, PlayCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button, buttonClass } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { cn } from "@/components/ui/cn";

/** Meta Business settings, Partners page: where the client adds the agency as a partner. */
export const META_PARTNERS_URL = "https://business.facebook.com/settings/partners";

type Shot = { menu: string[]; active: number; title: string; rows: string[]; highlight: "menu" | "button" | "input" | "toggles" | "save"; button?: string; input?: string };

/**
 * Illustrations of each screen (not screenshots): the layout and the control to press, drawn with the app's own
 * colours so they read in light and dark mode and never go stale when Meta restyles its pages.
 */
function Screen({ shot }: { shot: Shot }) {
  const hl = "fill-[var(--brand)]/15 stroke-[var(--brand)]";
  return (
    <svg viewBox="0 0 480 270" role="img" aria-label={shot.title} className="w-full rounded-lg border border-line bg-surface-muted">
      <rect x="0" y="0" width="480" height="22" className="fill-[var(--line)]" />
      {[12, 24, 36].map((x) => <circle key={x} cx={x} cy="11" r="3.5" className="fill-[var(--surface)]" />)}
      <rect x="60" y="5" width="300" height="12" rx="6" className="fill-[var(--surface)]" />
      <text x="70" y="14" fontSize="8" className="fill-[var(--muted)]">business.facebook.com/settings</text>
      {/* Left menu */}
      <rect x="0" y="22" width="130" height="248" className="fill-[var(--surface)]" />
      {shot.menu.map((m, i) => (
        <g key={m}>
          <rect x="8" y={34 + i * 24} width="114" height="18" rx="4" className={i === shot.active ? (shot.highlight === "menu" ? hl : "fill-[var(--brand)]/10") : "fill-transparent"} strokeWidth="1.5" />
          <text x="16" y={46 + i * 24} fontSize="9" fontWeight={i === shot.active ? 600 : 400} className={i === shot.active ? "fill-[var(--brand)]" : "fill-[var(--ink)]"}>{m}</text>
        </g>
      ))}
      {/* Page */}
      <text x="146" y="44" fontSize="12" fontWeight="600" className="fill-[var(--ink)]">{shot.title}</text>
      {shot.button ? (
        <g>
          <rect x="380" y="31" width="86" height="20" rx="5" className={shot.highlight === "button" ? hl : "fill-[var(--brand)]"} strokeWidth="2" />
          <text x="423" y="44" fontSize="9" fontWeight="600" textAnchor="middle" className={shot.highlight === "button" ? "fill-[var(--brand)]" : "fill-white"}>{shot.button}</text>
        </g>
      ) : null}
      {shot.input ? (
        <g>
          <text x="146" y="70" fontSize="9" className="fill-[var(--muted)]">Partner business ID</text>
          <rect x="146" y="76" width="220" height="22" rx="5" className={shot.highlight === "input" ? hl : "fill-[var(--surface)] stroke-[var(--line)]"} strokeWidth="2" />
          <text x="154" y="91" fontSize="10" className="fill-[var(--ink)]">{shot.input}</text>
        </g>
      ) : null}
      {shot.rows.map((r, i) => {
        const y = (shot.input ? 112 : 64) + i * 30;
        return (
          <g key={r}>
            <rect x="146" y={y} width="320" height="24" rx="5" className="fill-[var(--surface)] stroke-[var(--line)]" />
            <text x="156" y={y + 15} fontSize="9" className="fill-[var(--ink)]">{r}</text>
            {shot.highlight === "toggles" ? (
              <g>
                <rect x="420" y={y + 6} width="26" height="12" rx="6" className="fill-[var(--brand)]" />
                <circle cx="439" cy={y + 12} r="4.5" className="fill-white" />
              </g>
            ) : null}
          </g>
        );
      })}
      {shot.highlight === "save" ? (
        <g>
          <rect x="370" y="236" width="96" height="22" rx="5" className={hl} strokeWidth="2" />
          <text x="418" y="250" fontSize="9" fontWeight="600" textAnchor="middle" className="fill-[var(--brand)]">Save changes</text>
        </g>
      ) : null}
    </svg>
  );
}

const MENU = ["Users", "  People", "  Partners", "Accounts", "  Pages", "  Ad accounts", "Data sources", "  Datasets"];

/**
 * "Show me the process" on the onboarding form's Meta step (docs/ONBOARDING-REVAMP.md §3): how to add the agency as a
 * partner in Meta Business settings, one step at a time, with the agency's Business ID to copy.
 */
export function MetaAccessGuide({ agencyName, businessId }: { agencyName: string; businessId: string | null }) {
  const id = businessId ?? "our Business ID";
  const steps: { title: string; body: string; shot: Shot }[] = [
    {
      title: "Open Business settings",
      body: "Open Meta Business settings (the button below opens it) and pick the business that owns your Page and ad account.",
      shot: { menu: MENU, active: 0, title: "Business settings", rows: ["Your business", "Pages · 1", "Ad accounts · 1"], highlight: "menu" },
    },
    {
      title: "Go to Partners",
      body: "In the left menu, under Users, choose Partners. Press Add, then “Give a partner access to your assets”.",
      shot: { menu: MENU, active: 2, title: "Partners", rows: ["No partners yet"], highlight: "button", button: "Add" },
    },
    {
      title: "Enter our Business ID",
      body: `Type ${businessId ? `${agencyName}'s Business ID, ${id},` : "the Business ID we sent you"} and press Next.`,
      shot: { menu: MENU, active: 2, title: "Add a partner", rows: [], highlight: "input", input: id, button: "Next" },
    },
    {
      title: "Give full control",
      body: "For each kind of asset (Pages, Instagram accounts, Ad accounts and Datasets), pick yours and turn on full control (“Everything”).",
      shot: { menu: MENU, active: 4, title: "Assign assets", rows: ["Your Facebook Page", "Your Instagram account", "Your ad account", "Your dataset (pixel)"], highlight: "toggles" },
    },
    {
      title: "Save, then tick the box here",
      body: "Press Save changes. Back on this form, tick “I've added you as a partner”. We'll check the access on our side.",
      shot: { menu: MENU, active: 2, title: "Partners", rows: [`${agencyName} · Full control`], highlight: "save" },
    },
  ];
  const [i, setI] = useState(0);
  const step = steps[i]!;
  return (
    <Dialog
      wide
      title="Give us Meta access"
      description={`${i + 1} of ${steps.length}: ${step.title}`}
      trigger={
        <Button type="button" variant="secondary" size="sm">
          <PlayCircle className="size-4" /> Show me the process
        </Button>
      }
    >
      <div className="space-y-4" data-testid="meta-guide">
        <ol className="flex gap-1" aria-label="Steps">
          {steps.map((s, n) => (
            <li key={s.title} className="flex-1">
              <button type="button" onClick={() => setI(n)} aria-label={`Step ${n + 1}: ${s.title}`} aria-current={n === i ? "step" : undefined} className={cn("block h-1.5 w-full rounded-full", n <= i ? "bg-brand" : "bg-line")} />
            </li>
          ))}
        </ol>
        <Screen shot={step.shot} />
        <p className="text-sm text-ink">{step.body}</p>
        {i === 2 && businessId ? (
          <button
            type="button"
            onClick={() => void navigator.clipboard.writeText(businessId).then(() => toast.success("Business ID copied"))}
            className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface-muted px-3 py-1.5 font-mono text-sm text-ink hover:border-line-strong"
          >
            {businessId} <Copy className="size-3.5 text-muted" />
          </button>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <a href={META_PARTNERS_URL} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")}>
            Open Meta Business settings <ExternalLink className="size-3.5" />
          </a>
          <span className="flex-1" />
          <Button type="button" variant="ghost" size="sm" disabled={i === 0} onClick={() => setI(i - 1)}>
            <ArrowLeft className="size-4" /> Back
          </Button>
          {i < steps.length - 1 ? (
            <Button type="button" size="sm" onClick={() => setI(i + 1)}>
              Next <ArrowRight className="size-4" />
            </Button>
          ) : (
            <span className="inline-flex items-center gap-1 text-sm font-medium text-success"><Check className="size-4" /> That&apos;s it</span>
          )}
        </div>
      </div>
    </Dialog>
  );
}
