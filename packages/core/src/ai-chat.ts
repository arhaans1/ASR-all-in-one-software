import { CLAUDE_WITH_FALLBACK, rethrowProviderError, type AiCredential } from "./ai";
import { AI_PROVIDERS, type AiProvider } from "./ai-providers";
import { UserFacingError } from "./errors";

/**
 * Chat with tools and streaming over the account's own AI connection (docs/AI-BUILDER.md): Claude through the Anthropic
 * SDK, ChatGPT, Grok and OpenRouter through the OpenAI-compatible API. Messages are provider-neutral so a thread can be
 * stored once and replayed to any provider; Claude's own answer blocks (thinking included) are kept in `raw` and passed
 * back unchanged while the same model continues the thread.
 */

export type AiChatToolCall = { id: string; name: string; args: Record<string, unknown> };
export type AiChatToolResult = { id: string; name: string; content: string; isError?: boolean };
export type AiChatImage = { url: string };

export type AiChatMessage =
  | { role: "user"; text: string; images?: AiChatImage[] }
  | { role: "assistant"; text: string; toolCalls: AiChatToolCall[]; raw?: { provider: AiProvider; model: string; content: unknown } }
  | { role: "tool"; results: AiChatToolResult[] };

export type AiAssistantMessage = Extract<AiChatMessage, { role: "assistant" }>;

/** A tool the model may call: `parameters` is a JSON Schema object. */
export type AiChatTool = { name: string; description: string; parameters: Record<string, unknown> };

export type AiChatStop = "end" | "tool_use" | "max_tokens" | "refusal";

export type AiChatResult = { message: AiAssistantMessage; stop: AiChatStop; inputTokens: number; outputTokens: number };

export type AiChatRequest = {
  system: string;
  messages: AiChatMessage[];
  tools: AiChatTool[];
  /** Called with each piece of the answer's text as it arrives. */
  onText?: (delta: string) => void;
  signal?: AbortSignal;
  maxTokens?: number;
  /** Someone is waiting on the line: answer with as little thinking as the model allows. */
  quick?: boolean;
};

export type AiChatClient = { provider: AiProvider; model: string; chat(request: AiChatRequest): Promise<AiChatResult> };

/** Parses a tool call's arguments; a broken one becomes {} with the text kept, so the tool can report it. */
export function parseToolArgs(text: string | undefined | null): Record<string, unknown> {
  if (!text?.trim()) return {};
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { _invalid: text.slice(0, 200) };
  } catch {
    return { _invalid: text.slice(0, 200) };
  }
}

// ── Anthropic ──────────────────────────────────────────────────────────────────────────

type AnthropicBlock = { type: string; [k: string]: unknown };
type AnthropicParam = { role: "user" | "assistant"; content: AnthropicBlock[] };

export function toAnthropicMessages(messages: AiChatMessage[], model: string): AnthropicParam[] {
  const out: AnthropicParam[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      const images: AnthropicBlock[] = (m.images ?? []).map((i) => ({ type: "image", source: { type: "url", url: i.url } }));
      out.push({ role: "user", content: [...images, { type: "text", text: m.text || "(no text)" }] });
    } else if (m.role === "assistant") {
      // The model's own blocks (thinking, fallbacks) go back unchanged to the same model; others get the plain parts.
      if (m.raw?.provider === "anthropic" && m.raw.model === model && Array.isArray(m.raw.content)) {
        out.push({ role: "assistant", content: m.raw.content as AnthropicBlock[] });
        continue;
      }
      const content: AnthropicBlock[] = [];
      if (m.text.trim()) content.push({ type: "text", text: m.text });
      for (const c of m.toolCalls) content.push({ type: "tool_use", id: c.id, name: c.name, input: c.args });
      if (!content.length) content.push({ type: "text", text: "(no reply)" });
      out.push({ role: "assistant", content });
    } else {
      out.push({ role: "user", content: m.results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: r.content, ...(r.isError ? { is_error: true } : {}) })) });
    }
  }
  return out;
}

function anthropicClient(credential: AiCredential): AiChatClient {
  const { model, apiKey } = credential;
  return {
    provider: "anthropic",
    model,
    async chat({ system, messages, tools, onText, signal, maxTokens, quick }) {
      try {
        const { default: Anthropic } = await import("@anthropic-ai/sdk");
        const client = new Anthropic({ apiKey, timeout: 600_000, maxRetries: 1 });
        const fallback = CLAUDE_WITH_FALLBACK.has(model);
        const body = {
          model,
          max_tokens: maxTokens ?? 64000,
          // The tools and system prompt stay the same through a build, so the history is cached between steps.
          cache_control: { type: "ephemeral" as const },
          output_config: { effort: quick ? ("low" as const) : ("medium" as const) },
          system,
          tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
          messages: toAnthropicMessages(messages, model),
          ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
        };
        const stream = client.beta.messages.stream(body as never, { signal });
        stream.on("text", (delta: string) => onText?.(delta));
        const final = (await stream.finalMessage()) as unknown as {
          content: AnthropicBlock[];
          stop_reason: string | null;
          usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
        };
        const text = final.content.filter((b) => b.type === "text").map((b) => String(b.text ?? "")).join("");
        const toolCalls = final.content
          .filter((b) => b.type === "tool_use")
          .map((b) => ({ id: String(b.id), name: String(b.name), args: (b.input && typeof b.input === "object" ? b.input : {}) as Record<string, unknown> }));
        const stop: AiChatStop = final.stop_reason === "refusal" ? "refusal" : final.stop_reason === "max_tokens" ? "max_tokens" : toolCalls.length ? "tool_use" : "end";
        const u = final.usage;
        return {
          message: { role: "assistant", text, toolCalls: stop === "max_tokens" ? [] : toolCalls, raw: { provider: "anthropic", model, content: final.content } },
          stop,
          inputTokens: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
          outputTokens: u.output_tokens,
        };
      } catch (error) {
        if (error instanceof UserFacingError) throw error;
        if ((error as Error)?.name === "AbortError" || signal?.aborted) throw new UserFacingError("Stopped.");
        rethrowProviderError("anthropic", error);
      }
    },
  };
}

// ── OpenAI-compatible (ChatGPT, Grok, OpenRouter) ─────────────────────────────────────

type OpenAiParam = Record<string, unknown>;

export function toOpenAiMessages(system: string, messages: AiChatMessage[]): OpenAiParam[] {
  const out: OpenAiParam[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") {
      out.push(
        m.images?.length
          ? { role: "user", content: [...m.images.map((i) => ({ type: "image_url", image_url: { url: i.url } })), { type: "text", text: m.text || "(no text)" }] }
          : { role: "user", content: m.text || "(no text)" },
      );
    } else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: m.text || null,
        ...(m.toolCalls.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}),
      });
    } else {
      for (const r of m.results) out.push({ role: "tool", tool_call_id: r.id, content: r.isError ? `Error: ${r.content}` : r.content });
    }
  }
  return out;
}

/** `sarvam` is only for voice calls on a Sarvam key (voice/mind.ts); it isn't an AI connection of its own. */
export function openAiClient(credential: Omit<AiCredential, "provider"> & { provider: AiProvider | "sarvam" }): AiChatClient {
  const { provider, model, apiKey } = credential;
  return {
    provider: provider === "sarvam" ? "openai" : provider,
    model,
    async chat({ system, messages, tools, onText, signal, maxTokens, quick }) {
      try {
        const { default: OpenAI } = await import("openai");
        const client = new OpenAI({
          apiKey,
          timeout: 600_000,
          maxRetries: 1,
          ...(provider === "sarvam" ? { baseURL: "https://api.sarvam.ai/v1", defaultHeaders: { "api-subscription-key": apiKey } } : {}),
          ...(provider === "xai" ? { baseURL: "https://api.x.ai/v1" } : {}),
          ...(provider === "openrouter" ? { baseURL: "https://openrouter.ai/api/v1", defaultHeaders: { "X-Title": "ASR All-in-One" } } : {}),
        });
        const stream = client.chat.completions.stream(
          {
            model,
            messages: toOpenAiMessages(system, messages) as never,
            ...(tools.length ? { tools: tools.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
            ...(provider === "sarvam" ? { max_tokens: maxTokens ?? 2048 } : { max_completion_tokens: maxTokens ?? 32000 }),
            ...(quick && provider === "openai" && /^(gpt-5|o\d)/.test(model) ? { reasoning_effort: "low" as const } : {}),
            stream_options: { include_usage: true },
          },
          { signal },
        );
        stream.on("content", (delta: string) => onText?.(delta));
        const completion = await stream.finalChatCompletion();
        const choice = completion.choices[0];
        const msg = choice?.message;
        if (msg?.refusal) throw new UserFacingError(`${provider === "sarvam" ? "Sarvam AI" : AI_PROVIDERS[provider].label} declined this request. Try rephrasing it.`);
        const toolCalls = (msg?.tool_calls ?? [])
          .filter((c) => c.type === "function")
          .map((c, i) => {
            const fn = (c as { function: { name: string; arguments: string } }).function;
            return { id: c.id || `call_${i}`, name: fn.name, args: parseToolArgs(fn.arguments) };
          });
        const stop: AiChatStop = choice?.finish_reason === "length" ? "max_tokens" : choice?.finish_reason === "content_filter" ? "refusal" : toolCalls.length ? "tool_use" : "end";
        return {
          message: { role: "assistant", text: msg?.content ?? "", toolCalls: stop === "max_tokens" ? [] : toolCalls },
          stop,
          inputTokens: completion.usage?.prompt_tokens ?? 0,
          outputTokens: completion.usage?.completion_tokens ?? 0,
        };
      } catch (error) {
        if (error instanceof UserFacingError) throw error;
        if ((error as Error)?.name === "AbortError" || signal?.aborted) throw new UserFacingError("Stopped.");
        if (provider === "sarvam") throw error;
        rethrowProviderError(provider, error);
      }
    },
  };
}

export function createChatClient(credential: AiCredential): AiChatClient {
  return credential.provider === "anthropic" ? anthropicClient(credential) : openAiClient(credential);
}
