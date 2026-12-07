import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/REPORTING.md "Appointments": what happened to bookings, by calendar or where they were booked, with CSV.
test("Appointment report: showed, no-show, cancelled and not marked, by calendar and source, with CSV", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Appts");
  const calendar = async (name: string) => {
    const [c] = await db<{ id: string }[]>`insert into calendars (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, ${name}) returning id`;
    return c!.id;
  };
  const consult = await calendar("Consult");
  const demo = await calendar("Demo call");
  let n = 0;
  const appt = (calendarId: string, status: string, hoursAgo: number, source = "booking page") => {
    n++;
    return db`insert into appointments (agency_id, sub_account_id, calendar_id, starts_at, ends_at, status, source)
      values (${agencyId}, ${subAccountId}, ${calendarId}, now() - make_interval(hours => ${hoursAgo}, mins => ${n}),
        now() - make_interval(hours => ${hoursAgo}, mins => ${n}) + interval '30 seconds', ${status}, ${source})`;
  };
  await appt(consult, "completed", 48);
  await appt(consult, "completed", 30);
  await appt(consult, "no_show", 26);
  await appt(consult, "booked", 25); // past, nobody marked it
  await appt(demo, "cancelled", 50, "team");

  await page.goto(`/s/${subAccountId}/reporting`);
  await page.locator("[data-appointment-report-link]").click();
  await expect(page).toHaveURL(/\/reporting\/appointments/);

  const row = (label: string) => page.locator(`[data-appointment-row="${label}"]`);
  // Appointments, upcoming, not marked, showed, no-show, cancelled, show rate.
  await expect(row("Consult").locator("td")).toHaveText(["Consult", "4", "0", "1", "2", "1", "0", "66.7%"]);
  await expect(row("Demo call").locator("td")).toHaveText(["Demo call", "1", "0", "0", "0", "0", "1", "—"]);
  await expect(page.locator("[data-appointment-totals]")).toContainText("66.7%");
  await expect(page.locator("[data-appointment-totals]")).toContainText("20.0% of bookings");

  await page.getByRole("link", { name: "Booked from" }).click();
  await expect(page).toHaveURL(/by=source/);
  await expect(row("Booking page").locator("td").nth(1)).toHaveText("4");
  await expect(row("Booked by the team").locator("td").nth(6)).toHaveText("1");

  const csv = await page.request.get(await page.getByRole("link", { name: "Download CSV" }).getAttribute("href").then((h) => h!));
  expect(csv.status()).toBe(200);
  const text = await csv.text();
  expect(text).toContain('"Booked from","Appointments","Upcoming","Not marked","Showed","No-show","Cancelled","Show rate %","Cancel rate %"');
  expect(text).toContain('"Booking page","4","0","1","2","1","0","66.7","0"');

  // "Mark appointments" opens the calendar's appointment list.
  await page.getByRole("link", { name: "Mark appointments" }).click();
  await expect(page).toHaveURL(/\/calendars\?tab=list/);
});
