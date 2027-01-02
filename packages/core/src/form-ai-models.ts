import type { AiProvider } from "./ai-providers";

/**
 * The models the forms' AI answer check can use, per provider; the first is its quick, cheap one and the default
 * (docs/FORMS.md "The model"). Browser-safe. The check has about 8 seconds, so quick models come first.
 */
export const LEAD_CHECK_MODELS: Record<AiProvider, readonly { id: string; label: string }[]> = {
  xai: [
    { id: "grok-4.20-non-reasoning", label: "Grok 4.20 Fast" },
    { id: "grok-4.7", label: "Grok 4.7 (smarter, slower)" },
    { id: "grok-4", label: "Grok 4" },
  ],
  anthropic: [
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (smarter, slower)" },
    { id: "claude-opus-5-5", label: "Claude Opus 5.5 (smartest, slowest)" },
  ],
  openai: [
    { id: "gpt-5-mini", label: "GPT-5 mini" },
    { id: "gpt-5", label: "GPT-5 (smarter, slower)" },
  ],
  openrouter: [
    { id: "openai/gpt-5-mini", label: "GPT-5 mini via OpenRouter" },
    { id: "openai/gpt-5", label: "GPT-5 via OpenRouter" },
    { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5 via OpenRouter" },
    { id: "x-ai/grok-4", label: "Grok 4 via OpenRouter" },
  ],
};

export const LEAD_CHECK_MODEL_IDS: readonly string[] = Object.values(LEAD_CHECK_MODELS).flatMap((m) => m.map((x) => x.id));

/** The form's own choice while the connected key can use it, else that provider's quick model. */
export const leadCheckModel = (provider: AiProvider, choice: string): string =>
  (LEAD_CHECK_MODELS[provider].find((m) => m.id === choice) ?? LEAD_CHECK_MODELS[provider][0]!).id;
