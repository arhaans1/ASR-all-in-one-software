import { apiTokens, profiles, type UserTx } from "@asr/db";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";

const PREFIX = "asr_mcp_";
export const hashApiToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Creates an MCP access key for the signed-in manager. Returns the secret once. */
export async function createApiToken(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  name: string,
): Promise<{ id: string; token: string }> {
  const label = z.string().trim().min(1, "Name the key, e.g. “My Claude”").max(60).parse(name);
  const token = PREFIX + randomBytes(32).toString("base64url");
  try {
    const [row] = await tx
      .insert(apiTokens)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, userId: scope.userId, name: label, tokenHash: hashApiToken(token) })
      .returning({ id: apiTokens.id });
    return { id: row!.id, token };
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can create AI app connections.");
    throw error;
  }
}

export async function listApiTokens(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      createdAt: apiTokens.createdAt,
      lastUsedAt: apiTokens.lastUsedAt,
      ownerName: sql<string | null>`coalesce(${profiles.fullName}, ${profiles.email})`,
    })
    .from(apiTokens)
    .leftJoin(profiles, eq(profiles.id, apiTokens.userId))
    .where(and(eq(apiTokens.subAccountId, subAccountId), isNull(apiTokens.revokedAt)))
    .orderBy(desc(apiTokens.createdAt));
}

export async function revokeApiToken(tx: UserTx, subAccountId: string, tokenId: string) {
  await tx
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.subAccountId, subAccountId), eq(apiTokens.id, tokenId)));
}

export type ApiTokenIdentity = { tokenId: string; userId: string; agencyId: string; subAccountId: string };

/** Run with withAnon(). Null for unknown, revoked or no-longer-permitted keys. */
export async function resolveApiToken(tx: UserTx, token: string): Promise<ApiTokenIdentity | null> {
  if (!token.startsWith(PREFIX) || token.length > 100) return null;
  const rows = await tx.execute<{ token_id: string; user_id: string; agency_id: string; sub_account_id: string }>(
    sql`select * from app.resolve_api_token(${hashApiToken(token)})`,
  );
  const r = rows[0];
  return r ? { tokenId: r.token_id, userId: r.user_id, agencyId: r.agency_id, subAccountId: r.sub_account_id } : null;
}
