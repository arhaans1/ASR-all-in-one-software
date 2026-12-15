import type { AiAssistantMessage, AiChatClient, AiChatMessage, AiChatTool, AiChatToolCall, AiChatToolResult } from "../ai-chat";
import { UserFacingError } from "../errors";
import type { BuildMessage, BuildMessageRole } from "./sessions";

/**
 * The Build with AI agent loop (docs/AI-BUILDER.md): the model answers, calls tools, reads their results and goes on
 * until it has nothing left to do, at most `maxToolCalls` tool calls per run, and stops early (to be continued by the
 * next request) when `deadline` passes so one request never outlives the server's time limit. Every message is saved as
 * it happens, so a reload, another tab or an outside AI (MCP get_ai_build_session) sees the same thread.
 */

export type BuildEvent =
  | { type: "text"; delta: string }
  | { type: "assistant"; text: string; toolCalls: { id: string; name: string }[] }
  | { type: "tool_start"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_end"; id: string; name: string; ok: boolean; summary: string; meta?: Record<string, unknown> }
  | { type: "status"; message: string };

export type ToolOutcome = { content: string; isError?: boolean; summary?: string; meta?: Record<string, unknown> };

export type BuildStop = "done" | "tool_limit" | "time" | "refusal" | "max_tokens";

export type StoredBuildContent =
  | { text: string; images?: { url: string }[]; selection?: BuildSelection | null; /** The build's state, for the model only (buildContextNote). */ context?: string }
  | { text: string; toolCalls: AiChatToolCall[]; raw?: AiAssistantMessage["raw"] }
  | { results: (AiChatToolResult & { summary?: string; meta?: Record<string, unknown> })[] };

/** The element the person clicked in the preview ("Select element"), sent with their next message. */
export type BuildSelection = { pageId: string; pageTitle?: string; label?: string; path?: string; html?: string; nodeId?: string };

const MAX_RESULT_CHARS = 80_000;

export function selectionNote(s: BuildSelection): string {
  const where = [s.pageTitle ? `page "${s.pageTitle}" (page_id ${s.pageId})` : `page_id ${s.pageId}`, s.label ? `element: ${s.label}` : "", s.nodeId ? `node_id ${s.nodeId}` : "", s.path ? `CSS path: ${s.path}` : ""]
    .filter(Boolean)
    .join(", ");
  return `\n\n[The person selected one element in the preview: ${where}. Change only this element unless they ask for more.${s.html ? `\nIts current HTML:\n${s.html.slice(0, 6000)}` : ""}]`;
}

/**
 * The stored thread as chat messages. A run that stopped between a tool call and its result (a crash, a closed tab)
 * gets a result saying so, so the thread stays valid for every provider.
 */
export function toChatMessages(stored: Pick<BuildMessage, "role" | "content">[]): AiChatMessage[] {
  const out: AiChatMessage[] = [];
  let pending: AiChatToolCall[] = [];
  const closePending = (got: Set<string>) => {
    const missing = pending.filter((c) => !got.has(c.id));
    pending = [];
    return missing.map((c) => ({ id: c.id, name: c.name, content: "This step didn't finish (the run was interrupted). Check the current state before trying again.", isError: true }));
  };
  for (const m of stored) {
    const c = m.content as Record<string, unknown>;
    if (m.role === "tool") {
      const results = ((c.results as AiChatToolResult[]) ?? []).map((r) => ({ id: r.id, name: r.name, content: r.content, isError: r.isError }));
      const missing = closePending(new Set(results.map((r) => r.id)));
      out.push({ role: "tool", results: [...results, ...missing] });
      continue;
    }
    if (pending.length) out.push({ role: "tool", results: closePending(new Set()) });
    if (m.role === "user") {
      const sel = c.selection as BuildSelection | null | undefined;
      const context = typeof c.context === "string" && c.context ? `${c.context}\n\n` : "";
      out.push({ role: "user", text: context + String(c.text ?? "") + (sel ? selectionNote(sel) : ""), images: (c.images as { url: string }[] | undefined) ?? undefined });
    } else {
      const toolCalls = (c.toolCalls as AiChatToolCall[]) ?? [];
      out.push({ role: "assistant", text: String(c.text ?? ""), toolCalls, raw: c.raw as AiAssistantMessage["raw"] });
      pending = toolCalls;
    }
  }
  if (pending.length) out.push({ role: "tool", results: closePending(new Set()) });
  return out;
}

export async function runBuildLoop(opts: {
  client: AiChatClient;
  system: string;
  history: AiChatMessage[];
  /** The tools on offer, or a function read before every model call (a build loads tool groups as it goes). */
  tools: AiChatTool[] | (() => AiChatTool[]);
  execute: (call: AiChatToolCall) => Promise<ToolOutcome>;
  save: (messages: { role: BuildMessageRole; content: StoredBuildContent; inputTokens?: number; outputTokens?: number }[]) => Promise<void>;
  emit: (event: BuildEvent) => void;
  maxToolCalls?: number;
  /** Epoch ms: no new model call starts after this. */
  deadline?: number;
  signal?: AbortSignal;
}): Promise<{ stop: BuildStop; inputTokens: number; outputTokens: number; toolCalls: number; modelCalls: number }> {
  const { client, system, tools, execute, save, emit } = opts;
  const max = opts.maxToolCalls ?? 25;
  const history = [...opts.history];
  let inputTokens = 0;
  let outputTokens = 0;
  let toolCalls = 0;
  let modelCalls = 0;
  for (;;) {
    if (opts.signal?.aborted) throw new UserFacingError("Stopped.");
    if (opts.deadline && Date.now() > opts.deadline) return { stop: "time", inputTokens, outputTokens, toolCalls, modelCalls };
    const result = await client.chat({ system, messages: history, tools: typeof tools === "function" ? tools() : tools, onText: (delta) => emit({ type: "text", delta }), signal: opts.signal });
    modelCalls++;
    inputTokens += result.inputTokens;
    outputTokens += result.outputTokens;
    const msg = result.message;
    history.push(msg);
    await save([{ role: "assistant", content: { text: msg.text, toolCalls: msg.toolCalls, ...(msg.raw ? { raw: msg.raw } : {}) }, inputTokens: result.inputTokens, outputTokens: result.outputTokens }]);
    emit({ type: "assistant", text: msg.text, toolCalls: msg.toolCalls.map((c) => ({ id: c.id, name: c.name })) });
    if (result.stop === "refusal") return { stop: "refusal", inputTokens, outputTokens, toolCalls, modelCalls };
    if (result.stop === "max_tokens") return { stop: "max_tokens", inputTokens, outputTokens, toolCalls, modelCalls };
    if (!msg.toolCalls.length) return { stop: "done", inputTokens, outputTokens, toolCalls, modelCalls };

    // Tools run one after another: later calls often use what earlier ones made (a form, then the page that shows it).
    const results: (AiChatToolResult & { summary?: string; meta?: Record<string, unknown> })[] = [];
    for (const call of msg.toolCalls) {
      if (toolCalls >= max) {
        results.push({ id: call.id, name: call.name, content: "Not run: this turn reached its limit of tool calls. Tell the person what is left; they can say \"continue\".", isError: true });
        continue;
      }
      toolCalls++;
      emit({ type: "tool_start", id: call.id, name: call.name, args: call.args });
      let outcome: ToolOutcome;
      try {
        outcome = await execute(call);
      } catch (error) {
        outcome = { content: error instanceof UserFacingError ? error.message : "That step failed on our side. Try again.", isError: true };
        if (!(error instanceof UserFacingError)) console.error("ai-build tool error", call.name, error);
      }
      const content = outcome.content.length > MAX_RESULT_CHARS ? `${outcome.content.slice(0, MAX_RESULT_CHARS)}\n…(cut: ${outcome.content.length} characters in all)` : outcome.content;
      const summary = outcome.summary ?? (outcome.isError ? content.slice(0, 200) : call.name);
      results.push({ id: call.id, name: call.name, content, ...(outcome.isError ? { isError: true } : {}), summary, ...(outcome.meta ? { meta: outcome.meta } : {}) });
      emit({ type: "tool_end", id: call.id, name: call.name, ok: !outcome.isError, summary, meta: outcome.meta });
    }
    history.push({ role: "tool", results: results.map(({ summary: _s, meta: _m, ...r }) => r) });
    await save([{ role: "tool", content: { results } }]);
    if (toolCalls >= max) return { stop: "tool_limit", inputTokens, outputTokens, toolCalls, modelCalls };
  }
}
