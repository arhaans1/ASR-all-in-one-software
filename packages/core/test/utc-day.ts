/**
 * The database counts "today" and "this month" with its own clock (`now() at time zone 'UTC'`, e.g. email_usage and
 * the send limits), which a test can't freeze. A test file whose counts depend on the day calls this before it starts:
 * when midnight UTC is less than `budgetMs` away it waits for the new day first, so the whole file runs inside one UTC
 * day (and month). It returns that day ("YYYY-MM-DD") as the database sees it, for the dates the tests write or expect.
 * The clock and the wait are passed in, so this is tested without waiting (test/utc-day.test.ts).
 */
export async function withinOneUtcDay(
  dbNow: () => Promise<Date>,
  { budgetMs = 180_000, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) }: { budgetMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<string> {
  let now = await dbNow();
  const toMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime();
  if (toMidnight < budgetMs) {
    await sleep(toMidnight + 1_000);
    now = await dbNow();
  }
  return now.toISOString().slice(0, 10);
}
