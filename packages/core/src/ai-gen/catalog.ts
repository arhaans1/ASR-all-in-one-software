/** Browser-safe AI generator constants (providers, job types, default routing). */
export const GEN_PROVIDERS = ["anthropic", "openai", "xai", "openrouter"] as const;
export type GenProvider = (typeof GEN_PROVIDERS)[number];
export const JOB_TYPES = ["copy", "page_build", "image", "vision_qa"] as const;
export type JobType = (typeof JOB_TYPES)[number];

/** Defaults when the agency hasn't changed them (Agency → AI settings). */
export const DEFAULT_ROUTING: Record<JobType, { provider: GenProvider; model: string }> = {
  copy: { provider: "anthropic", model: "claude-sonnet-5-5" },
  page_build: { provider: "anthropic", model: "claude-opus-5-5" },
  image: { provider: "openai", model: "gpt-image-2.6" },
  vision_qa: { provider: "anthropic", model: "claude-sonnet-5-5" },
};
/** Model used when a job type falls back to another provider (the default provider has no key). */
export const FALLBACK_MODELS: Record<JobType, Record<GenProvider, string | null>> = {
  copy: { anthropic: "claude-sonnet-5-5", openai: "gpt-5", xai: "grok-4", openrouter: "openai/gpt-5" },
  page_build: { anthropic: "claude-opus-5-5", openai: "gpt-5", xai: "grok-4", openrouter: "openai/gpt-5" },
  vision_qa: { anthropic: "claude-sonnet-5-5", openai: "gpt-5", xai: "grok-4", openrouter: "openai/gpt-5" },
  image: { anthropic: null, openai: "gpt-image-2.6", xai: "grok-imagine-image-2.0", openrouter: null },
};
/**
 * The route for a job type: the agency's own choice, else the default, else (when the default provider has no key)
 * the first provider that has one, so an agency with only an xAI key still runs every job.
 */
export function pickRoute(jobType: JobType, custom: { provider: GenProvider; model: string } | undefined, hasKey: (p: GenProvider) => boolean) {
  if (custom) return custom;
  const def = DEFAULT_ROUTING[jobType];
  if (hasKey(def.provider)) return def;
  for (const provider of GEN_PROVIDERS) {
    const model = FALLBACK_MODELS[jobType][provider];
    if (model && hasKey(provider)) return { provider, model };
  }
  return def;
}
export const JOB_LABELS: Record<JobType, string> = { copy: "Copy", page_build: "Page build", image: "Images", vision_qa: "Image checks" };
export const IMAGE_MODELS: Record<string, string[]> = { openai: ["gpt-image-2.6"], xai: ["grok-imagine-image-2.0"] };
