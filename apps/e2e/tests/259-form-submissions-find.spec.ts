import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/FORMS.md "Find and delete submissions": pages of 50, search (answers and phone digits), dates in the account's
// time zone, Disqualified only, Export these, and deleting one or many (admins).
test("form submissions: pages, search, dates, export of what's found, and delete", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Subs");
  const [form] = await db`insert into forms (agency_id, sub_account_id, name, fields, settings)
    values (${agencyId}, ${subAccountId}, 'Enquiry', '[]'::jsonb, '{}'::jsonb) returning id`;
  const formId = form!.id as string;
  const add = (name: string, at: string, extra: { phone?: string; disqualified?: boolean } = {}) =>
    db`insert into form_submissions (agency_id, sub_account_id, form_id, answers, disqualified, created_at)
      values (${agencyId}, ${subAccountId}, ${formId}, ${db.json([{ label: "Name", value: name }, { label: "Phone", value: extra.phone ?? "" }])}, ${extra.disqualified ?? false}, ${at}) returning id`;
  // 53 older ones on 1 Dec, then three on 14 Dec (India time).
  for (let i = 0; i < 53; i++) await add(`Lead ${i + 1}`, `2026-12-01T06:${String(i).padStart(2, "0")}:00Z`);
  await add("Asha Rao", "2026-12-14T05:00:00Z", { phone: "+919845012345" });
  await add("Ravi Kumar", "2026-12-14T06:00:00Z", { disqualified: true });
  await add("Meera Iyer", "2026-12-14T07:00:00Z");
  const here = `/s/${subAccountId}/forms/${formId}/submissions`;

  // Pages of 50, newest first.
  await page.goto(here);
  await expect(page.getByText("1–50 of 56")).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(51);
  await page.getByRole("link", { name: "Older" }).click();
  await expect(page.getByText("51–56 of 56")).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(7);
  await page.getByRole("link", { name: "Newer" }).click();
  await expect(page.getByRole("cell", { name: "Meera Iyer" })).toBeVisible();

  // Search: words in any answer, and phone digits however they were written.
  const search = page.getByRole("searchbox", { name: "Search answers" });
  await search.fill("asha");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/[?&]q=asha/);
  await expect(page.getByText("1 response matching")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Asha Rao" })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search answers" }).fill("98450 12345");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("cell", { name: "Asha Rao" })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search answers" }).fill("nobody at all");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("No responses match")).toBeVisible();
  await page.getByRole("link", { name: "Clear" }).first().click();

  // Dates (the account's day) and Disqualified only; Export these takes the same filter.
  await page.goto(`${here}?from=2026-12-14&to=2026-12-14`);
  await expect(page.getByText("3 responses matching")).toBeVisible();
  const exportLink = page.getByRole("link", { name: "Export these" });
  await expect(exportLink).toHaveAttribute("href", `${here}/export?from=2026-12-14&to=2026-12-14`);
  const csv = await (await page.request.get(`${here}/export?from=2026-12-14&to=2026-12-14&dq=1`)).text();
  expect(csv).toContain("Ravi Kumar");
  expect(csv).not.toContain("Asha Rao");
  await page.getByRole("checkbox", { name: "Disqualified only" }).check();
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("1 response matching")).toBeVisible();

  // Delete two from the list (the admin ticks them, confirms); the contacts aren't touched.
  await page.goto(`${here}?from=2026-12-14`);
  await expect(page.getByTestId("submissions-selection")).toHaveCount(0);
  const rowOf = (name: string) => page.getByRole("row").filter({ has: page.getByRole("cell", { name }) });
  await rowOf("Asha Rao").getByRole("checkbox").check();
  await rowOf("Ravi Kumar").getByRole("checkbox").check();
  const bar = page.getByTestId("submissions-selection");
  await expect(bar).toContainText("2 responses selected");
  await bar.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete 2 responses" }).click();
  await expect(page.getByText("2 responses deleted.")).toBeVisible();
  await expect(page.getByText("1 response matching")).toBeVisible();
  expect((await db`select count(*)::int as n from form_submissions where form_id = ${formId}`)[0]!.n).toBe(54);

  // The header's box ticks the whole page.
  await page.goto(here);
  await page.getByRole("checkbox", { name: "Select every response on this page" }).check();
  await expect(page.getByTestId("submissions-selection")).toContainText("50 responses selected");
  await page.getByRole("checkbox", { name: "Select every response on this page" }).uncheck();
  await expect(page.getByTestId("submissions-selection")).toHaveCount(0);

  // One response's own page: Delete, then back to the list.
  await page.getByRole("row").filter({ has: page.getByRole("cell", { name: "Meera Iyer" }) }).getByRole("link").first().click();
  await expect(page).toHaveURL(new RegExp(`${here}/[0-9a-f-]{36}$`));
  await page.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete response" }).click();
  await page.waitForURL(new RegExp(`${here}$`));
  await expect(page.getByText("1–50 of 53")).toBeVisible();
});
