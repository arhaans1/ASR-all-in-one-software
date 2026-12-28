import {
  canManage,
  documentContactChoices,
  gridBounds,
  LIST_PAGE_SIZE,
  listBookingMenus,
  listCalendarBlocks,
  listCalendars,
  listHostCandidates,
  listRangeBounds,
  parseCalendarViewParams,
  parseListParams,
  searchAppointments,
  teamBookingCalendars,
  withKnownPerson,
  withParams,
} from "@asr/core";
import { CalendarDays, ExternalLink } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, cn, EmptyState, Field, PageHeader } from "@/components/ui";
import { audienceOrigin } from "@/lib/audience-origin";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { createCalendarAction } from "./actions";
import { AppointmentTable } from "./appointment-table";
import { BookAppointmentButton } from "./book-appointment";
import { BookingMenus } from "./booking-menus";
import { CalendarGrid } from "./calendar-grid";

export const metadata = { title: "Calendars" };

const TABS = [
  { key: "calendar", label: "Calendar view" },
  { key: "list", label: "Appointment list" },
  { key: "calendars", label: "Calendars" },
] as const;
type Tab = (typeof TABS)[number]["key"];
const GRID_LIMIT = 2000;

export default async function CalendarsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireModule(subAccountId, "calendars");
  const tz = ctx.subAccount.timezone;
  const requested = TABS.find((t) => t.key === sp.tab)?.key;
  const askedGrid = parseCalendarViewParams(sp, tz);
  const askedList = parseListParams(sp);

  // "Book appointment" (calendars.book): its own transaction, as the contact picker is checked row by row by RLS. It starts
  // now, next to the page's own load (it was a second round trip after it), and is shown only if the account has calendars.
  const mayBook = ctx.level === "platform_admin" || ctx.permissions.includes("calendars.book");
  const bookingLoad = mayBook
    ? startLoading(
        asUser(async (tx) => {
          const [calendars, contacts, hosts] = await Promise.all([teamBookingCalendars(tx, subAccountId), documentContactChoices(tx, subAccountId), listHostCandidates(tx, subAccountId)]);
          return { calendars, contacts, hosts };
        }),
      )
    : null;

  // One transaction for the page: calendars, then only what the open tab shows (row-level security decides which appointments).
  const data = await asUser(async (tx) => {
    const cals = await listCalendars(tx, subAccountId);
    const tab: Tab = requested ?? (cals.length ? "calendar" : "calendars");
    if (tab === "calendars") return { cals, tab, users: [], gridParams: askedGrid, listParams: askedList, grid: null, list: null, menus: await listBookingMenus(tx, subAccountId) };
    const users = (await listHostCandidates(tx, subAccountId)).map((u) => ({ userId: u.userId, name: u.name }));
    const gridParams = withKnownPerson(askedGrid, users);
    const listParams = withKnownPerson(askedList, users);
    if (tab === "calendar") {
      const { from, to } = gridBounds(gridParams.view, gridParams.date, tz);
      const grid = await searchAppointments(tx, subAccountId, { from, to, calendarIds: gridParams.calendarIds, user: gridParams.user, statuses: gridParams.statuses, sort: "start", dir: "asc", limit: GRID_LIMIT });
      return { cals, tab, users, gridParams, listParams, grid, list: null, blocks: await listCalendarBlocks(tx, subAccountId, from, to) };
    }
    const list = await searchAppointments(tx, subAccountId, {
      ...listRangeBounds(listParams, tz),
      calendarIds: listParams.calendarIds,
      user: listParams.user,
      statuses: listParams.statuses,
      q: listParams.q,
      sort: listParams.sort,
      dir: listParams.dir,
      limit: LIST_PAGE_SIZE,
      offset: (listParams.page - 1) * LIST_PAGE_SIZE,
    });
    return { cals, tab, users, gridParams, listParams, grid: null, list };
  });
  const { cals, tab, gridParams, listParams } = data;
  const booking = bookingLoad && cals.length > 0 ? await bookingLoad() : null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const calendarOptions = cals.map((c) => ({ id: c.id, name: c.name, color: c.color }));
  const manager = canManage(ctx.level);
  const create = manager ? (
    <FormDialog trigger="New calendar" title="New calendar" description="Starts with Mon–Fri 10:00–18:00 and Sat 10:00–14:00, 30-minute slots. Change anything after." action={createCalendarAction.bind(null, subAccountId)} submitLabel="Create calendar">
      <Field label="Name" name="name" required autoFocus placeholder="e.g. Free consultation" />
    </FormDialog>
  ) : null;
  const base = `/s/${subAccountId}/calendars`;

  return (
    <>
      <PageHeader
        title="Calendars"
        description="Let people book time with you. Bookings create or update the contact automatically."
        actions={
          <div className="flex flex-wrap gap-2">
            {booking ? (
              <BookAppointmentButton
                subAccountId={subAccountId}
                calendars={booking.calendars}
                contacts={booking.contacts}
                hosts={booking.hosts.map((h) => ({ userId: h.userId, name: h.name }))}
                today={today}
                tz={tz}
                triggerVariant={create ? "secondary" : "primary"}
              />
            ) : null}
            {create}
          </div>
        }
      />
      <nav className="mb-5 flex gap-1 border-b border-line text-sm" aria-label="Calendars sections">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={withParams(base, { tab: t.key })}
            aria-current={t.key === tab ? "page" : undefined}
            className={cn("-mb-px border-b-2 px-3 py-2 font-medium", t.key === tab ? "border-brand text-ink" : "border-transparent text-muted hover:text-ink")}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      {tab === "calendar" && data.grid ? (
        <CalendarGrid
          subAccountId={subAccountId}
          tz={tz}
          viewerId={ctx.userId}
          rows={data.grid.rows}
          truncated={data.grid.total > data.grid.rows.length}
          params={gridParams}
          calendars={calendarOptions}
          users={data.users}
          blocks={"blocks" in data ? data.blocks : []}
          manager={manager}
        />
      ) : null}

      {tab === "list" && data.list ? (
        <AppointmentTable subAccountId={subAccountId} tz={tz} viewerId={ctx.userId} rows={data.list.rows} total={data.list.total} params={listParams} calendars={calendarOptions} users={data.users} />
      ) : null}

      {tab === "calendars" ? (
        cals.length === 0 ? (
          <EmptyState icon={CalendarDays} title="No calendars yet" action={create}>
            Create a booking calendar, then share its link or add it to a page.
          </EmptyState>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {cals.map((c) => (
              <Card data-click-row={manager ? "" : undefined} key={c.id} className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    {manager ? (
                      <RowLink href={`${base}/${c.id}`} className="font-medium text-ink hover:underline">
                        {c.name}
                      </RowLink>
                    ) : (
                      <p className="font-medium text-ink">{c.name}</p>
                    )}
                    <p className="text-xs text-muted">
                      {c.durationMinutes} min · {c.upcoming} upcoming
                    </p>
                  </div>
                  {c.status === "active" ? <Badge tone="success">Open</Badge> : <Badge>Paused</Badge>}
                </div>
                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  <a href={`/book/${c.id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand hover:underline">
                    Booking page <ExternalLink className="size-3.5" />
                  </a>
                  <Link href={withParams(base, { tab: "list", cal: c.id })} className="text-brand hover:underline">
                    Appointments
                  </Link>
                  {manager ? (
                    <Link href={`${base}/${c.id}`} className="text-brand hover:underline">
                      Settings
                    </Link>
                  ) : null}
                </div>
              </Card>
            ))}
          </div>
        )
      ) : null}
      {tab === "calendars" && cals.length > 0 && "menus" in data && data.menus ? (
        <BookingMenus subAccountId={subAccountId} menus={data.menus} calendars={cals.map((c) => ({ id: c.id, name: c.name, status: c.status }))} origin={await audienceOrigin(subAccountId)} manager={manager} />
      ) : null}
    </>
  );
}
