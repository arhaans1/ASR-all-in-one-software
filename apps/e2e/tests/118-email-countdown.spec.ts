import { expect, request, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("email countdown timer: a Countdown block shows a live timer picture in the preview and the saved design; the picture is public", async ({ page, baseURL }) => {
  const { subAccountId } = await newWorkspace(page, "Launches");
  await page.goto(`/s/${subAccountId}/broadcasts/templates/new`);
  await page.getByLabel(/^Name/).fill("Launch timer");

  await page.getByRole("button", { name: "Countdown", exact: true }).click();
  // A new block opens, starting three days ahead at 7 pm India time.
  await expect(page.getByRole("button", { name: /^Countdown timer\s*Ends / })).toHaveAttribute("aria-expanded", "true");
  await page.getByLabel("Counts down to").fill("2030-01-15T18:30");
  await page.getByLabel("Countdown time zone").selectOption("Asia/Kolkata");
  await page.getByLabel("Ended message").fill("Doors closed");
  await expect(page.getByRole("button", { name: /^Remove block \d+ \(countdown timer\)$/ })).toBeVisible();

  // The preview shows the picture, made from the end time (15 Jan 2030, 6:30 pm India = 13:00 UTC).
  const img = page.frameLocator('iframe[title="Email preview"]').getByRole("img", { name: "Ends 15 Jan 2030, 6:30 pm" });
  await expect(img).toBeVisible();
  const src = (await img.getAttribute("src"))!;
  expect(src).toContain(`/api/email/countdown?to=${Date.UTC(2030, 0, 15, 13, 0) / 1000}&c=`);
  expect(src).toContain("x=Doors+closed");

  await page.getByRole("button", { name: "Create template" }).click();
  await expect(page.getByText("Template saved.")).toBeVisible();
  const [row] = await db<{ design: { blocks: { type: string; endsAt?: string; timeZone?: string; endedText?: string }[] } }[]>`
    select design from email_templates where sub_account_id = ${subAccountId} and name = 'Launch timer'`;
  expect(row!.design.blocks.find((b) => b.type === "countdown")).toMatchObject({ type: "countdown", endsAt: "2030-01-15T18:30", timeZone: "Asia/Kolkata", endedText: "Doors closed" });

  // Anyone can load the picture (email apps aren't signed in): a GIF, never cached.
  const visitor = await request.newContext({ baseURL });
  const gif = await visitor.get(new URL(src).pathname + new URL(src).search);
  expect(gif.status()).toBe(200);
  expect(gif.headers()["content-type"]).toBe("image/gif");
  expect(gif.headers()["cache-control"]).toContain("no-store");
  expect((await gif.body()).subarray(0, 6).toString()).toBe("GIF89a");
  expect((await visitor.get("/api/email/countdown?to=1&x=Over")).status()).toBe(200);
  expect((await visitor.get("/api/email/countdown?to=soon")).status()).toBe(404);
  await visitor.dispose();
});
