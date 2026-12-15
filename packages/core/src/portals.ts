import { portals, type UserTx } from "@asr/db";
import { and, asc, eq } from "drizzle-orm";

/**
 * A client account's member portals (docs/MULTI-PORTAL.md): in the app each is a "community" with its own name, branding,
 * address, domain, courses, groups and members. The first one's id is the account's own, so the account's existing
 * addresses, sign-in links and sessions are its first portal's.
 */
export type MemberPortal = { id: string; name: string; status: "active" | "archived"; position: number; first: boolean; createdAt: Date };

const columns = { id: portals.id, name: portals.name, status: portals.status, position: portals.position, createdAt: portals.createdAt, subAccountId: portals.subAccountId };
const toPortal = (r: { id: string; name: string; status: string; position: number; createdAt: Date; subAccountId: string }): MemberPortal => ({
  id: r.id,
  name: r.name,
  status: r.status === "archived" ? "archived" : "active",
  position: r.position,
  first: r.id === r.subAccountId,
  createdAt: r.createdAt,
});

/** The account's portals, the first one first (RLS: Courses or Community). */
export async function listMemberPortals(tx: UserTx, subAccountId: string): Promise<MemberPortal[]> {
  const rows = await tx.select(columns).from(portals).where(eq(portals.subAccountId, subAccountId)).orderBy(asc(portals.position), asc(portals.createdAt));
  return rows.map(toPortal).sort((a, b) => Number(b.first) - Number(a.first));
}

/** One of the account's portals, or null (not this account's, or not visible: RLS). */
export async function getMemberPortal(tx: UserTx, subAccountId: string, portalId: string): Promise<MemberPortal | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(portalId)) return null;
  const [row] = await tx.select(columns).from(portals).where(and(eq(portals.subAccountId, subAccountId), eq(portals.id, portalId))).limit(1);
  return row ? toPortal(row) : null;
}
