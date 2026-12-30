import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// Communication Hub (docs/COMM-HUB.md "Composer"): sending and deleting show at once even when the server is slow. The
// message shows as "Sending…" straight away (the next one can be sent meanwhile, and they keep their order), then the
// saved copy takes its place; a thread reply too. Delete shows "This message was deleted." before the server answers.
test("Client Hub: messages, thread replies and deletes show at once on a slow server", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { agencyId } = await newWorkspace(page, "Swiftly");
  await page.goto(`/agency/${agencyId}/chat`);
  await page.getByRole("region", { name: "Client accounts" }).getByRole("link", { name: /Swiftly Clinic/ }).click();
  const list = page.getByTestId("comm-messages");
  const general = page.getByRole("textbox", { name: "Message #General" });
  await expect(general).toBeVisible();

  // Every server action (send, delete) takes 2.5 s more from here.
  let slow = true;
  await page.route("**/*", async (route) => {
    const r = route.request();
    if (slow && r.method() === "POST" && r.headers()["next-action"]) await new Promise((done) => setTimeout(done, 2_500));
    await route.fallback();
  });

  await general.fill("Quick one");
  await general.press("Enter");
  const quick = list.locator("article", { hasText: "Quick one" });
  await expect(quick).toContainText("Sending…", { timeout: 1_000 });
  await expect(general).toHaveValue("");
  await general.fill("And another");
  await general.press("Enter");
  const another = list.locator("article", { hasText: "And another" });
  await expect(another).toContainText("Sending…", { timeout: 1_000 });
  await expect(quick).not.toContainText("Sending…", { timeout: 15_000 });
  await expect(another).not.toContainText("Sending…", { timeout: 15_000 });
  const order = await list.locator("article").allInnerTexts();
  expect(order.findIndex((t) => t.includes("Quick one"))).toBeLessThan(order.findIndex((t) => t.includes("And another")));

  // Sent one after another by one person: a group, but each message has its own bubble with a gap, and its own time.
  await expect(quick).not.toHaveAttribute("data-grouped");
  await expect(another).toHaveAttribute("data-grouped", "true");
  for (const m of [quick, another]) {
    await expect(m.locator("[data-comm-bubble=own] time")).toBeVisible();
    // Your own are on the right.
    const [row, bubble] = [await m.boundingBox(), await m.locator("[data-comm-bubble]").boundingBox()];
    expect(row!.x + row!.width - (bubble!.x + bubble!.width)).toBeLessThanOrEqual(12);
  }
  const [first, second] = [await quick.locator("[data-comm-bubble]").boundingBox(), await another.locator("[data-comm-bubble]").boundingBox()];
  expect(second!.y - (first!.y + first!.height)).toBeGreaterThanOrEqual(1);
  expect(second!.y - (first!.y + first!.height)).toBeLessThanOrEqual(4);
  await expect(another.locator("[data-comm-bubble]")).toHaveCSS("border-top-width", "1px");

  // A thread reply shows at once in the thread.
  await quick.hover();
  await quick.getByRole("button", { name: "Reply in thread" }).click();
  const thread = page.getByRole("complementary", { name: "Thread" });
  const reply = thread.getByRole("textbox", { name: "Reply…" });
  await reply.fill("On it");
  await reply.press("Enter");
  await expect(thread.locator("article", { hasText: "On it" })).toContainText("Sending…", { timeout: 1_000 });
  await expect(thread.locator("article", { hasText: "On it" })).not.toContainText("Sending…", { timeout: 15_000 });
  await thread.getByRole("button", { name: "Close thread" }).click();

  // Delete: gone from the screen before the server answers, and still gone after a reload.
  page.once("dialog", (d) => void d.accept());
  await another.hover();
  await another.getByRole("button", { name: "Message options" }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect(list.getByText("This message was deleted.")).toBeVisible({ timeout: 1_000 });
  await expect(list.getByText("And another")).toHaveCount(0);
  await page.waitForTimeout(3_500);
  slow = false;
  await page.unrouteAll({ behavior: "wait" });
  await page.reload();
  await expect(list.getByText("Quick one")).toBeVisible();
  await expect(list.getByRole("button", { name: "1 reply" })).toBeVisible();
  await expect(list.getByText("This message was deleted.")).toBeVisible();
  await expect(list.getByText("And another")).toHaveCount(0);
});
