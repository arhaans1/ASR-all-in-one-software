/** Browser-safe AI generator constants (providers, job types, default routing). */
export const GEN_PROVIDERS = ["anthropic", "openai", "xai", "openrouter"] as const;
export type GenProvider = (typeof GEN_PROVIDERS)[number];
export const JOB_TYPES = ["copy", "page_build", "image", "vision_qa"] as const;
export type JobType = (typeof JOB_TYPES)[number];

/** Defaults when the agency hasn't changed them (Agency → AI settings). */
export const DEFAULT_ROUTING: Record<JobType, { provider: GenProvider; model: string }> = {
  copy: { provider: "anthropic", model: "claude-sonnet-5-5" },
  page_build: { provider: "anthropic", model: "claude-opus-5-5" },
  image: { provider: "xai", model: "grok-imagine-image-2.0" },
  vision_qa: { provider: "anthropic", model: "claude-sonnet-5-5" },
};
export const JOB_LABELS: Record<JobType, string> = { copy: "Copy", page_build: "Page build", image: "Images", vision_qa: "Image checks" };
export const IMAGE_MODELS: Record<string, string[]> = { xai: ["grok-imagine-image-2.0"], openai: ["gpt-image-2.6"] };
