/** Browser-safe list of AI providers clients can connect with their own key. */
export const AI_PROVIDERS = {
  anthropic: {
    label: "Claude (Anthropic)",
    keyHint: "sk-ant-…",
    keyUrl: "https://console.anthropic.com/settings/keys",
    defaultModel: "claude-opus-5-5",
    models: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5 (best)" },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (faster, cheaper)" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (fastest, cheapest)" },
    ],
  },
  openai: {
    label: "ChatGPT (OpenAI)",
    keyHint: "sk-…",
    keyUrl: "https://platform.openai.com/api-keys",
    defaultModel: "gpt-5",
    models: [{ id: "gpt-5", label: "GPT-5" }],
  },
  xai: {
    label: "Grok (xAI)",
    keyHint: "xai-…",
    keyUrl: "https://console.x.ai",
    defaultModel: "grok-4",
    models: [{ id: "grok-4", label: "Grok 4" }],
  },
  openrouter: {
    label: "OpenRouter (many models, one account)",
    keyHint: "sk-or-…",
    keyUrl: "https://openrouter.ai/keys",
    defaultModel: "openai/gpt-5",
    models: [
      { id: "openai/gpt-5", label: "GPT-5 via OpenRouter" },
      { id: "anthropic/claude-opus-5.5", label: "Claude Opus 5.5 via OpenRouter" },
      { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5 via OpenRouter" },
      { id: "x-ai/grok-4", label: "Grok 4 via OpenRouter" },
    ],
  },
} as const;

export type AiProvider = keyof typeof AI_PROVIDERS;
export const AI_PROVIDER_KEYS = Object.keys(AI_PROVIDERS) as AiProvider[];
