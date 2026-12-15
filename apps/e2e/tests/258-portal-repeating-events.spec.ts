import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// Repeating events (docs/COMMUNITY.md "Repeating events"): the team makes an event repeat every week from the Events
// tab, sees its next dates and skips one; members see each date on the portal's Calendar (not the skipped one) with
// "Every week on …", and "Add to calendar" adds the series (RRULE, EXDATE) to Apple Calendar and Google Calendar.
const shots = "test-results/portal-shots/repeating-events";

/** "YYYY-MM-DDTHH:MM" on a time zone's clock. */
function local(ms: number, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

/** Contrast of an element's text against the colour behind it (its first painted background, layered up to the page). */
async function contrast(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((el) => {
    // Chromium reports some colours as oklab(); a canvas turns any CSS colour into sRGB.
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (c: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
    const layers: number[][] = [];
    for (let n: Element | null = el; n; n = n.parentElement) {
      const [r, g, b, a = 1] = rgba(getComputedStyle(n).backgroundColor);
      if (a > 0) layers.push([r!, g!, b!, a]);
      if (a >= 1) break;
    }
    let bg = [255, 255, 255];
    for (const [r, g, b, a] of layers.reverse()) bg = [r! * a! + bg[0]! * (1 - a!), g! * a! + bg[1]! * (1 - a!), b! * a! + bg[2]! * (1 - a!)];
    const [fr, fg, fb, fa = 1] = rgba(getComputedStyle(el).color);
    const fgc = [fr! * fa + bg[0]! * (1 - fa), fg! * fa + bg[1]! * (1 - fa), fb! * fa + bg[2]! * (1 - fa)];
    const lum = (c: number[]) => {
      const [R, G, B] = c.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * R! + 0.7152 * G! + 0.0722 * B!;
    };
    const [hi, lo] = [lum(fgc), lum(bg)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  });
}

test("a weekly event: the team repeats it and skips a date; members see each date and add the series", async ({ page, browser }) => {
  const DAY = 86_400_000;
  const { subAccountId } = await newWorkspace(page, "Repeat");
  const [acct] = await db<{ timezone: string | null }[]>`select timezone from sub_accounts where id = ${subAccountId}`;
  const tz = acct?.timezone || "Asia/Kolkata";
  // A member of the main community: give them a published course.
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Clay basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const email = `${unique("anu")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Anu Menon");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();
  const [main] = await db<{ id: string }[]>`select id from communities where sub_account_id = ${subAccountId} and kind = 'general'`;

  // The team: a weekly call that started 6 days ago (2 hours from now's clock time), so its next date is tomorrow.
  const first = Math.floor((Date.now() - 6 * DAY + 2 * 3_600_000) / 60_000) * 60_000;
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/s/${subAccountId}/learning/community/${main!.id}?tab=events`);
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Add event" }) });
  await form.getByLabel("Name").fill("Weekly glaze clinic");
  await form.getByLabel("Starts").fill(local(first, tz));
  await form.getByLabel("Repeats").selectOption("weekly");
  await form.getByLabel("Meeting link or place").fill("https://meet.example.com/glaze");
  await form.getByRole("button", { name: "Add event" }).click();
  await expect(page.getByText("Event added.")).toBeVisible();
  // The form empties once it's added, so a second click doesn't add it twice.
  await expect(form.getByLabel("Name")).toHaveValue("");
  await expect(form.getByLabel("Starts")).toHaveValue("");
  await expect(form.getByLabel("Repeats")).toHaveValue("");

  const card = page.locator("[data-event-card='Weekly glaze clinic']");
  const weekday = new Intl.DateTimeFormat("en-IN", { weekday: "long", timeZone: tz }).format(first);
  await expect(card.locator("[data-repeats]")).toHaveText(`Every week on ${weekday}`);
  await expect(card).toContainText("Next: ");
  const dates = card.getByTestId("event-dates").locator("li");
  await expect(dates).toHaveCount(8);
  const [event] = await db<{ id: string }[]>`select id from community_events where sub_account_id = ${subAccountId} and title = 'Weekly glaze clinic'`;

  // Skip the second date (in 8 days).
  const second = dates.nth(1);
  const skippedDate = (await second.getAttribute("data-date"))!;
  expect(skippedDate).toBe(local(first + 14 * DAY, tz).slice(0, 10));
  await second.getByRole("button", { name: /^Skip / }).click();
  await expect(card.locator(`li[data-date='${skippedDate}']`)).toHaveAttribute("data-skipped", "");
  await expect(card.locator(`li[data-date='${skippedDate}']`).getByRole("button", { name: /^Bring back / })).toBeVisible();
  const [row] = await db<{ skipped: string[] }[]>`select skipped_dates::text[] as skipped from community_events where id = ${event!.id}`;
  expect(row!.skipped).toEqual([skippedDate]);
  await settle(page);
  await card.screenshot({ path: `${shots}/1440-team-card.png` });
  // Dark mode: the dates, the skipped one and Skip / Bring back read clearly on the card (theme colours, not white).
  // (Reloaded after each switch: buttons fade between colours, and a page opened in dark mode is dark from the start.)
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  const active = `[data-event-card='Weekly glaze clinic'] li[data-date]:not([data-skipped])`;
  const skipped = `[data-event-card='Weekly glaze clinic'] li[data-skipped]`;
  for (const dark of [true, false]) {
    if (!dark) {
      await page.emulateMedia({ colorScheme: "light" });
      await page.reload();
    }
    await expect(page.locator(skipped)).toBeVisible();
    expect(await contrast(page, active)).toBeGreaterThanOrEqual(4.5);
    expect(await contrast(page, `${active} button`)).toBeGreaterThanOrEqual(4.5);
    expect(await contrast(page, skipped)).toBeGreaterThanOrEqual(4.5);
    expect(await contrast(page, `${skipped} button`)).toBeGreaterThanOrEqual(4.5);
    if (dark) await card.screenshot({ path: `${shots}/1440-team-card-dark.png` });
  }

  // The edit form keeps the rule.
  await card.getByText("Edit", { exact: true }).click();
  await expect(card.getByLabel("Repeats")).toHaveValue("weekly");

  // The member's Calendar: each date for 90 days, minus the skipped one, with the rule under the time.
  const member = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  await studentSignIn(member, subAccountId, email);
  await member.goto(`/learn/${subAccountId}/calendar`);
  const entries = member.locator(`article[data-event='${event!.id}']`);
  await expect(entries.first()).toBeVisible();
  const starts = (await entries.evaluateAll((els) => els.map((e) => Date.parse(e.getAttribute("data-starts-at")!))));
  expect(starts.length).toBe(12);
  expect(starts[0]).toBe(first + 7 * DAY);
  expect(starts).not.toContain(first + 14 * DAY);
  expect(starts.every((t, i) => i === 0 || (t - starts[i - 1]!) % (7 * DAY) === 0)).toBe(true);
  await expect(entries.first().locator("[data-repeats]")).toHaveText(`Every week on ${weekday}`);
  // The share anchor is on its next date only.
  await expect(member.locator(`#event-${event!.id}`)).toHaveCount(1);
  await settle(member);
  await member.screenshot({ path: `${shots}/1440-portal-calendar.png` });
  // Each date's day, weekday, time and repeats line read clearly in the portal's Light and Dark themes.
  const tile = `article[data-event='${event!.id}'] [data-date-tile]`;
  const readable = async () => {
    for (const sel of [`${tile} [data-day]`, `${tile} [data-weekday]`, `article[data-event='${event!.id}'] [data-time]`, `article[data-event='${event!.id}'] [data-repeats]`]) {
      expect(await contrast(member, sel), sel).toBeGreaterThanOrEqual(4.5);
    }
  };
  await readable();
  await member.getByRole("button", { name: "Account menu" }).click();
  await member.getByRole("menuitemradio", { name: "Dark" }).click();
  await member.keyboard.press("Escape");
  await expect(member.locator("[data-portal-theme='dark']").first()).toBeAttached();
  await readable();
  await settle(member);
  await member.screenshot({ path: `${shots}/1440-portal-calendar-dark.png` });
  await member.getByRole("button", { name: "Account menu" }).click();
  await member.getByRole("menuitemradio", { name: "Light" }).click();
  await member.keyboard.press("Escape");

  // Add to calendar: the series.
  await entries.first().getByRole("button", { name: "Add to calendar" }).click();
  const items = member.getByRole("menu").getByRole("menuitem");
  const google = new URL((await items.nth(0).getAttribute("href"))!);
  expect(google.searchParams.get("recur")).toBe("RRULE:FREQ=WEEKLY");
  expect(google.searchParams.get("ctz")).toBe(tz);
  const ics = await (await member.request.get((await items.nth(1).getAttribute("href"))!)).text();
  expect(ics).toContain("RRULE:FREQ=WEEKLY\r\n");
  expect(ics).toMatch(/EXDATE[;:]/);
  await member.keyboard.press("Escape");

  // On a phone.
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
  await studentSignIn(phone, subAccountId, email);
  await phone.goto(`/learn/${subAccountId}/calendar`);
  await expect(phone.locator(`article[data-event='${event!.id}']`).first().locator("[data-repeats]")).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await settle(phone);
  await phone.screenshot({ path: `${shots}/390-portal-calendar.png` });

  // Turning repeating off: a one-off again (6 days ago), so it leaves the portal.
  await card.getByLabel("Repeats").selectOption("");
  await card.getByRole("button", { name: "Save event" }).click();
  await expect(page.getByText("Event saved.")).toBeVisible();
  await member.reload();
  await expect(member.locator(`article[data-event='${event!.id}']`)).toHaveCount(0);
});
