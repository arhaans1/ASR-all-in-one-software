/**
 * Where the "Build with AI" and "Edit with AI" buttons on the Funnels, Websites and step pages go (W2's chat builder,
 * docs/AI-BUILDER.md). Until its page exists the buttons show as "coming soon" instead of linking to a 404: set
 * AI_BUILDER_PATH to the route (relative to /s/<account>) once it ships.
 */
export const AI_BUILDER_PATH: string | null = null;

/** Build a new funnel or website with AI; null while the builder isn't live. */
export function aiBuildHref(subAccountId: string, target: "funnel" | "website"): string | null {
  return AI_BUILDER_PATH ? `/s/${subAccountId}/${AI_BUILDER_PATH}?target=${target}` : null;
}

/** Edit one page with AI; null while the builder isn't live. */
export function aiEditHref(subAccountId: string, pageId: string): string | null {
  return AI_BUILDER_PATH ? `/s/${subAccountId}/${AI_BUILDER_PATH}?page=${pageId}` : null;
}
