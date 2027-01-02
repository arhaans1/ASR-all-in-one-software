import "server-only";
import { isMemberBlocked, MEMBER_BLOCKED_MESSAGE, UserFacingError, type AgentActions } from "@asr/core";
import type { UserClaims } from "@asr/db";
import { z } from "zod";
import { makeCtx, type ToolFn } from "@/lib/mcp/context";
import { registerTools } from "@/lib/mcp";

/**
 * The app's own actions (the MCP connector's tools) for an AI agent working in one client account (docs/AI-BRAIN.md
 * "Actions"): run as the person it's talking with, under RLS and their role, and never in another account.
 */

/** What can be changed on a call, besides the agent's own tools: small things that can be put right. No sending, publishing or deleting. */
export const VOICE_CHANGES = [
  "create_contact", "update_contact", "tag_contacts", "add_contact_note", "set_contact_dnd", "create_task", "update_task", "finish_manual_action",
  "create_opportunity", "update_opportunity", "update_calendar", "set_calendar_date_hours", "reschedule_appointment", "set_appointment_status", "book_appointment_for_contact",
];

export type AgentTool = { name: string; description: string; shape: z.ZodRawShape; readOnly: boolean; destructive: boolean; strict: boolean; run: (args: never) => Promise<unknown> };

/** Every tool that works in one client account, by name. */
export function accountTools(claims: UserClaims, origin: string, subAccountId: string): Map<string, AgentTool> {
  const ctx = makeCtx({ userId: claims.sub, fixedSubAccountId: subAccountId, claims }, origin);
  const all = new Map<string, AgentTool>();
  const collect: ToolFn = (name, description, input, run, opts = {}) => {
    // Only what stays inside this account, and never an agent training, calling with or switching on an agent.
    if (Object.keys(input).some((k) => k !== "sub_account_id" && /(^|_)(agency|(sub_)?account)_ids?$/.test(k)) || !("sub_account_id" in input)) return;
    if (/(voice|ai)_agent/.test(name)) return;
    all.set(name, { name, description, shape: input, readOnly: !!opts.readOnly, destructive: !!opts.destructive, strict: !!opts.strict, run: run as AgentTool["run"] });
  };
  registerTools(collect, ctx);
  return all;
}

/** The JSON Schema of a tool's arguments, without the account (it's filled in). */
export function toolParameters(shape: z.ZodRawShape): Record<string, unknown> {
  const { sub_account_id: _sub, ...rest } = shape as Record<string, z.ZodType>;
  const schema = z.toJSONSchema(z.object(rest), { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

export function toolError(error: unknown): string {
  if (error instanceof UserFacingError) return error.message;
  if (error instanceof z.ZodError) return `Invalid input: ${error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`;
  if ((error as { cause?: { code?: string } }).cause?.code === "42501") return "Their role doesn't allow that here.";
  if (isMemberBlocked(error)) return MEMBER_BLOCKED_MESSAGE;
  console.error("agent tool error", error instanceof Error ? error.message : "error");
  return "That didn't work on our side.";
}

const SMALL = new Set(["the", "and", "for", "with", "from", "into", "all", "any", "their", "them", "this", "that", "client", "account", "please", "want", "what", "how", "get"]);
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !SMALL.has(w)).map((w) => w.replace(/(ies|s)$/, (e) => (e === "ies" ? "y" : "")));
/** The tools that fit a few words best. */
export function searchTools(tools: Iterable<AgentTool>, query: string, most = 6): AgentTool[] {
  const q = [...new Set(words(query))];
  return [...tools]
    .map((t) => {
      const [name, about] = [new Set(words(t.name)), new Set(words(t.description))];
      return { t, score: q.reduce((n, w) => n + (name.has(w) ? 4 : 0) + (about.has(w) ? 1 : 0), 0) / Math.sqrt(name.size || 1) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, most)
    .map((x) => x.t);
}

export async function runAgentTool(t: AgentTool, subAccountId: string, args: Record<string, unknown>): Promise<{ ok: boolean; text: string }> {
  try {
    const given = { ...args, sub_account_id: subAccountId };
    const input = (t.strict ? z.strictObject(t.shape) : z.object(t.shape)).parse(given);
    return { ok: true, text: JSON.stringify(await t.run(input as never)) ?? "Done." };
  } catch (error) {
    return { ok: false, text: toolError(error) };
  }
}

/** On a call: anything can be looked up, VOICE_CHANGES can be changed. */
export const voiceActions = (claims: UserClaims, origin: string) => ({ subAccountId }: { subAccountId: string }): AgentActions => {
  let loaded: Map<string, AgentTool> | null = null;
  const tools = () => (loaded ??= new Map([...accountTools(claims, origin, subAccountId)].filter(([name, t]) => !t.destructive && (t.readOnly || VOICE_CHANGES.includes(name)))));
  return {
    search: async (query) => searchTools(tools().values(), query).map((t) => ({ name: t.name, description: t.description, parameters: toolParameters(t.shape) })),
    run: async (name, args) => {
      const t = tools().get(name);
      if (!t) return { ok: false, text: "There's no such action on calls. Look with find_actions, or give the team a task (create_task).", changes: false };
      return { ...(await runAgentTool(t, subAccountId, args)), changes: !t.readOnly };
    },
  };
};
