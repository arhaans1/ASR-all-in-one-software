import { test } from "@playwright/test";
import { newWorkspace } from "./helpers";

test("timing: New file and back", async ({ page }) => {
  test.setTimeout(180_000);
  const { subAccountId: sub } = await newWorkspace(page, "Timing");
  page.on("response", (r) => {
    const t = r.request().timing();
    if (r.request().resourceType() === "document" || r.request().method() === "POST" || r.url().includes("_rsc")) console.log("RESP", r.status(), r.request().method(), r.url().replace(/^https?:\/\/[^/]+/, "").slice(0, 90), Math.round(t.responseEnd));
  });
  for (const round of [1, 2]) {
    await page.goto(`/s/${sub}/media`);
    let t0 = Date.now();
    await page.getByRole("button", { name: "New file" }).click();
    await page.getByRole("menuitem", { name: "Document", exact: true }).click();
    await page.waitForURL(/\/docs\/[0-9a-f-]{36}$/);
    console.log(round, "doc url", Date.now() - t0);
    await page.locator(".ProseMirror").waitFor();
    console.log(round, "doc editor", Date.now() - t0);
    t0 = Date.now();
    await page.getByRole("link", { name: "Library" }).first().click();
    await page.waitForURL(/\/media/);
    console.log(round, "back url", Date.now() - t0);
    await page.getByRole("region", { name: "Files" }).first().waitFor();
    console.log(round, "back files", Date.now() - t0);
    t0 = Date.now();
    await page.getByRole("button", { name: "New file" }).click();
    await page.getByRole("menuitem", { name: "Sheet", exact: true }).click();
    await page.waitForURL(/\/sheets\/[0-9a-f-]{36}$/);
    console.log(round, "sheet url", Date.now() - t0);
    await page.getByTestId("sheet-saved").waitFor({ timeout: 60_000 });
    console.log(round, "sheet ready", Date.now() - t0);
  }
});
