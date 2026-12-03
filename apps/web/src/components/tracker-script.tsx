import { decodeFields, trackerCode, TRACKING_HEADER, type TrackerOptions } from "@asr/core/tracking";
import { headers } from "next/headers";

/**
 * The native tracker on visitor pages built in the app (section pages, hosted forms):
 * window.asrTracking with this visit's tracking, computed by the proxy from the visitor's
 * first-party cookies (docs/FORMS.md "Tracking"). Forms read it when they submit. Published pages
 * pass their signed page token so asrTracking.event can relay custom events (docs/FUNNELS.md "Meta events").
 */
export async function TrackerScript({ pageToken, lead, names }: Pick<TrackerOptions, "pageToken" | "lead" | "names"> = {}) {
  const fields = decodeFields((await headers()).get(TRACKING_HEADER));
  return <script data-asr-tracker suppressHydrationWarning dangerouslySetInnerHTML={{ __html: trackerCode(fields, { pageToken, lead, names }) }} />;
}
