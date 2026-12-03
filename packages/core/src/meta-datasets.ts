import { metaDatasets, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "./ai";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { type CapiDeps, type CapiResult, sendCapiEvent, testCapiEvent } from "./meta-capi";

/**
 * Meta datasets (pixels) a client account sends events to. The Conversions API token is stored
 * encrypted (like AI keys): people can never read the column, only its last four characters. The
 * server reads it through `app.get_meta_dataset()` (withService) when it sends an event.
 */

export const ADMIN_ONLY_DATASETS = "Only admins can manage Meta datasets.";

export const metaDatasetInput = z.object({
  name: z.string().trim().min(1, "Give the dataset a name").max(60, "Keep the name under 60 characters"),
  pixelId: z.string().trim().regex(/^[0-9]{5,20}$/, "The dataset ID is the number shown in Events Manager (5 to 20 digits)"),
  /** Empty keeps the saved token when editing. */
  token: z
    .string()
    .trim()
    .max(1000, "That doesn't look like a Conversions API token")
    .refine((t) => t === "" || /^[A-Za-z0-9_|-]{20,}$/.test(t), "That doesn't look like a Conversions API token")
    .default(""),
  testEventCode: z
    .string()
    .trim()
    .refine((t) => t === "" || /^[A-Za-z0-9_-]{1,40}$/.test(t), "The test event code uses letters and numbers, like TEST12345")
    .default(""),
});

export type MetaDatasetRow = {
  id: string;
  name: string;
  pixelId: string;
  tokenHint: string | null;
  hasToken: boolean;
  testEventCode: string | null;
  enabled: boolean;
  lastTestAt: Date | null;
  lastTestStatus: string | null;
};

/** The datasets of a client account. Never includes the token. */
export async function listMetaDatasets(tx: UserTx, subAccountId: string): Promise<MetaDatasetRow[]> {
  const rows = await tx
    .select({
      id: metaDatasets.id,
      name: metaDatasets.name,
      pixelId: metaDatasets.pixelId,
      tokenHint: metaDatasets.tokenHint,
      testEventCode: metaDatasets.testEventCode,
      enabled: metaDatasets.enabled,
      lastTestAt: metaDatasets.lastTestAt,
      lastTestStatus: metaDatasets.lastTestStatus,
    })
    .from(metaDatasets)
    .where(eq(metaDatasets.subAccountId, subAccountId))
    .orderBy(asc(metaDatasets.name));
  return rows.map((r) => ({ ...r, hasToken: r.tokenHint != null }));
}

/** Adds a dataset, or edits one (`id`). A blank token keeps the saved one. Returns the id. */
export async function saveMetaDataset(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: z.input<typeof metaDatasetInput>,
  id?: string,
): Promise<string> {
  const data = metaDatasetInput.parse(input);
  const token = data.token ? { encryptedToken: encryptSecret(data.token), tokenHint: data.token.slice(-4) } : {};
  const values = { name: data.name, pixelId: data.pixelId, testEventCode: data.testEventCode || null, ...token };
  try {
    if (id) {
      const rows = await tx
        .update(metaDatasets)
        .set(values)
        .where(and(eq(metaDatasets.subAccountId, scope.subAccountId), eq(metaDatasets.id, z.string().uuid().parse(id))))
        .returning({ id: metaDatasets.id });
      if (!rows[0]) throw new UserFacingError(ADMIN_ONLY_DATASETS);
      return rows[0].id;
    }
    const [row] = await tx
      .insert(metaDatasets)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, createdBy: scope.userId, ...values })
      .returning({ id: metaDatasets.id });
    return row!.id;
  } catch (error) {
    if (isUniqueViolation(error)) throw new UserFacingError("This dataset is already added.");
    if (isPermissionDenied(error)) throw new UserFacingError(ADMIN_ONLY_DATASETS);
    throw error;
  }
}

export async function setMetaDatasetEnabled(tx: UserTx, subAccountId: string, id: string, enabled: boolean) {
  const rows = await tx
    .update(metaDatasets)
    .set({ enabled })
    .where(and(eq(metaDatasets.subAccountId, subAccountId), eq(metaDatasets.id, z.string().uuid().parse(id))))
    .returning({ id: metaDatasets.id });
  if (!rows[0]) throw new UserFacingError(ADMIN_ONLY_DATASETS);
}

/** Removes a dataset. The site-wide setting falls back to none; funnels using it stop loading the Pixel. */
export async function deleteMetaDataset(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx
    .delete(metaDatasets)
    .where(and(eq(metaDatasets.subAccountId, subAccountId), eq(metaDatasets.id, z.string().uuid().parse(id))))
    .returning({ id: metaDatasets.id });
  if (!rows[0]) throw new UserFacingError(ADMIN_ONLY_DATASETS);
}

// ── Server side (withService) ───────────────────────────────────────────────────────────

export type MetaDatasetSecret = {
  id: string;
  agencyId: string;
  subAccountId: string;
  pixelId: string;
  token: string | null;
  testEventCode: string | null;
  enabled: boolean;
};

/** The dataset with its decrypted token (run withService). Keep the result on the server. */
export async function getMetaDatasetSecret(tx: UserTx, id: string): Promise<MetaDatasetSecret | null> {
  const [r] = await tx.execute<{
    id: string;
    agency_id: string;
    sub_account_id: string;
    pixel_id: string;
    encrypted_token: string | null;
    test_event_code: string | null;
    enabled: boolean;
  }>(sql`select * from app.get_meta_dataset(${z.string().uuid().parse(id)}::uuid)`);
  if (!r) return null;
  return {
    id: r.id,
    agencyId: r.agency_id,
    subAccountId: r.sub_account_id,
    pixelId: r.pixel_id,
    token: r.encrypted_token ? decryptSecret(r.encrypted_token) : null,
    testEventCode: r.test_event_code,
    enabled: r.enabled,
  };
}

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

export type MetaTestResult = { ok: true; eventsReceived: number; testEventCode: string | null; fbtraceId: string | null } | { ok: false; error: string; fbtraceId?: string | null };

/**
 * "Send test event": a PageView sent with the dataset's test event code, so it shows under
 * Events Manager → Test events. `user` runs as the signed-in admin (who must be able to manage the
 * dataset: the result is saved on it), `service` reads the token. The token never leaves this function.
 */
export async function sendMetaTestEvent(
  run: { user: Runner; service: Runner },
  subAccountId: string,
  id: string,
  deps: CapiDeps & { now?: Date } = {},
): Promise<MetaTestResult> {
  const datasetId = z.string().uuid().parse(id);
  // The admin's own access decides whether this runs at all (RLS: managers can update the row).
  const allowed = await run.user((tx) =>
    tx
      .update(metaDatasets)
      .set({ lastTestStatus: "sending" })
      .where(and(eq(metaDatasets.subAccountId, subAccountId), eq(metaDatasets.id, datasetId)))
      .returning({ id: metaDatasets.id })
      .catch((error) => {
        if (isPermissionDenied(error)) return [];
        throw error;
      }),
  );
  if (!allowed[0]) throw new UserFacingError(ADMIN_ONLY_DATASETS);
  const secret = await run.service((tx) => getMetaDatasetSecret(tx, datasetId));
  let result: MetaTestResult;
  if (!secret || secret.subAccountId !== subAccountId) throw new UserFacingError(ADMIN_ONLY_DATASETS);
  if (!secret.token) {
    result = { ok: false, error: "Add the Conversions API token first." };
  } else {
    const sent: CapiResult = await sendCapiEvent(
      { pixelId: secret.pixelId, token: secret.token, event: testCapiEvent(deps.now ?? new Date()), testEventCode: secret.testEventCode },
      deps,
    );
    result = sent.ok
      ? { ok: true, eventsReceived: sent.eventsReceived, testEventCode: secret.testEventCode, fbtraceId: sent.fbtraceId }
      : { ok: false, error: sent.error, fbtraceId: sent.fbtraceId };
  }
  const status = result.ok ? `ok: ${result.eventsReceived} received` : `error: ${result.error}`.slice(0, 300);
  await run.user((tx) =>
    tx
      .update(metaDatasets)
      .set({ lastTestAt: sql`now()`, lastTestStatus: status })
      .where(and(eq(metaDatasets.subAccountId, subAccountId), eq(metaDatasets.id, datasetId))),
  );
  return result;
}
