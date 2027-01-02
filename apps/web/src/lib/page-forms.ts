import "server-only";
import { accountPhoneCountry, bookingGate, popupCalendarIds, popupFormIds, bookingPrice, countSeats, externalBusy, formatMoney, getBusyTimes, getPublicCalendar, getPublicForms, getTeamBusy, memberExternalBusy, pickableHosts, publicReviews, teamMembers, type Busy, type PageContent, type PublicCalendar, type PublicForm } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";
import type { BookingCalendarData } from "@/components/booking/booking-widget";
import type { PublicFormData } from "@/components/forms/public-form";
import type { PageReviews } from "@/components/page/page-renderer";

/** Loads the forms a page shows, keeping only forms that belong to the page's client account. */
export async function loadPageForms(subAccountId: string, content: PageContent, extraIds: string[] = []): Promise<Record<string, PublicFormData>> {
  const ids = new Set([...extraIds, ...content.sections.flatMap((s) => (s.type === "form" && s.formId ? [s.formId] : []))]);
  // Every pop-up's form (docs/FUNNELS.md "Pop-ups"): the main one and the others.
  for (const id of popupFormIds(content)) ids.add(id);
  if (ids.size === 0) return {};
  // One query for all of them (the page editor offers every form of the account).
  const forms = await withAnon(getDatabase(), (tx) => getPublicForms(tx, [...ids]));
  // Phone fields start on the account's country unless a form sets its own (docs/FORMS.md "Phone country").
  const country = forms.length ? await accountPhoneCountry((fn) => withService(getDatabase(), fn), subAccountId) : null;
  return Object.fromEntries(forms.filter((f) => f.subAccountId === subAccountId).map((f) => [f.id, toClientForm(f, country)]));
}

/** What the visitor's browser gets: no disqualify rules or AI check instructions (those are applied on the server). */
export function toClientForm(f: PublicForm, accountCountry: string | null = null): PublicFormData {
  const { submitLabel, successMessage, primaryColor, validateLeads, saveFirstStep, metaEvent, layout, customCss, theme, popup, aiCheck } = f.settings;
  // The country phone fields start on: the form's own, else the account's (null: the visitor's, from /api/geo).
  const phoneCountry = f.settings.phoneCountry ?? accountCountry;
  return { id: f.id, fields: f.fields, settings: { submitLabel, successMessage, primaryColor, validateLeads, saveFirstStep, metaEvent, layout, customCss, theme, popup, phoneCountry, aiCheck: aiCheck.enabled }, customDefs: f.customDefs, status: f.status };
}

/** A calendar with its busy times, ready for the booking widget (no visitor details included). */
export async function loadBookingCalendar(calendarId: string): Promise<(PublicCalendar & { busy: [string, string][]; team: NonNullable<BookingCalendarData["team"]>; price: string | null; gated: boolean }) | null> {
  const until = (days: number) => new Date(Date.now() + (days + 2) * 86_400_000);
  const loaded = await withAnon(getDatabase(), async (tx) => {
    const cal = await getPublicCalendar(tx, calendarId);
    if (!cal) return null;
    const end = until(cal.maxDaysAhead);
    // A team calendar's bookings only block the member they went to; a one-person calendar's block it all.
    if (cal.kind === "round_robin") return { cal, busy: [], team: teamMembers(cal, await getTeamBusy(tx, cal.id, new Date(), end)) };
    // A collective calendar's bookings block it all, and each member's other bookings block them (all attend).
    if (cal.kind === "collective") return { cal, busy: await getBusyTimes(tx, cal.id, new Date(), end), team: teamMembers(cal, await getTeamBusy(tx, cal.id, new Date(), end)) };
    return { cal, busy: await getBusyTimes(tx, cal.id, new Date(), end), team: [] };
  });
  if (!loaded) return null;
  // Busy times in connected Google / Outlook calendars (the calendar's own and the hosts'; empty
  // when not connected or on error).
  const end = until(loaded.cal.maxDaysAhead);
  const [external, members, price, gate] = await Promise.all([
    withService(getDatabase(), (tx) => externalBusy(tx, calendarId, new Date(), end)),
    loaded.team.length ? withService(getDatabase(), (tx) => memberExternalBusy(tx, calendarId, new Date(), end)) : new Map<string, Busy[]>(),
    // Paid bookings: the price (null for free calendars, or when it can't be paid right now).
    withService(getDatabase(), (tx) => bookingPrice(tx, calendarId)).catch(() => null),
    // Only for people who passed an AI-checked form: the widget asks for the visitor's pass (docs/CALENDARS.md).
    withService(getDatabase(), (tx) => bookingGate(tx, calendarId, null)),
  ]);
  const iso = (list: Busy[]) => list.map((b) => [b.start.toISOString(), b.end.toISOString()] as [string, string]);
  return {
    ...loaded.cal,
    // Group bookings: seats taken at each time (from the calendar's own bookings only).
    taken: countSeats(loaded.cal, loaded.busy),
    busy: iso([...loaded.busy, ...external]),
    price: price ? formatMoney(price.amount, price.currency) : null,
    gated: gate.gated,
    // Round robin with "Visitors pick who they meet": each member's name, so the visitor can choose (pickableHosts).
    team: loaded.team.map((m) => {
      const name = pickableHosts(loaded.cal).find((h) => h.id === m.id)?.name;
      return { id: m.id, weeklyHours: m.weeklyHours, busy: iso([...m.busy, ...(members.get(m.id) ?? [])]), ...(name ? { name } : {}) };
    }),
  };
}

/** Calendars a page shows (only the page's own client's). */
export async function loadPageCalendars(subAccountId: string, content: PageContent, extraIds: string[] = [], nextStepUrl: string | null = null): Promise<Record<string, BookingCalendarData>> {
  // Booking sections' calendars and "Book a call" pop-ups' (docs/FUNNELS.md "Pop-ups").
  const ids = new Set([...extraIds, ...content.sections.flatMap((s) => (s.type === "booking" && s.calendarId ? [s.calendarId] : [])), ...popupCalendarIds(content)]);
  const loaded = await Promise.all([...ids].map((id) => loadBookingCalendar(id)));
  // On a funnel page, a booking goes on to the funnel's next step (PublishedPage.afterBooking).
  return Object.fromEntries(loaded.filter((c) => c !== null && c.subAccountId === subAccountId).map((c) => [c!.id, nextStepUrl ? { ...c!, nextStepUrl } : c!]));
}

/**
 * The reviews a page's Reviews sections show (docs/REPUTATION.md "Reviews widget"), signed out through
 * app.public_reviews. `always` loads them even without such a section yet (the page editor can add one).
 */
export async function loadPageReviews(subAccountId: string, content: PageContent, always = false): Promise<PageReviews> {
  const limits = content.sections.flatMap((s) => (s.type === "reviews" ? [s.limit] : []));
  if (!limits.length && !always) return null;
  const r = await withAnon(getDatabase(), (tx) => publicReviews(tx, subAccountId, Math.max(24, ...limits))).catch(() => null);
  return r ? { reviews: r.reviews } : null;
}
