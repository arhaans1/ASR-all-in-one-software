import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// A webinar funnel on Zoom goes live before its Zoom link is added (docs/FUNNELS.md): a warning for the team, a waiting
// message for people who open the join link early, and Zoom once the link is in.
test("a Zoom webinar funnel publishes without its link; early visitors wait instead of getting an empty room", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "ZoomLater");
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Free webinar/ }).click();
  await page.getByLabel("Funnel name").fill("Zoom class");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  const funnelUrl = page.url().split("?")[0]!;
  const funnelId = /funnels\/([0-9a-f-]{36})/.exec(funnelUrl)![1]!;
  const banner = page.locator("[data-join-link-missing]");
  await expect(page.getByRole("button", { name: "Publish funnel" })).toBeVisible();
  await expect(banner).toHaveCount(0); // our own room needs no link

  await db`update funnels set settings = settings || '{"room":"zoom","joinLink":""}'::jsonb where id = ${funnelId}`;
  await page.reload();
  await expect(banner).toContainText("Add the Zoom link before the webinar starts");
  await page.getByRole("button", { name: "Publish funnel" }).click();
  await page.getByRole("button", { name: "Publish anyway" }).click(); // the template's placeholder copy
  await expect(page.getByText("The Zoom link isn't added yet")).toBeVisible();
  await expect(banner).toContainText("The funnel is live without it.");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/zoom-funnel.png` });

  const [f] = await db<{ webinar: string }[]>`select assets ->> 'webinarId' as webinar from funnels where id = ${funnelId}`;
  await db`update webinars set starts_at = date_trunc('minute', now() + interval '5 minutes') where id = ${f!.webinar}`;
  await page.goto(`/w/join/${f!.webinar}`);
  await page.getByLabel("Email").fill("early@example.com");
  await page.getByRole("button", { name: "Join the webinar" }).click();
  await expect(page.locator("[data-join-waiting]")).toContainText("The host hasn't added the webinar join link yet.");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/zoom-waiting.png` });
  const attended = async () => (await db<{ n: number }[]>`select count(*)::int as n from webinar_registrations where webinar_id = ${f!.webinar} and attended_at is not null`)[0]!.n;
  expect(await attended()).toBe(0);

  // The link is in: "Check again" goes to Zoom and counts as attended.
  await page.route("https://zoom.example.test/**", (r) => r.fulfill({ contentType: "text/html", body: "<h1>Zoom</h1>" }));
  await db`update webinars set join_url = 'https://zoom.example.test/j/1' where id = ${f!.webinar}`;
  await page.getByRole("button", { name: "Check again" }).click();
  await page.waitForURL("https://zoom.example.test/j/1");
  expect(await attended()).toBe(1);
});
