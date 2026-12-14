/**
 * Where the "Build with AI" and "Edit with AI" buttons on the Funnels, Websites and step pages go: the chat builder's
 * start page (docs/AI-BUILDER.md), which reads ?target=funnel|website and ?page=<id>. null shows them as "coming soon".
 */
export const AI_BUILDER_PATH: string | null = "build";

/** Build a new funnel or website with AI; null while the builder isn't live. */
export function aiBuildHref(subAccountId: string, target: "funnel" | "website"): string | null {
  return AI_BUILDER_PATH ? `/s/${subAccountId}/${AI_BUILDER_PATH}?target=${target}` : null;
}

/** Edit one page with AI; null while the builder isn't live. */
export function aiEditHref(subAccountId: string, pageId: string): string | null {
  return AI_BUILDER_PATH ? `/s/${subAccountId}/${AI_BUILDER_PATH}?page=${pageId}` : null;
}
