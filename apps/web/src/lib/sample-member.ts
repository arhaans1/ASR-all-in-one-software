import "server-only";
import { DEFAULT_SAMPLE_SETUP, PREVIEW_SAMPLE_MEMBER, readSampleSetup, sampleMember, type SampleMember } from "@asr/core";
import { cache } from "react";
import { asPortalUser } from "@/lib/learning-portal";
import { portalIdOf } from "@/lib/portal-base";
import { teamPortalLogin } from "@/lib/team-portal";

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
  return viewer.preview && viewer.contactId === PREVIEW_SAMPLE_MEMBER ? portalSample(sub) : null;
}
