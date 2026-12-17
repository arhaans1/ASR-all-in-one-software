// Where a funnel sends people next (docs/FUNNELS.md "Steps"): its forms after a submit (written onto the forms when
// the steps change) and its booking calendars after a booking (worked out when the page is shown). Pure.

/**
 * Steps nobody is sent to as "the next step": the templates' pages for disqualified answers (call booking's "Not a fit",
 * which sits between the booking page and the confirmation). A test keeps this in step with the templates.
 */
export const NOT_A_NEXT_STEP = new Set(["not_a_fit"]);

export type NextStepCandidate = {
  key: string;
  kind: string;
  /** Page steps: the page's address (null when it has none, or, where only live pages count, isn't published). */
  slug: string | null;
  /** Page steps: the verified domain the page is live on (app.page_live_host), when there is one. */
  host?: string | null;
  /** Checkout and link steps: the link as saved ({{funnel.*}} allowed). */
  url: string | null;
};

/**
 * A checkout or link step's link with {{funnel.*}} filled in: a full https:// link, or the app's own address (its
 * checkout pages; plain http on a local or test server). Anything else is no link.
 */
export function funnelStepLink(url: string | null, merge: Record<string, string>, origin: string | null): string | null {
  const v = (url ?? "").replace(/\{\{\s*funnel\.([a-z_]+)\s*\}\}/g, (_, k: string) => merge[k] ?? "").trim();
  return /^https:\/\/\S+$/.test(v) || (origin && /^\S+$/.test(v) && v.startsWith(`${origin}/`)) ? v : null;
}

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * The first of `steps` (the ones after the current step, in order) that can take a visitor: its link, and whether it's
 * one of the account's own pages (on its verified domain, https://<domain>/<slug>, else the app's /p/<account>/<slug>)
 * rather than a checkout or outside link.
 */
export function firstNextStepLink(
  steps: NextStepCandidate[],
  opts: { origin: string | null; subAccountId: string; merge: Record<string, string> },
): { url: string; page: boolean } | null {
  for (const s of steps) {
    if (NOT_A_NEXT_STEP.has(s.key)) continue;
    if (s.kind === "page") {
      if (!s.slug) continue;
      const host = s.host?.toLowerCase() ?? null;
      if (host && HOST.test(host) && host.length <= 253) return { url: `https://${host}/${s.slug}`, page: true };
      if (opts.origin) return { url: `${opts.origin}/p/${opts.subAccountId}/${s.slug}`, page: true };
    } else if (s.kind === "checkout" || s.kind === "link") {
      const link = funnelStepLink(s.url, opts.merge, opts.origin);
      if (link) return { url: link, page: false };
    }
  }
  return null;
}

/** The first of `steps` (the ones after the current step, in order) that can take a visitor, as a full link. */
export function firstNextStep(steps: NextStepCandidate[], opts: { origin: string | null; subAccountId: string; merge: Record<string, string> }): string | null {
  return firstNextStepLink(steps, opts)?.url ?? null;
}
