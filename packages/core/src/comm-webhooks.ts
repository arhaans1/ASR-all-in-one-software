/**
 * Outbound webhooks for new Team Chat / Client Hub messages (docs/COMM-HUB.md "Webhooks"): a teammate's own, or the
 * agency's (its owners). Settings are read and changed as the signed-in person (RLS on comm_hub_webhooks); sending runs
 * with the service role after a message was saved. Every filter (chat type, clients, own messages, what the owner may
 * read) is applied in the database before anything is sent (app.comm_webhooks_claim, migration 1509).
 */
import { commHubWebhooks, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import {
  COMM_WEBHOOK_CHAT_TYPES,
  COMM_WEBHOOK_FILTER_MODES,
  COMM_WEBHOOK_MESSAGE_EVENT,
  COMM_WEBHOOK_SIGNATURE_HEADER,
  COMM_WEBHOOK_TEST_EVENT,
  type CommWebhook,
  type CommWebhookChatType,
  type CommWebhookFilterMode,
} from "./comm-webhooks-client";
import { hasPgCode, UserFacingError } from "./errors";
import { appOrigin } from "./trigger-links";
import { checkWebhookUrl, type Lookup } from "./webhook-out";

export * from "./comm-webhooks-client";

type ServiceRun = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type SendDeps = { fetch?: typeof fetch; lookup?: Lookup; now?: () => Date };

// ── Settings (as the signed-in person) ───────────────────────────────────────────────────────────────────────────

const clientIds = z.array(z.uuid()).max(500, "Up to 500 client accounts.");
export const commWebhookInput = z.object({
  name: z.string().trim().min(1, "Give the webhook a name.").max(80, "Names can be up to 80 characters."),
  url: z.string().trim().min(1, "Enter the address to send to.").max(2000, "That address is too long."),
  enabled: z.boolean().default(true),
  clientFilterMode: z.enum(COMM_WEBHOOK_FILTER_MODES).default("all"),
  includedSubAccountIds: clientIds.default([]),
  excludedSubAccountIds: clientIds.default([]),
  chatTypes: z.array(z.enum(COMM_WEBHOOK_CHAT_TYPES)).min(1, "Pick at least one kind of chat.").default(["client"]).transform((v) => [...new Set(v)]),
  skipOwnMessages: z.boolean().default(true),
});
export type CommWebhookInput = z.input<typeof commWebhookInput>;

const missing = () => new UserFacingError("Webhook not found.");

/** The database's own checks (22023 with a message, 42501 not allowed) as messages people see. */
function friendly(error: unknown): never {
  if (hasPgCode(error, "42501")) throw new UserFacingError("You can't do that here.");
  if (hasPgCode(error, "22023")) {
    const raw = String((error as { cause?: { message?: string } }).cause?.message ?? (error as Error).message ?? "").trim();
    throw new UserFacingError(raw ? `${raw.charAt(0).toUpperCase()}${raw.slice(1)}.` : "That didn't work.");
  }
  throw error;
}

function checkRules(v: { scope: "personal" | "agency"; clientFilterMode: CommWebhookFilterMode; includedSubAccountIds: string[]; chatTypes: string[] }) {
  if (v.scope === "agency" && v.chatTypes.includes("dm")) throw new UserFacingError("Direct messages are private, so an agency-wide webhook can't send them. Use a personal webhook for yours.");
  if (v.clientFilterMode === "selected" && v.chatTypes.includes("client") && !v.includedSubAccountIds.length) throw new UserFacingError("Pick at least one client account, or switch to all clients.");
}
async function checkUrl(url: string, lookup?: Lookup) {
  const problem = await checkWebhookUrl(url, lookup);
  if (problem) throw new UserFacingError(`${problem}.`);
}

function newSecret() {
  const secret = randomBytes(32).toString("hex");
  return { secret, sealed: encryptSecret(secret), last4: secret.slice(-4) };
}

const columns = {
  id: commHubWebhooks.id,
  ownerUserId: commHubWebhooks.ownerUserId,
  name: commHubWebhooks.name,
  url: commHubWebhooks.url,
  secretLast4: commHubWebhooks.secretLast4,
  enabled: commHubWebhooks.enabled,
  clientFilterMode: commHubWebhooks.clientFilterMode,
  includedSubAccountIds: commHubWebhooks.includedSubAccountIds,
  excludedSubAccountIds: commHubWebhooks.excludedSubAccountIds,
  chatTypes: commHubWebhooks.chatTypes,
  skipOwnMessages: commHubWebhooks.skipOwnMessages,
  lastDeliveredAt: commHubWebhooks.lastDeliveredAt,
  lastStatusCode: commHubWebhooks.lastStatusCode,
  lastError: commHubWebhooks.lastError,
  createdAt: commHubWebhooks.createdAt,
};
type Row = Omit<CommWebhook, "scope" | "clientFilterMode" | "chatTypes" | "lastDeliveredAt" | "createdAt"> & {
  ownerUserId: string | null; clientFilterMode: string; chatTypes: string[]; lastDeliveredAt: Date | null; createdAt: Date;
};
const toWebhook = ({ ownerUserId, ...r }: Row): CommWebhook => ({
  ...r,
  scope: ownerUserId ? "personal" : "agency",
  clientFilterMode: r.clientFilterMode as CommWebhookFilterMode,
  chatTypes: r.chatTypes as CommWebhookChatType[],
  lastDeliveredAt: r.lastDeliveredAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
});

/** Whether the person may manage the agency-wide webhooks (its owners, by their own membership). */
export async function canManageAgencyWebhooks(tx: UserTx, agencyId: string): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.comm_webhook_owner(${agencyId}::uuid) as ok`);
  return !!row?.ok;
}

/** Your own webhooks and, for agency owners, the agency's. */
export async function listCommWebhooks(tx: UserTx, agencyId: string): Promise<CommWebhook[]> {
  return (await tx.select(columns).from(commHubWebhooks).where(eq(commHubWebhooks.agencyId, agencyId)).orderBy(asc(commHubWebhooks.createdAt), asc(commHubWebhooks.id))).map(toWebhook);
}

/** One of them (RLS). Throws when it isn't there for you, or is another agency's. */
export async function getCommWebhook(tx: UserTx, agencyId: string, id: string): Promise<CommWebhook> {
  const row = (await listCommWebhooks(tx, agencyId)).find((w) => w.id === id);
  if (!row) throw missing();
  return row;
}

/** Makes a webhook. The signing secret comes back this once; only a sealed copy is kept. */
export async function createCommWebhook(tx: UserTx, scope: { agencyId: string; userId: string }, kind: "personal" | "agency", raw: CommWebhookInput, deps: { lookup?: Lookup } = {}): Promise<{ webhook: CommWebhook; signingSecret: string }> {
  const v = commWebhookInput.parse(raw);
  checkRules({ ...v, scope: kind });
  if (kind === "agency" && !(await canManageAgencyWebhooks(tx, scope.agencyId))) throw new UserFacingError("Only agency owners can make agency-wide webhooks.");
  await checkUrl(v.url, deps.lookup);
  const s = newSecret();
  const uuids = (ids: string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;
  // Written out: signed-in people may set only these columns (the delivery results are the server's).
  const [row] = await tx.execute<{ id: string }>(sql`
    insert into comm_hub_webhooks (agency_id, owner_user_id, created_by, name, url, signing_secret, secret_last4, enabled, client_filter_mode,
      included_sub_account_ids, excluded_sub_account_ids, chat_types, skip_own_messages)
    values (${scope.agencyId}::uuid, ${kind === "agency" ? null : scope.userId}::uuid, ${scope.userId}::uuid, ${v.name}, ${v.url}, ${s.sealed}, ${s.last4}, ${v.enabled},
      ${v.clientFilterMode}, ${uuids(v.includedSubAccountIds)}, ${uuids(v.excludedSubAccountIds)}, ${`{${v.chatTypes.join(",")}}`}::text[], ${v.skipOwnMessages})
    returning id`).catch(friendly);
  return { webhook: await getCommWebhook(tx, scope.agencyId, row!.id), signingSecret: s.secret };
}

/** Changes only what's passed. */
export async function updateCommWebhook(tx: UserTx, agencyId: string, id: string, patch: Partial<CommWebhookInput>, deps: { lookup?: Lookup } = {}): Promise<CommWebhook> {
  const before = await getCommWebhook(tx, agencyId, id);
  const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  if (!Object.keys(given).length) return before;
  const next = commWebhookInput.parse({ ...before, ...given });
  checkRules({ ...next, scope: before.scope });
  if (next.url !== before.url) await checkUrl(next.url, deps.lookup);
  const set = Object.fromEntries(Object.keys(given).filter((k) => k in next).map((k) => [k, next[k as keyof typeof next]]));
  if (!Object.keys(set).length) return before;
  const rows = await tx.update(commHubWebhooks).set(set).where(eq(commHubWebhooks.id, id)).returning({ id: commHubWebhooks.id }).catch(friendly);
  if (!rows.length) throw new UserFacingError("You can't do that here.");
  return getCommWebhook(tx, agencyId, id);
}

/** A new signing secret, shown this once; the old one stops being used at once. */
export async function rotateCommWebhookSecret(tx: UserTx, agencyId: string, id: string): Promise<{ webhook: CommWebhook; signingSecret: string }> {
  await getCommWebhook(tx, agencyId, id);
  const s = newSecret();
  const rows = await tx.update(commHubWebhooks).set({ signingSecret: s.sealed, secretLast4: s.last4 }).where(eq(commHubWebhooks.id, id)).returning({ id: commHubWebhooks.id }).catch(friendly);
  if (!rows.length) throw new UserFacingError("You can't do that here.");
  return { webhook: await getCommWebhook(tx, agencyId, id), signingSecret: s.secret };
}

export async function deleteCommWebhook(tx: UserTx, agencyId: string, id: string): Promise<void> {
  await getCommWebhook(tx, agencyId, id);
  const rows = await tx.delete(commHubWebhooks).where(eq(commHubWebhooks.id, id)).returning({ id: commHubWebhooks.id }).catch(friendly);
  if (!rows.length) throw new UserFacingError("You can't do that here.");
}

// ── Sending (withService) ────────────────────────────────────────────────────────────────────────────────────────

/** `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`: the time is signed, so old requests can't be replayed. */
export function signCommWebhook(secret: string, unixSeconds: number, rawBody: string): string {
  return `t=${unixSeconds},v1=${createHmac("sha256", secret).update(`${unixSeconds}.${rawBody}`).digest("hex")}`;
}

/** How long a receiver has to answer. */
export const COMM_WEBHOOK_TIMEOUT_MS = 8_000;

export type CommWebhookDelivery = { ok: boolean; status: number | null; error: string | null; deliveryId: string };

/** Sends one signed request (public https only, checked again now; no redirects; 8 s). Never throws. */
export async function deliverCommWebhook(target: { url: string; secret: string }, event: string, data: Record<string, unknown>, deps: SendDeps = {}): Promise<CommWebhookDelivery> {
  const deliveryId = randomUUID();
  const failed = (error: string, status: number | null = null) => ({ ok: false, status, error, deliveryId });
  try {
    const problem = await checkWebhookUrl(target.url, deps.lookup);
    if (problem) return failed(problem);
    const now = deps.now?.() ?? new Date();
    const body = JSON.stringify({ event, delivery_id: deliveryId, sent_at: now.toISOString(), ...data });
    const res = await (deps.fetch ?? fetch)(target.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "ASR-All-in-One-Webhook/1.0",
        "X-ASR-Event": event,
        "X-ASR-Delivery": deliveryId,
        [COMM_WEBHOOK_SIGNATURE_HEADER]: signCommWebhook(target.secret, Math.floor(now.getTime() / 1000), body),
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(COMM_WEBHOOK_TIMEOUT_MS),
    });
    await res.body?.cancel().catch(() => undefined);
    return res.status >= 200 && res.status < 300 ? { ok: true, status: res.status, error: null, deliveryId } : failed(`HTTP ${res.status}`, res.status);
  } catch (error) {
    const name = (error as Error).name;
    return failed(name === "TimeoutError" || name === "AbortError" ? `No answer within ${COMM_WEBHOOK_TIMEOUT_MS / 1000} seconds` : "Couldn't connect");
  }
}

type Claimed = {
  webhook_id: string; url: string; signing_secret: string;
  data: { agency_id: string; conversation: Record<string, unknown>; topic: Record<string, unknown> | null; message: Record<string, unknown> & { created_at: string; attachments: { id: string }[] }; path: string };
};

function messagePayload({ path, message, ...rest }: Claimed["data"], origin: string) {
  return {
    ...rest,
    message: {
      ...message,
      created_at: new Date(message.created_at).toISOString(),
      // Opening one needs a sign-in that can read the chat (or the MCP connector); no file is public through this.
      attachments: message.attachments.map((a) => ({ ...a, url: `${origin}/api/comm-hub/files/${a.id}` })),
    },
    app_url: `${origin}${path}`,
  };
}

const unseal = (sealed: string) => {
  try {
    return decryptSecret(sealed);
  } catch {
    return null;
  }
};
const saveResult = (run: ServiceRun, webhookId: string, r: { status: number | null; error: string | null }) =>
  run((tx) => tx.execute(sql`select app.comm_webhook_result(${webhookId}::uuid, ${r.status}::int, ${r.error})`));

const PARALLEL = 25;

/**
 * Sends the messages waiting for webhooks. `run` is withService. Call it once a message is saved and the reply is on
 * its way (after()); the every-minute tick runs it too, for anything that wasn't. A message is claimed once, so nobody
 * gets it twice, and it isn't retried. Never throws.
 */
export async function runCommWebhooks(run: ServiceRun, opts: SendDeps & { origin?: string; limit?: number } = {}): Promise<{ deliveries: number; ok: number }> {
  let ok = 0;
  let deliveries = 0;
  try {
    const due = [...(await run((tx) => tx.execute<Claimed>(sql`select * from app.comm_webhooks_claim(${opts.limit ?? 20}::int)`)))];
    deliveries = due.length;
    if (!due.length) return { deliveries, ok };
    const origin = opts.origin ?? appOrigin() ?? "";
    let next = 0;
    const worker = async () => {
      for (let d = due[next++]; d; d = due[next++]) {
        const secret = unseal(d.signing_secret);
        const r = secret ? await deliverCommWebhook({ url: d.url, secret }, COMM_WEBHOOK_MESSAGE_EVENT, messagePayload(d.data, origin), opts) : { ok: false, status: null, error: "The signing secret can't be read. Make a new one." };
        if (r.ok) ok++;
        await saveResult(run, d.webhook_id, r).catch((error) => console.error("chat webhook result not saved", error instanceof Error ? error.message : "error"));
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, due.length) }, worker));
  } catch (error) {
    console.error("chat webhooks failed", error instanceof Error ? error.message : "error");
  }
  return { deliveries, ok };
}

/** A signed test ping. Only for a webhook the person's own read (getCommWebhook, RLS) just returned; works while it's off. */
export async function sendCommWebhookTest(run: ServiceRun, agencyId: string, webhook: Pick<CommWebhook, "id" | "name">, opts: SendDeps & { origin?: string } = {}): Promise<CommWebhookDelivery> {
  const [target] = await run((tx) => tx.execute<{ url: string; signing_secret: string }>(sql`select * from app.comm_webhook_target(${webhook.id}::uuid)`));
  if (!target) throw missing();
  const secret = unseal(target.signing_secret);
  if (!secret) throw new UserFacingError("The signing secret can't be read. Make a new one first.");
  const r = await deliverCommWebhook({ url: target.url, secret }, COMM_WEBHOOK_TEST_EVENT, {
    agency_id: agencyId,
    webhook: { id: webhook.id, name: webhook.name },
    app_url: `${opts.origin ?? appOrigin() ?? ""}/agency/${agencyId}/chat/webhooks`,
  }, opts);
  await saveResult(run, webhook.id, r);
  return r;
}
