import "server-only";
import { addSampleMember, DEFAULT_SAMPLE_SETUP, isSampleMember, readSampleAccess, readSampleSetup, sampleMember, sampleMemberId, type SampleMember } from "@asr/core";
import type { UserClaims, UserTx } from "@asr/db";
import { cache } from "react";
import { asPortalUser } from "@/lib/learning-portal";
import { portalIdOf } from "@/lib/portal-base";
import { requireUser } from "@/lib/session";
import { appUserId, teamPortalLogin } from "@/lib/team-portal";

/**
 * The portal's sample member (docs/COURSES.md "Preview as member"), made in memory from its real levels, badges and rules.
 * Those are read as the team member signed in to the app (RLS); without that login (or if the read fails) the
 * defaults every portal starts with. Once per request; nothing is written.
 */
export const portalSample = cache(async (sub: string): Promise<SampleMember> => {
  const setup = async () => {
    if (!(await teamPortalLogin(sub))) return DEFAULT_SAMPLE_SETUP;
    const portalId = await portalIdOf(sub);
    return asPortalUser(portalId, (tx) => readSampleSetup(tx, sub, portalId));
  };
  return sampleMember(
    await setup().catch((error) => {
      console.error("sample member setup failed", error);
      return DEFAULT_SAMPLE_SETUP;
    }),
  );
});

/** The sample member when that's who the preview shows, else null. */
export async function sampleFor(sub: string, viewer: { contactId: string; preview: boolean }): Promise<SampleMember | null> {
  return viewer.preview && isSampleMember(viewer.contactId) ? portalSample(sub) : null;
}

/**
 * The sample member as a buyer of the portal's lowest paid tier, for portalTx to add inside each preview read's own
 * rolled-back transaction (withStandInRolledBack): as the team member signed in to the app, with their rights (RLS).
 * Null without that login, or for someone who can't add contacts: the preview then shows only what's made in memory.
 * What to add is read once per request.
 */
export const sampleStandIn = cache(async (portalId: string): Promise<{ claims: UserClaims; add: (tx: UserTx) => Promise<void> } | null> => {
  try {
    if (!(await appUserId())) return null;
    const access = await asPortalUser(portalId, (tx) => readSampleAccess(tx, portalId));
    if (!access) return null;
    const { engagement } = await portalSample(access.subAccountId);
    const got = { points: engagement.points, badgeIds: engagement.badges.map((b) => b.id).filter((id) => /^[0-9a-f-]{36}$/i.test(id)) };
    return { claims: await requireUser(), add: (tx) => addSampleMember(tx, access, sampleMemberId(portalId), got) };
  } catch (error) {
    console.error("sample member access failed", error);
    return null;
  }
});
