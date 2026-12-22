import "server-only";
import { NAME_BADGE_PEOPLE, studentMemberBadges, type NameBadge } from "@asr/core";
import { portalTx } from "@/lib/learn";
import { portalIdOf } from "@/lib/portal-base";

const KEEP_MS = 60_000;
const MOST = 5_000;
/** Kept a minute per portal and member: each member's read costs a few milliseconds, and the same people are all over a feed. */
const kept = new Map<string, { at: number; badges: NameBadge[] }>();

/**
 * The earned badges of the people on a page, for the pictures beside their names (docs/COMMUNITY.md "Badges"). Only for
 * pages that already checked the viewer (requirePortal) and only with people that page shows them. Not awaited by the
 * page: hand the promise to <NameBadges>. Never fails; people it can't read have none.
 */
export async function nameBadgesFor(sub: string, contactIds: (string | null | undefined)[]): Promise<Record<string, NameBadge[]>> {
  try {
    const ids = [...new Set(contactIds.filter((c): c is string => !!c))].slice(0, NAME_BADGE_PEOPLE);
    if (!ids.length) return {};
    const portalId = await portalIdOf(sub);
    const key = (id: string) => `${sub}:${portalId}:${id}`;
    const now = Date.now();
    const out: Record<string, NameBadge[]> = {};
    const missing: string[] = [];
    for (const id of ids) {
      const hit = kept.get(key(id));
      if (hit && now - hit.at < KEEP_MS) out[id] = hit.badges;
      else missing.push(id);
    }
    if (missing.length) {
      const found = await portalTx((tx) => studentMemberBadges(tx, sub, missing));
      if (kept.size > MOST) kept.clear();
      for (const id of missing) {
        out[id] = found[id] ?? [];
        kept.set(key(id), { at: now, badges: out[id] });
      }
    }
    return out;
  } catch (error) {
    console.error("portal name badges failed", error);
    return {};
  }
}
