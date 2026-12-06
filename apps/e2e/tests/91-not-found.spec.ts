import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// A detail page opened with a wrong id (a mistyped or cut-off link) shows "Page not found", never the error page.
const PAGES = ["automations/{x}", "broadcasts/{x}", "broadcasts/templates/{x}", "calendars/{x}", "community/{x}", "community/{x}/p/{x}", "contacts/{x}", "contacts/companies/{x}",
  "contacts/objects/{x}", "contacts/objects/{x}/{x}", "courses/{x}", "forms/{x}", "forms/{x}/submissions", "funnels/{x}", "pages/{x}", "pages/{x}/split-test", "pages/{x}/tracking",
  "payments/credit-notes/{x}", "payments/documents/{x}", "payments/invoices/{x}", "project-studio/{x}", "project-studio/jobs/{x}", "projects/{x}", "social/{x}", "webinars/{x}", "webinars/{x}/live"];

test("a client account's detail pages with a malformed or unknown id show Page not found", async ({ page }) => {
  test.setTimeout(120_000);
  const { subAccountId } = await newWorkspace(page, "Missing");
  for (const id of ["not-an-id", "00000000-0000-4000-8000-000000000000"]) {
    for (const p of PAGES) {
      const url = `/s/${subAccountId}/${p.replaceAll("{x}", id)}`;
      await page.goto(url);
      await expect(page.getByRole("heading", { name: "Page not found" }), url).toBeVisible();
    }
  }
});
