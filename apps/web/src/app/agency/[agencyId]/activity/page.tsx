import { dateRangeValue, dayBounds, FILTER_DATE_OPTIONS, listAuditLog, listAuditPeople, listSubAccounts, pickedDates, resolveDateFilter, type DateRangeQuery } from "@asr/core";
import { ActivityFeed, parseBefore } from "@/components/activity-feed";
import { DateRangeInput } from "@/components/date-range-picker";
import { Button, Card, CardBody, PageHeader, Select } from "@/components/ui";
import { asUser, startLoading, requireAgencySection } from "@/lib/session";

export const metadata = { title: "Activity" };
const PAGE = 50;
const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);
type Filters = DateRangeQuery & { before?: string; actor?: string; impersonator?: string; sub?: string; action?: string; via?: string };

export default async function AgencyActivityPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<Filters> }) {
  const { agencyId } = await params;
  const f = await searchParams;
  const before = parseBefore(f.before);
  // Agency pages are in India time, like the times in the list.
  const dates = resolveDateFilter(f, { tz: "Asia/Kolkata" });
  const action = f.action === "insert" || f.action === "update" || f.action === "delete" ? f.action : undefined;
  // Started while the access check runs (RLS applies); the people filter reads the whole log, so it loads alongside.
  const loadPeople = startLoading(asUser((tx) => listAuditPeople(tx, agencyId)));
  const load = startLoading(
    asUser(async (tx) => ({
      // One more than a page: "Older activity" shows only when there is an older entry (a full last page has none).
      rows: await listAuditLog(tx, { agencyId, subAccountId: uuid(f.sub) }, {
        limit: PAGE + 1,
        before,
        actorUserId: uuid(f.actor),
        impersonatorUserId: uuid(f.impersonator),
        impersonatedOnly: f.via === "1",
        action,
        ...dayBounds(dates, "Asia/Kolkata"),
      }),
      subs: await listSubAccounts(tx, agencyId),
    })),
  );
  await requireAgencySection(agencyId, "activity");
  const [{ rows, subs }, people] = await Promise.all([load(), loadPeople()]);
  const entries = rows.slice(0, PAGE);
  const last = entries.at(-1);
  const keep = new URLSearchParams(Object.entries({ actor: f.actor, impersonator: f.impersonator, sub: f.sub, action, via: f.via, ...dateRangeValue(dates) }).filter((e): e is [string, string] => !!e[1]));
  return (
    <>
      <PageHeader title="Activity" description="Who changed what across the agency and every client account, including changes made while logged in as someone." />
      <form className="mb-4 flex flex-wrap items-end gap-2" method="get">
        <Select name="actor" defaultValue={f.actor ?? ""} aria-label="Person" className="w-44">
          <option value="">Anyone</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
        <Select name="impersonator" defaultValue={f.impersonator ?? ""} aria-label="Logged in as by" className="w-52">
          <option value="">Any real person</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} (while logged in as someone)
            </option>
          ))}
        </Select>
        <Select name="sub" defaultValue={f.sub ?? ""} aria-label="Client account" className="w-44">
          <option value="">All accounts</option>
          {subs.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        <Select name="action" defaultValue={action ?? ""} aria-label="Action" className="w-32">
          <option value="">Any change</option>
          <option value="insert">Added</option>
          <option value="update">Updated</option>
          <option value="delete">Deleted</option>
        </Select>
        <DateRangeInput options={FILTER_DATE_OPTIONS} value={pickedDates(dates)} align="start" />
        <label className="flex items-center gap-1.5 text-sm text-ink">
          <input type="checkbox" name="via" value="1" defaultChecked={f.via === "1"} className="accent-brand" /> Only &quot;log in as&quot;
        </label>
        <Button type="submit" size="sm" variant="secondary">
          Filter
        </Button>
      </form>
      <Card>
        <CardBody>
          <ActivityFeed
            entries={entries}
            showClient
            olderHref={rows.length > PAGE && last ? `/agency/${agencyId}/activity?${new URLSearchParams({ ...Object.fromEntries(keep), before: last.id })}` : null}
          />
        </CardBody>
      </Card>
    </>
  );
}
