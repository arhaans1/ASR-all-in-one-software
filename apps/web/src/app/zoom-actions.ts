"use server";

import { canSeeAppointment, zoomStartUrl } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { redirect } from "next/navigation";
import { asUser, requireModule, requireUser } from "@/lib/session";

/**
 * The host clicks "Start Zoom": checks they can see the booking (RLS) and are its host, then sends
 * them to a freshly fetched start link (never stored, never shown to anyone else).
 */
export async function startZoomAction(subAccountId: string, appointmentId: string) {
  await requireModule(subAccountId, "calendars");
  const user = await requireUser();
  if (!(await asUser((tx) => canSeeAppointment(tx, subAccountId, appointmentId)))) redirect(`/s/${subAccountId}/calendars`);
  let url: string;
  try {
    url = await withService(getDatabase(), (tx) => zoomStartUrl(tx, appointmentId, user.sub));
  } catch {
    redirect(`/s/${subAccountId}/calendars?zoom=start-failed`);
  }
  redirect(url);
}
