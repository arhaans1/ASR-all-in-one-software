import "server-only";
import { externalBusy, getBusyTimes, getPublicCalendar, getPublicForm, type PageContent, type PublicCalendar, type PublicForm } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";
import type { BookingCalendarData } from "@/components/booking/booking-widget";
import type { PublicFormData } from "@/components/forms/public-form";

/** Loads the forms a page shows, keeping only forms that belong to the page's client account. */
export async function loadPageForms(subAccountId: string, content: PageContent, extraIds: string[] = []): Promise<Record<string, PublicFormData>> {
  const ids = new Set([...extraIds, ...content.sections.flatMap((s) => (s.type === "form" && s.formId ? [s.formId] : []))]);
  if (ids.size === 0) return {};
  const forms = await withAnon(getDatabase(), (tx) => Promise.all([...ids].map((id) => getPublicForm(tx, id))));
  return Object.fromEntries(
    forms.filter((f): f is PublicForm => f !== null && f.subAccountId === subAccountId).map((f) => [f.id, toClientForm(f)]),
  );
}

/** What the visitor's browser gets: no disqualify rules (those are applied on the server). */
export function toClientForm(f: PublicForm): PublicFormData {
  const { submitLabel, successMessage, primaryColor } = f.settings;
  return { id: f.id, fields: f.fields, settings: { submitLabel, successMessage, primaryColor }, customDefs: f.customDefs, status: f.status };
}

/** A calendar with its busy times, ready for the booking widget (no visitor details included). */
export async function loadBookingCalendar(calendarId: string): Promise<(BookingCalendarData & { subAccountId: string; businessName: string; branding: PublicCalendar["branding"] }) | null> {
  const until = (days: number) => new Date(Date.now() + (days + 2) * 86_400_000);
  const loaded = await withAnon(getDatabase(), async (tx) => {
    const cal = await getPublicCalendar(tx, calendarId);
    if (!cal) return null;
    return { cal, busy: await getBusyTimes(tx, cal.id, new Date(), until(cal.maxDaysAhead)) };
  });
  if (!loaded) return null;
  // Busy times in a connected Google / Outlook calendar (empty when not connected or on error).
  const external = await withService(getDatabase(), (tx) => externalBusy(tx, calendarId, new Date(), until(loaded.cal.maxDaysAhead)));
  return { ...loaded.cal, busy: [...loaded.busy, ...external].map((b) => [b.start.toISOString(), b.end.toISOString()] as [string, string]) };
}

/** Calendars a page shows (only the page's own client's). */
export async function loadPageCalendars(subAccountId: string, content: PageContent, extraIds: string[] = []): Promise<Record<string, BookingCalendarData>> {
  const ids = new Set([...extraIds, ...content.sections.flatMap((s) => (s.type === "booking" && s.calendarId ? [s.calendarId] : []))]);
  const loaded = await Promise.all([...ids].map((id) => loadBookingCalendar(id)));
  return Object.fromEntries(loaded.filter((c) => c !== null && c.subAccountId === subAccountId).map((c) => [c!.id, c!]));
}
