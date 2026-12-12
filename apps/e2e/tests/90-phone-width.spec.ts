import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// Settings pages with long values or rows of fields fit a phone screen (390px) even before anything is set up:
// the agency's AI settings (key and model rows) and a client account's email settings (its long sending address).
test("phone width: agency AI settings and a client account's email settings fit the screen", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Phone");
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [url, ready] of [
    [`/agency/${agencyId}/ai`, "Anthropic (Claude) key"],
    [`/s/${subAccountId}/conversations/email`, /emails come from/],
    [`/s/${subAccountId}/settings/ai`, "Claude (Anthropic) model"],
  ] as const) {
    await page.goto(url);
    await expect(typeof ready === "string" ? page.getByLabel(ready) : page.getByText(ready).first()).toBeVisible();
    const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: document.documentElement.clientWidth }));
    expect(scroll, `${url} is ${scroll}px wide on a ${width}px screen`).toBeLessThanOrEqual(width);
  }
});
