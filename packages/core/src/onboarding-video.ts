import { agencyDelivery, subAccounts, type UserTx } from "@asr/db";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { videoEmbed } from "./course-video";
import { UserFacingError } from "./errors";

/**
 * Onboarding video (docs/ONBOARDING-REVAMP.md "Onboarding video"): the agency's explainer, set under Client delivery.
 * The first time a client of a locked account opens the app, it plays over the app (blurred behind) with a "Continue
 * to onboarding" button; dismissing it is remembered for that person and account, and the Onboarding tab replays it.
 */

const VIDEO_HINT = "Use a YouTube, Vimeo, Loom or Bunny link, a Google Drive video, or a video file from your Library.";

/** The address the agency saves: empty clears it. */
export const onboardingVideoUrl = z
  .string()
  .trim()
  .max(2000, "That link is too long.")
  .transform((v) => v || null)
  .refine((v) => v === null || v.startsWith("https://"), "Use a link that starts with https://.")
  .refine((v) => {
    if (v === null) return true;
    const embed = videoEmbed(v);
    return embed !== null && embed.kind !== "link";
  }, `That isn't a video we can play. ${VIDEO_HINT}`);

/**
 * The still a video file shows before it plays (an image's public address, e.g. from the Library): empty clears it.
 * YouTube, Vimeo, Loom and Bunny players show their own thumbnail, so it's used for video files only.
 */
export const onboardingVideoPosterUrl = z
  .string()
  .trim()
  .max(2000, "That image link is too long.")
  .transform((v) => v || null)
  .refine((v) => v === null || v.startsWith("https://"), "Use an image link that starts with https://.")
  .refine((v) => v === null || !/[\s"'<>]/.test(v), "That isn't an image link we can show.");

/** Whether the video is a file in the browser's own player (the only kind that shows a poster). */
export const onboardingVideoTakesPoster = (url: string | null | undefined) => !!url && videoEmbed(url)?.kind === "video";

/** The agency's onboarding video (its members read agency_delivery; RLS). Null: none, or client delivery not started. */
export async function getAgencyOnboardingVideo(tx: UserTx, agencyId: string): Promise<{ started: boolean; url: string | null; posterUrl: string | null }> {
  const [row] = await tx
    .select({ url: agencyDelivery.onboardingVideoUrl, posterUrl: agencyDelivery.onboardingVideoPosterUrl })
    .from(agencyDelivery)
    .where(eq(agencyDelivery.agencyId, agencyId))
    .limit(1);
  return { started: !!row, url: row?.url ?? null, posterUrl: row?.posterUrl ?? null };
}

/**
 * Sets or clears the agency's onboarding video ("Client delivery setup" permission; the table's RLS). `posterUrl`:
 * undefined keeps the poster, null or empty removes it.
 */
export async function setAgencyOnboardingVideo(tx: UserTx, agencyId: string, url: string | null | undefined, posterUrl?: string | null): Promise<string | null> {
  const value = onboardingVideoUrl.parse(url ?? "");
  const poster = posterUrl === undefined ? undefined : onboardingVideoPosterUrl.parse(posterUrl ?? "");
  const updated = await tx
    .update(agencyDelivery)
    .set(poster === undefined ? { onboardingVideoUrl: value } : { onboardingVideoUrl: value, onboardingVideoPosterUrl: poster })
    .where(eq(agencyDelivery.agencyId, agencyId))
    .returning({ id: agencyDelivery.agencyId });
  if (updated.length) return value;
  const { started } = await getAgencyOnboardingVideo(tx, agencyId);
  throw new UserFacingError(started ? "You don't have permission to change client delivery." : "Set up client delivery first (Agency → Client delivery), then add the video.");
}

/**
 * For the account's layout: the agency's video for this account (app.onboarding_video: managed client accounts, people
 * with Client onboarding) and whether this person already dismissed it here.
 */
export async function getOnboardingVideoFor(tx: UserTx, userId: string, subAccountId: string): Promise<{ url: string | null; posterUrl: string | null; seen: boolean }> {
  const [row] = await tx.execute<{ url: string | null; poster: string | null; seen: boolean | null }>(sql`
    select app.onboarding_video(${subAccountId}::uuid) as url, app.onboarding_video_poster(${subAccountId}::uuid) as poster,
      (select (u.prefs -> 'onboardingVideoSeen' ->> ${subAccountId}::text) is not null from public.user_preferences u where u.user_id = ${userId}) as seen`);
  const url = row?.url ?? null;
  return { url, posterUrl: onboardingVideoTakesPoster(url) ? (row?.poster ?? null) : null, seen: row?.seen === true };
}

/** Remembers that this person dismissed the video in this account (their own preferences row; RLS). */
export async function markOnboardingVideoSeen(tx: UserTx, userId: string, subAccountId: string): Promise<void> {
  await tx.execute(sql`
    insert into public.user_preferences (user_id, prefs)
    values (${userId}, jsonb_build_object('onboardingVideoSeen', jsonb_build_object(${subAccountId}::text, now())))
    on conflict (user_id) do update set
      prefs = public.user_preferences.prefs || jsonb_build_object('onboardingVideoSeen',
        (case when jsonb_typeof(public.user_preferences.prefs -> 'onboardingVideoSeen') = 'object' then public.user_preferences.prefs -> 'onboardingVideoSeen' else '{}'::jsonb end)
        || jsonb_build_object(${subAccountId}::text, now())),
      updated_at = now()`);
}

/**
 * The agency's own (internal) account whose Library the video can be picked from: the Library lives in accounts, and
 * its images and videos have public addresses, so a client of any account can play one. Null when the agency has none.
 */
export async function agencyLibraryAccountId(tx: UserTx, agencyId: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: subAccounts.id })
    .from(subAccounts)
    .where(and(eq(subAccounts.agencyId, agencyId), eq(subAccounts.kind, "internal"), isNull(subAccounts.deletedAt)))
    .orderBy(asc(subAccounts.createdAt))
    .limit(1);
  return row?.id ?? null;
}
