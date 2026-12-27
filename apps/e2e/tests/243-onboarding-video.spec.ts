import { expect, test } from "@playwright/test";
import { createAgency, signUp, unique, uniquePhone } from "./helpers";

// docs/ONBOARDING-REVAMP.md "Onboarding video": the agency's explainer plays over the app (blurred behind) the first
// time a client of a locked account opens it; "Continue to onboarding" dismisses it for good (for that person), and the
// Onboarding tab replays it.
test("onboarding video: shown once to a locked client, then replayable from Onboarding", async ({ page, browser }) => {
  const owner = `${unique("video")}@e2e.test`;
  await signUp(page, "Video Owner", owner);
  const agencyId = await createAgency(page, `Video Agency ${owner.slice(6, 12)}`);

  // Client delivery → Onboarding video.
  await page.goto(`/agency/${agencyId}/client-delivery`);
  await page.getByRole("button", { name: "Start blank" }).click();
  await page.getByLabel("Video link").fill("https://example.com/not-a-video");
  await page.getByRole("button", { name: "Save video" }).click();
  await expect(page.getByText("That isn't a video we can play.")).toBeVisible();
  await page.getByLabel("Video link").fill("https://example.com/welcome.mp4");
  await page.getByLabel("Poster image").fill("http://example.com/poster.jpg");
  await page.getByRole("button", { name: "Save video" }).click();
  await expect(page.getByText("Use an image link that starts with https://.")).toBeVisible();
  await page.getByLabel("Poster image").fill("https://example.com/poster.jpg");
  await page.getByRole("button", { name: "Save video" }).click();
  await expect(page.getByText("Saved: clients of locked accounts see it the first time they sign in")).toBeVisible();

  // A locked client account, and its client.
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill("Video Clinic");
  await dialog.getByLabel("Client's app access").selectOption("locked");
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}/);
  const sub = /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  // The team never gets the overlay.
  await page.goto(`/s/${sub}/dashboard/onboarding`);
  await expect(page.getByTestId("team-lock-banner")).toBeVisible();
  await expect(page.getByTestId("onboarding-video-overlay")).toHaveCount(0);

  const email = `${unique("videoc")}@e2e.test`;
  await page.goto(`/s/${sub}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("checkbox", { name: "Onboarding", exact: true }).check();
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const client = await ctx.newPage();
  await signUp(client, "Meera Iyer", email);
  await client.goto(new URL((await linkIn())!).pathname);
  await client.getByRole("button", { name: "Accept invitation" }).click();
  await client.waitForURL(new RegExp(`/s/${sub}`));

  // First visit: the video over the app; continuing opens the onboarding form and it stays dismissed.
  await client.goto(`/s/${sub}/dashboard/onboarding`);
  const overlay = client.getByTestId("onboarding-video-overlay");
  await expect(overlay.getByRole("heading", { name: "Welcome! Watch this first" })).toBeVisible();
  await expect(overlay.locator("video")).toHaveAttribute("src", "https://example.com/welcome.mp4");
  await expect(overlay.locator("video")).toHaveAttribute("poster", "https://example.com/poster.jpg");
  await overlay.getByRole("button", { name: "Continue to onboarding" }).click();
  await expect(overlay).toHaveCount(0);
  await expect(client).toHaveURL(new RegExp(`/s/${sub}/dashboard/onboarding$`));
  await client.reload();
  await expect(client.getByTestId("onboarding-lock-note")).toBeVisible();
  await expect(overlay).toHaveCount(0);

  // Replay from the Onboarding tab.
  await client.getByTestId("replay-onboarding-video").click();
  await expect(overlay).toBeVisible();
  await overlay.getByRole("button", { name: "Continue to onboarding" }).click();
  await expect(overlay).toHaveCount(0);
  await ctx.close();
});
