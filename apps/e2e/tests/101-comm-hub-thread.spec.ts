import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// Communication Hub (docs/COMM-HUB.md "Threads"): replying in a thread and switching topics with a thread open keep the
// page up (no error boundary), Enter during a topic switch sends once, and the agency's own view of the client's Team
// Chat is the client's view (no move notes, no topic controls).
test("Client Hub: thread replies and topic switches with a thread open, one send per Enter, and the client view", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  const { agencyId, subAccountId } = await newWorkspace(page, "Threadly");
  const crashed = page.getByText("Something went wrong");

  await page.goto(`/agency/${agencyId}/chat`);
  await page.getByRole("region", { name: "Client accounts" }).getByRole("link", { name: /Threadly Clinic/ }).click();
  const list = page.getByTestId("comm-messages");
  const general = page.getByRole("textbox", { name: "Message #General" });
  await general.fill("Kick-off notes");
  await general.press("Enter");
  await expect(list.getByText("Kick-off notes")).toBeVisible();

  await page.getByRole("button", { name: "New topic" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Ads");
  await page.getByRole("dialog").getByRole("button", { name: "Add topic" }).click();
  await expect(page.getByRole("textbox", { name: "Message #Ads" })).toBeVisible();
  const topics = page.getByRole("navigation", { name: "Topics" });
  await topics.getByRole("button", { name: /General/ }).click();

  // A thread reply (twice: the panel stays open and the page stays up).
  const root = list.locator("article", { hasText: "Kick-off notes" });
  await root.hover();
  await root.getByRole("button", { name: "Reply in thread" }).click();
  await expect(page).toHaveURL(/thread=/);
  const thread = page.getByRole("complementary", { name: "Thread" });
  const reply = thread.getByRole("textbox", { name: "Reply…" });
  await reply.fill("First reply");
  await reply.press("Enter");
  await expect(thread.getByText("First reply")).toBeVisible();
  await expect(reply).toHaveValue("");
  await reply.fill("Second reply");
  await thread.getByRole("button", { name: "Send" }).click();
  await expect(thread.getByText("Second reply")).toBeVisible();
  await expect(thread.getByRole("button", { name: "2 replies" })).toBeVisible();
  await expect(root.getByRole("button", { name: "2 replies" })).toBeVisible();
  await page.waitForTimeout(1_500);
  await expect(crashed).toHaveCount(0);

  // Switching topics with the thread open closes it first.
  await topics.getByRole("button", { name: /Ads/ }).click();
  await expect(page.getByRole("textbox", { name: "Message #Ads" })).toBeVisible();
  await expect(thread).toHaveCount(0);
  await expect(page).not.toHaveURL(/thread=/);
  await page.waitForTimeout(1_500);
  await expect(crashed).toHaveCount(0);

  // Back to #General and its thread, then a topic switch straight after a reply.
  await topics.getByRole("button", { name: /General/ }).click();
  await root.hover();
  await root.getByRole("button", { name: "2 replies" }).click();
  await reply.fill("Third reply");
  await reply.press("Enter");
  await topics.getByRole("button", { name: /Ads/ }).click();
  await expect(page.getByRole("textbox", { name: "Message #Ads" })).toBeVisible();
  await expect(thread).toHaveCount(0);
  await page.waitForTimeout(1_500);
  await expect(crashed).toHaveCount(0);

  // Enter then a fast Send click sends once, and the box is cleared at once.
  const ads = page.getByRole("textbox", { name: "Message #Ads" });
  await ads.fill("Only once please");
  await ads.press("Enter");
  await expect(ads).toHaveValue("");
  await page.getByRole("button", { name: "Send" }).click({ force: true }).catch(() => {});
  await expect(list.getByText("Only once please")).toHaveCount(1);
  await page.waitForTimeout(1_500);
  await expect(list.getByText("Only once please")).toHaveCount(1);

  // A move leaves a note in the hub; the agency's own visit to the client's Team Chat shows the client's view.
  const once = list.locator("article", { hasText: "Only once please" });
  await once.hover();
  await once.getByRole("button", { name: "Message options" }).click();
  await page.getByRole("menuitem", { name: "Move to another topic" }).click();
  await page.getByRole("dialog").getByLabel("#General").check();
  await page.getByRole("dialog").getByRole("button", { name: "Move" }).click();
  await expect(list.getByTestId("comm-moved")).toContainText("moved a message to");

  await page.goto(`/s/${subAccountId}/team-chat`);
  await expect(page.getByRole("heading", { name: "Team Chat" })).toBeVisible();
  await page.getByRole("navigation", { name: "Topics" }).getByRole("button", { name: /Ads/ }).click();
  await expect(page.getByText("This is the start of #Ads.")).toBeVisible();
  await expect(page.getByTestId("comm-moved")).toHaveCount(0);
  await page.getByRole("navigation", { name: "Topics" }).getByRole("button", { name: /General/ }).click();
  await expect(list.getByText("Only once please")).toBeVisible();
  await expect(list.getByText(/Moved from/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New topic" })).toHaveCount(0);
  await list.locator("article", { hasText: "Only once please" }).hover();
  await list.locator("article", { hasText: "Only once please" }).getByRole("button", { name: "Message options" }).click();
  await expect(page.getByRole("menuitem", { name: "Copy text" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Move to another topic" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(crashed).toHaveCount(0);
  expect(errors).toEqual([]);
});
