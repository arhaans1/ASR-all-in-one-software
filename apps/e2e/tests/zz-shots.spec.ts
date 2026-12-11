import { test } from "@playwright/test";
import { newWorkspace } from "./helpers";

const OUT = "/tmp/claude-0/s/833072602603/scratchpad/shots";
test.use({ viewport: { width: 1440, height: 900 } });

test("shots: marketing modules", async ({ page }) => {
  test.setTimeout(240_000);
  const { subAccountId: sub } = await newWorkspace(page, "Shots");
  const shot = async (name: string, url: string) => {
    await page.goto(`/s/${sub}${url}`);
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
  };
  await shot("webinars-empty", "/webinars");
  await page.getByRole("button", { name: "New webinar" }).first().click();
  await page.getByRole("dialog").getByLabel("Title").fill("Growth Masterclass");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/webinars\/[0-9a-f-]{36}/);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${OUT}/webinar-editor.png`, fullPage: true });
  await shot("webinars-list", "/webinars");
  await shot("broadcasts-empty", "/broadcasts");
  await page.getByRole("button", { name: "New broadcast" }).first().click();
  await page.getByRole("dialog").getByLabel(/Name/).fill("Diwali offer");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/broadcasts\/[0-9a-f-]{36}/);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${OUT}/broadcast-editor.png`, fullPage: true });
  await shot("broadcasts-list", "/broadcasts");
  await shot("broadcast-templates", "/broadcasts/templates");
  await shot("social", "/social");
  await shot("social-week", "/social?view=week");
  await shot("social-list", "/social?view=list");
  await shot("social-new", "/social/new");
  await shot("social-accounts", "/social/accounts");
  await shot("social-insights", "/social/insights");
  await shot("social-feeds", "/social/feeds");
  await shot("social-import", "/social/import");
  await shot("reputation", "/reputation");
  await shot("library", "/media");
});
