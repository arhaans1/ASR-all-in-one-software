import { z } from "zod";
import type { TemplatePhase } from "./project-templates";

/**
 * Onboarding steps per agency (docs/ONBOARDING-REVAMP.md §9): the checklist a managed client works through before the
 * project starts. Browser-safe (the Client delivery editor uses it). The built-in kinds are covered by the onboarding
 * form, which ticks them itself, so they keep fixed task keys; "link" and "custom" steps get step_<slug> keys and the
 * client ticks them. Required steps become the project's onboarding tasks (they lock the Project overview for the
 * client); optional ones are ordinary client tasks in the same phase. The database checks the same rules
 * (app.onboarding_steps_check).
 */

export type OnboardingStepKind = "form" | "logo" | "photos" | "testimonials" | "meta" | "payment" | "domain" | "link" | "custom";
export type OnboardingStep = { key: string; kind: OnboardingStepKind; name: string; required: boolean; url?: string; help?: string };

/** The built-in kinds: their fixed task key, the default name, what the editor calls them and the Onboarding step that covers them. */
export const ONBOARDING_STEP_KINDS = {
  form: { key: "fill_worksheet", name: "Fill in the onboarding form", label: "Onboarding form", wizard: "contact" },
  logo: { key: "upload_logo", name: "Upload your logo", label: "Logo upload", wizard: "files" },
  photos: { key: "upload_images", name: "Upload your photos", label: "Photos upload", wizard: "files" },
  testimonials: { key: "upload_testimonials", name: "Upload testimonials & case studies", label: "Testimonials upload", wizard: "files" },
  meta: { key: "meta_access", name: "Give us Meta Ads access", label: "Meta access", wizard: "meta" },
  payment: { key: "payment_gateway", name: "Share your Razorpay keys or login", label: "Payment keys", wizard: "payment" },
  domain: { key: "domain_access", name: "Share your domain login or DNS access", label: "Domain / DNS access", wizard: "domain" },
} as const satisfies Record<string, { key: string; name: string; label: string; wizard: string }>;
export type BuiltinStepKind = keyof typeof ONBOARDING_STEP_KINDS;
export const BUILTIN_STEP_KINDS = Object.keys(ONBOARDING_STEP_KINDS) as BuiltinStepKind[];
export const isBuiltinStepKind = (k: string): k is BuiltinStepKind => k in ONBOARDING_STEP_KINDS;

export const STEP_KIND_LABELS: Record<OnboardingStepKind, string> = {
  ...Object.fromEntries(BUILTIN_STEP_KINDS.map((k) => [k, ONBOARDING_STEP_KINDS[k].label])),
  link: "Open a link",
  custom: "Custom step",
} as Record<OnboardingStepKind, string>;

/** What an agency uses until it changes the list: the seven things the onboarding form collects, all required. */
export const BUILTIN_ONBOARDING_STEPS: OnboardingStep[] = BUILTIN_STEP_KINDS.map((kind) => ({ key: ONBOARDING_STEP_KINDS[kind].key, kind, name: ONBOARDING_STEP_KINDS[kind].name, required: true }));

/** The Onboarding tab section that covers a step (null for link and custom steps, which the client ticks). */
export const stepWizardSection = (s: Pick<OnboardingStep, "kind">): string | null => (isBuiltinStepKind(s.kind) ? ONBOARDING_STEP_KINDS[s.kind].wizard : null);

/** A step_<slug> key for a new link or custom step that isn't taken yet. */
export function newStepKey(name: string, taken: readonly string[]): string {
  const slug =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32) || "step";
  let key = `step_${slug}`;
  for (let n = 2; taken.includes(key); n++) key = `step_${slug}_${n}`;
  return key;
}

const step = z
  .object({
    key: z.string().trim().max(60).optional(),
    kind: z.enum(["form", "logo", "photos", "testimonials", "meta", "payment", "domain", "link", "custom"]),
    name: z.string().trim().min(1, "Name every onboarding step").max(120, "Step names can be up to 120 characters"),
    required: z.boolean().default(true),
    url: z.string().trim().max(1000).nullish(),
    help: z.string().trim().max(500, "Help can be up to 500 characters").nullish(),
  })
  .superRefine((s, ctx) => {
    if (s.kind === "link" && !/^https:\/\/\S{3,}$/.test(s.url ?? "")) ctx.addIssue({ code: "custom", message: `"${s.name}" needs an https:// link` });
  });

export const onboardingStepsInput = z.array(step).max(30, "Up to 30 onboarding steps");

/**
 * Cleans a list from the editor or MCP: built-in kinds get their fixed key (each kind once); link and custom steps keep
 * a valid step_ key they already have, or get a new one from their name. Empty help and links on other kinds go.
 */
export function cleanOnboardingSteps(input: unknown): OnboardingStep[] {
  const parsed = onboardingStepsInput.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Check the onboarding steps.");
  const out: OnboardingStep[] = [];
  for (const s of parsed.data) {
    const taken = out.map((x) => x.key);
    let key: string;
    if (isBuiltinStepKind(s.kind)) {
      key = ONBOARDING_STEP_KINDS[s.kind].key;
      if (taken.includes(key)) throw new Error(`"${STEP_KIND_LABELS[s.kind]}" can be listed once.`);
    } else {
      key = s.key && /^step_[a-z0-9_]{1,40}$/.test(s.key) && !taken.includes(s.key) ? s.key : newStepKey(s.name, taken);
    }
    out.push({ key, kind: s.kind, name: s.name, required: s.required, ...(s.kind === "link" ? { url: s.url! } : {}), ...(s.help ? { help: s.help } : {}) });
  }
  return out;
}

/** The project's Client Onboarding phase from the agency's steps: required ones lock the Project overview. */
export function onboardingPhase(steps: readonly OnboardingStep[]): TemplatePhase | null {
  if (!steps.length) return null;
  return { name: "Client Onboarding", tasks: steps.map((s) => ({ name: s.name, owner: "client" as const, taskKey: s.key, ...(s.required ? { isOnboarding: true } : {}) })) };
}
