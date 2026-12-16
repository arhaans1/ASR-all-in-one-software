/**
 * The paid VSL watch page's line under the video until its button appears (docs/FUNNELS.md "Paid VSL call booking"):
 * a vsl_watch section's unlockNote. Its own file (no zod) because the published page's script draws it.
 */
export const VSL_UNLOCK_NOTE = "Keep watching: the button to book your call appears in {time}.";

/** The line to show with this much time left (m:ss): unset is the default, "" hides it (null), {time} is filled in. */
export const vslUnlockNote = (note: string | null | undefined, time: string): string | null =>
  note === "" ? null : (note?.trim() ? note : VSL_UNLOCK_NOTE).replaceAll("{time}", time);
