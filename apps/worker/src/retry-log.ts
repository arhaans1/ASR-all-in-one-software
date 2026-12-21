/**
 * Diagnostics for retry receipts: the recipient's phone couldn't decrypt a message we sent and asks for it again. Each
 * step is kept per channel (the newest RETRY_LOG_MAX), printed to the container's log and served at
 * GET /sessions/:id/retries (server.ts), so a "Waiting for this message" can be traced without SSH:
 *   receipt   the retry receipt arrived: which kind of id asked (lid / pn), its device, the retry count, keys or not
 *   lookup    getMessage: our copy found in memory or the database, or none (sent-messages.ts)
 *   accepted  Baileys took the retry (under its resend limit)
 *   resend    Baileys sent it again: to the asking device only (fixed), or to every device (the upstream bug)
 *   session   Baileys replaced the Signal session with that device first (keys in the receipt, a mismatch, a recreate)
 *   skipped   not sent again: resend limit reached, or no copy
 *   error     sending again failed
 * Only message ids, kinds of id and device numbers are kept: never a phone number, a private id or a message's text.
 *
 * Root cause of the lasting "Waiting for this message" (Baileys 7.2.1, unchanged up to 7.2.4): a retry from the
 * recipient's phone (device 0, e.g. "<lid>@lid" without ":<device>") was answered with a brand-new fan-out of the
 * message to every device, without the retry count and without device_fanout="false". WhatsApp Web and whatsmeow
 * answer a retry to the device that asked only, with its count. patches/@whiskeysockets__baileys@7.2.1.patch does the
 * same; baileysRetryPatched() checks the installed copy has it.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { jidDecode, type BinaryNode } from "@whiskeysockets/baileys";
import { jidKind } from "./sent-messages";

export const RETRY_LOG_MAX = 200;
/** The markers the patch leaves in Baileys' messages-recv.js: resend to the asking device, and the resend's <retry t>. */
export const RETRY_PATCH_MARKERS = ["ASR patch (retry-to-requesting-device)", "ASR patch (retry-stanza-t)"];

export type RetryStep = "receipt" | "lookup" | "accepted" | "resend" | "session" | "skipped" | "error";
export type RetryEvent = { at: string; step: RetryStep; id: string | null; detail: string };

let patched: boolean | undefined;
/** Whether the installed Baileys answers a retry to the asking device only, with its <retry t> (the patch is applied). */
export function baileysRetryPatched(): boolean {
  if (patched === undefined) {
    try {
      const main = createRequire(import.meta.url).resolve("@whiskeysockets/baileys");
      const source = readFileSync(join(dirname(main), "Socket", "messages-recv.js"), "utf8");
      patched = RETRY_PATCH_MARKERS.every((marker) => source.includes(marker));
    } catch {
      patched = false;
    }
  }
  return patched;
}

/** "lid device 0", "pn device 12": who asked, without the number. */
export function deviceOf(jid: string | null | undefined): string {
  const device = jid ? (jidDecode(jid)?.device ?? 0) : null;
  return `${jidKind(jid)}${device === null ? "" : ` device ${device}`}`;
}

/** A retry receipt as a line: who asked, the count, whether it brought keys, how many messages. */
export function describeRetryReceipt(node: BinaryNode): { id: string | null; detail: string } {
  const children = Array.isArray(node.content) ? (node.content as BinaryNode[]) : [];
  const retry = children.find((c) => c.tag === "retry");
  const items = children.find((c) => c.tag === "list");
  const more = Array.isArray(items?.content) ? (items.content as BinaryNode[]).length : 0;
  const from = node.attrs.participant ?? node.attrs.from;
  const parts = [`from ${deviceOf(from)}`, `count ${retry?.attrs.count ?? "?"}`, children.some((c) => c.tag === "keys") ? "with keys" : "no keys"];
  if (node.attrs.recipient) parts.push(`recipient ${jidKind(node.attrs.recipient)}`);
  if (more) parts.push(`${more + 1} messages`);
  return { id: node.attrs.id ?? null, detail: parts.join(", ") };
}

type LogObj = Record<string, unknown> | undefined;
/** Baileys' own log lines about retries (most are "debug"), turned into steps. */
const BAILEYS_LINES: Record<string, (o: LogObj) => { step: RetryStep; id?: string | null; detail: string }> = {
  "recv retry request": (o) => ({ step: "accepted", id: idsOf(o), detail: `from ${deviceOf(participantOf(o))}` }),
  "prepared session for retry resend": (o) => ({
    step: "resend",
    detail: [
      o?.sendToAll ? `to EVERY device of the chat as a new fan-out (unpatched Baileys)` : `to ${deviceOf(o?.participant as string)} only`,
      o?.injectedFromBundle ? "session from the receipt's keys" : o?.shouldRecreateSession ? `session recreated (${String(o?.recreateReason ?? "")})` : "existing session",
    ].join(", "),
  }),
  "will not send message again, as sent too many times": (o) => ({ step: "skipped", id: idsOf(o), detail: "resend limit reached" }),
  "recv retry request, but message not available": (o) => ({ step: "skipped", id: (o?.id as string) ?? null, detail: "no copy of the message to resend" }),
  "error in sending message again": (o) => ({ step: "error", id: idsOf(o), detail: firstLine(o?.trace) }),
  "failed to inject session from retry receipt": (o) => ({ step: "error", detail: `couldn't use the receipt's keys: ${firstLine((o?.error as Error)?.message ?? o?.error)}` }),
  "reg id mismatch on retry without bundle, deleting session": (o) => ({ step: "session", detail: `registration id changed for ${deviceOf(o?.participant as string)}: session deleted` }),
  "base key collision on retry, forcing fresh session": (o) => ({ step: "session", detail: `same base key again for ${deviceOf(o?.participant as string)}: session deleted` }),
  "recreating session for outgoing retry": (o) => ({ step: "session", detail: `recreating the session with ${deviceOf(o?.participant as string)} (${String(o?.reason ?? "")})` }),
};

function idsOf(o: LogObj): string | null {
  const ids = (o?.ids as unknown[] | undefined) ?? [(o?.attrs as { id?: string } | undefined)?.id];
  const list = ids.filter((x): x is string => typeof x === "string");
  return list.length ? list.join(",") : null;
}
function participantOf(o: LogObj): string | undefined {
  return (o?.key as { participant?: string } | undefined)?.participant ?? (o?.attrs as { from?: string } | undefined)?.from;
}
function firstLine(v: unknown): string {
  return String(v ?? "unknown error").split("\n")[0]!.slice(0, 300);
}

/** A Baileys log call (pino: an object, then the message) as a retry step, or null when it isn't about retries. */
export function baileysRetryLine(args: unknown[]): { step: RetryStep; id?: string | null; detail: string } | null {
  const [first, second] = args;
  const msg = typeof first === "string" ? first : typeof second === "string" ? second : undefined;
  const map = msg ? BAILEYS_LINES[msg] : undefined;
  return map ? map(typeof first === "object" && first !== null ? (first as LogObj) : undefined) : null;
}

export class RetryLog {
  private byChannel = new Map<string, RetryEvent[]>();
  /** The id of the retry Baileys is working on per channel (its log lines about the resend don't name it). */
  private current = new Map<string, string | null>();
  constructor(
    private print: (line: string) => void = (line) => console.log(`[wa] ${line}`),
    private max = RETRY_LOG_MAX,
  ) {}

  add(channelId: string, step: RetryStep, id: string | null | undefined, detail: string) {
    if (step === "accepted" || step === "receipt") this.current.set(channelId, id ?? null);
    const theId = id === undefined ? (this.current.get(channelId) ?? null) : id;
    const list = this.byChannel.get(channelId) ?? [];
    list.push({ at: new Date().toISOString(), step, id: theId, detail });
    if (list.length > this.max) list.splice(0, list.length - this.max);
    this.byChannel.set(channelId, list);
    this.print(`retry ${theId ?? "?"} ${step}: ${detail}`);
  }

  /** Newest first. */
  list(channelId: string): RetryEvent[] {
    return [...(this.byChannel.get(channelId) ?? [])].reverse();
  }

  forget(channelId: string) {
    this.byChannel.delete(channelId);
    this.current.delete(channelId);
  }
}
