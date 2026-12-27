import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

// Cancel on an outgoing call (docs/COMM-HUB.md "Call screen"), on a phone: it works while the call is still being set
// up ("Calling…", the start request held back here) and while it rings. Either way the screen closes at once, the call
// is recorded as cancelled, and the client's phone stops ringing.
test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
  },
  permissions: ["microphone"],
});

test("Cancel ends an outgoing call while it's being set up and while it rings", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Dialo");

  // A person on the client's own team, with the Team Chat open (where a call rings for them).
  const email = `${unique("cleo")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["microphone"] });
  const cleo = await ctx.newPage();
  await signUp(cleo, "Cleo Client", email);
  await cleo.goto(new URL((await linkIn())!).pathname);
  await cleo.getByRole("button", { name: "Accept invitation" }).click();
  await cleo.waitForURL(new RegExp(`/s/${subAccountId}`));
  await cleo.goto(`/s/${subAccountId}/team-chat`);

  // The agency owner on a phone, in the client's chat in the Client Hub.
  const phoneCtx = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    permissions: ["microphone"],
  });
  const phone = await phoneCtx.newPage();
  await phone.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  const callButton = phone.locator("[data-call-client]");
  const dock = phone.locator("[data-call-dock]");
  const calls = () => db<{ status: string; end_reason: string | null }[]>`select status, end_reason from comm_calls where sub_account_id = ${subAccountId} order by created_at`;

  // ── Cancel while it's being set up: the start request (the one carrying the offer, "v=0…") is held back, so
  // "Calling…" stays on screen. ──
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let holding = true;
  await phone.route("**/agency/**", async (route) => {
    const r = route.request();
    if (holding && r.method() === "POST" && (await r.headerValue("next-action")) && (r.postData() ?? "").includes("v=0")) await held;
    await route.continue();
  });
  await callButton.tap();
  await expect(phone.locator('[data-call-dock="preparing"]')).toContainText("Calling");
  await phone.waitForTimeout(1500);
  await phone.getByRole("button", { name: "Cancel" }).tap();
  await expect(dock).toHaveCount(0);
  await expect(phone.getByText("Call cancelled.")).toBeVisible();
  holding = false;
  release();
  // The server still starts the call once the request goes through; it's ended as cancelled at once, so the client
  // doesn't keep ringing.
  await expect.poll(calls, { timeout: 15_000 }).toEqual([{ status: "cancelled", end_reason: "cancelled" }]);
  await expect(cleo.locator("[data-call-dock]")).toHaveCount(0, { timeout: 15_000 });
  await expect(dock).toHaveCount(0);

  // ── Cancel while it rings: the client's ringing screen closes too. ──
  await db`update comm_calls set created_at = created_at - interval '10 seconds' where sub_account_id = ${subAccountId}`;
  await callButton.tap();
  await expect(phone.locator('[data-call-dock="outgoing"]')).toContainText("Ringing", { timeout: 20_000 });
  await expect(cleo.locator('[data-call-dock="incoming"]')).toBeVisible({ timeout: 20_000 });
  await phone.getByRole("button", { name: "Cancel" }).tap();
  await expect(dock).toHaveCount(0);
  await expect(cleo.locator("[data-call-dock]")).toHaveCount(0, { timeout: 20_000 });
  const last = (await calls()).at(-1);
  expect(last).toEqual({ status: "cancelled", end_reason: "cancelled" });

  await phoneCtx.close();
  await ctx.close();
});
