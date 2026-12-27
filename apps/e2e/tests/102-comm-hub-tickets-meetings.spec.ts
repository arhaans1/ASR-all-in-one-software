import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { db, longPress, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

// Communication Hub Phase B (docs/COMM-HUB.md "Tickets" and "Meetings"): turning a client's message into a ticket the
// client can follow, the Projects & Tasks list with its link back to the message, scheduling a meeting without a
// connected calendar (card + .ics), and phone width (390). Screenshots go to test-results/comm-hub-b/. The agency's
// browser is on UTC: every time in the chat is on the account's clock (Asia/Kolkata) all the same.
const SHOTS = join(process.cwd(), "test-results", "comm-hub-b");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });
const noSideScroll = async (p: Page) => expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await p.evaluate(() => window.innerWidth));

test.use({ timezoneId: "UTC" });

test("Client Hub: Turn into Ticket, the client follows it, the Tickets tab links back; Schedule Meeting posts a card with .ics; 390 px", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { agencyId, subAccountId } = await newWorkspace(page, "Desk");
  const [owner] = await db<{ agency_id: string }[]>`select agency_id from sub_accounts where id = ${subAccountId}`;
  await db`insert into projects (agency_id, sub_account_id, name) values (${owner!.agency_id}, ${subAccountId}, 'Website rebuild')`;

  // A person on the client's own team.
  const email = `${unique("tina")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "Asia/Kolkata" });
  const tina = await ctx.newPage();
  await signUp(tina, "Tina Client", email);
  await tina.goto(new URL((await linkIn())!).pathname);
  await tina.getByRole("button", { name: "Accept invitation" }).click();
  await tina.waitForURL(new RegExp(`/s/${subAccountId}`));

  // The client reports a problem (with a long unbroken link, for the 390 px check later).
  await tina.goto(`/s/${subAccountId}/team-chat`);
  const tinaBox = tina.getByRole("textbox", { name: "Message #General" });
  await tinaBox.fill("The checkout button is broken on mobile https://example.com/checkout/a-really-long-path-without-any-breaks-0123456789abcdefghijklmnopqrstuvwxyz");
  await tinaBox.press("Enter");
  const tinaList = tina.getByTestId("comm-messages");
  await expect(tinaList.getByText(/The checkout button is broken/)).toBeVisible();
  // Clients get no ticket or meeting controls.
  await expect(tina.getByRole("button", { name: "Schedule Meeting" })).toHaveCount(0);

  // ── Agency: Turn into Ticket ──
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  const list = page.getByTestId("comm-messages");
  const report = list.locator("article", { hasText: "The checkout button is broken" });
  await report.hover();
  await report.getByRole("button", { name: "Message options" }).click();
  // The menu opens next to its message and stays there when the pointer moves onto it (it used to jump to the top left).
  const menu = page.getByRole("menu");
  await page.getByRole("menuitem", { name: "Copy text" }).hover();
  await page.getByRole("menuitem", { name: "Turn into Ticket" }).hover();
  const [menuBox, dots] = [(await menu.boundingBox())!, (await report.getByRole("button", { name: "Message options" }).boundingBox())!];
  const gap = Math.min(Math.abs(menuBox.y - (dots.y + dots.height)), Math.abs(dots.y - (menuBox.y + menuBox.height)));
  expect(gap, "the menu sits just below or above its ⋯").toBeLessThan(16);
  expect(Math.abs(menuBox.x + menuBox.width - (dots.x + dots.width)), "aligned to its ⋯").toBeLessThan(16);
  await page.getByRole("menuitem", { name: "Turn into Ticket" }).click();
  const form = page.getByTestId("comm-ticket-form");
  await expect(form.getByLabel("Ticket title")).toHaveValue(/^The checkout button is broken on mobile/);
  await form.getByLabel("Ticket title").fill("Fix the mobile checkout button");
  await expect(form.getByLabel("Project")).toHaveValue(/[0-9a-f-]{36}/);
  await form.getByLabel("Priority").selectOption("high");
  await expect(form.getByLabel("Post the ticket status on the message so the client can follow it")).toBeChecked();
  await expect(form.getByLabel("Attach the message's files and thread")).toBeChecked();
  await shot(page, "01-ticket-modal-1440");
  await form.getByRole("button", { name: "Create Ticket & Link to Chat" }).click();
  await expect(form).toHaveCount(0);
  // The card comes back with the action (no wait for a reload), with a confirmation.
  await expect(page.getByText("#TK-1001 created and linked to the message.")).toBeVisible();
  const card = report.getByTestId("comm-ticket-card");
  await expect(card).toContainText("#TK-1001");
  await expect(card).toContainText("Fix the mobile checkout button");
  await expect(card).toContainText("High");
  const [task] = await db<{ name: string; notes: string }[]>`select pt.name, tt.notes from project_tasks pt join team_tasks tt on tt.project_task_id = pt.id where pt.sub_account_id = ${subAccountId}`;
  expect(task).toMatchObject({ name: "#TK-1001 Fix the mobile checkout button" });
  expect(task!.notes).toContain("The checkout button is broken on mobile");

  // The team moves it along from the card; the client sees the status on their message.
  await card.getByLabel("Status of #TK-1001").selectOption("in_progress");
  // It shows the new status straight away (it used to flip back to Open for a few seconds), then confirms.
  await expect(card.getByLabel("Status of #TK-1001")).toHaveValue("in_progress", { timeout: 500 });
  await expect(page.getByText("#TK-1001 is in progress.")).toBeVisible();
  await expect.poll(async () => (await db<{ status: string }[]>`select status from comm_tickets where sub_account_id = ${subAccountId}`)[0]?.status).toBe("in_progress");
  await tina.reload();
  const tinaCard = tinaList.locator("article", { hasText: "The checkout button is broken" }).getByTestId("comm-ticket-card");
  await expect(tinaCard).toContainText("#TK-1001");
  await expect(tinaCard).toContainText("In progress");
  await expect(tinaCard.getByRole("combobox")).toHaveCount(0);
  await shot(tina, "02-client-sees-ticket-1440");

  // ── Tickets tab: the ticket list, and "View chat message" jumps to the message ──
  await page.getByRole("navigation", { name: "Client" }).getByRole("link", { name: "Tickets" }).click();
  await page.waitForURL(/tab=tickets/);
  const tickets = page.getByTestId("comm-client-tickets");
  await expect(tickets).toContainText("#TK-1001");
  await expect(tickets).toContainText("Website rebuild");
  await expect(tickets).toContainText("High");
  await expect(tickets.getByLabel("Status of #TK-1001")).toHaveValue("in_progress");
  await shot(page, "03-tickets-tab-1440");
  await tickets.getByRole("link", { name: "View chat message" }).click();
  await expect(page).toHaveURL(/tab=|chat\?c=/);
  await expect(list.locator("article", { hasText: "The checkout button is broken" })).toBeInViewport();
  await expect(page).not.toHaveURL(/[?&]m=/);

  // ── Schedule Meeting (no calendar connected: the card offers Add to calendar and the .ics) ──
  await page.getByRole("button", { name: "Schedule Meeting" }).click();
  const meet = page.getByTestId("comm-meeting-form");
  await meet.getByLabel("Meeting title").fill("Kick-off call");
  await meet.getByLabel("Date").fill("2030-03-04");
  await meet.getByLabel("Start time").fill("15:30");
  await meet.getByLabel("Duration").selectOption("45");
  await expect(page.getByRole("dialog", { name: "Schedule Meeting" })).toContainText("Times are in Asia/Kolkata (IST)");
  await expect(meet.getByLabel("Tina Client")).toBeChecked();
  await expect(meet.getByLabel("Auto-generate Google Meet link")).toBeChecked();
  await meet.getByLabel(/Notes/).fill("Agenda: launch plan");
  await shot(page, "04-meeting-modal-1440");
  await meet.getByRole("button", { name: "Send Invites & Post in Chat" }).click();
  await expect(meet).toHaveCount(0);
  await expect(page.getByText("Meeting posted. Sending the invites…")).toBeVisible();
  const meetingCard = list.getByTestId("comm-meeting-card");
  // The invites go after the reply; without a calendar the card then says so (the row's update pings the chat).
  await expect(meetingCard).toContainText("No invites emailed: connect your calendar", { timeout: 15_000 });
  await expect(meetingCard).toContainText("Kick-off call");
  await expect(meetingCard).toContainText(/4 Mar,? 2030/);
  await expect(meetingCard).toContainText(/3:30 pm – 4:15 pm IST/);
  await expect(meetingCard).toContainText("2 guests");
  await meetingCard.getByRole("button", { name: "Add to calendar" }).click();
  const icsHref = await page.getByRole("menuitem", { name: /Download \.ics/ }).getAttribute("href");
  await expect(page.getByRole("menuitem", { name: "Google Calendar" })).toHaveAttribute("href", /calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);
  await page.keyboard.press("Escape");
  const ics = await page.request.get(icsHref!);
  expect(ics.headers()["content-type"]).toContain("text/calendar");
  const text = await ics.text();
  expect(text).toContain("SUMMARY:Kick-off call");
  expect(text).toContain("DTSTART:20300304T100000Z");
  await shot(page, "05-meeting-card-1440");

  // The client sees the meeting card and can download it too.
  await tina.reload();
  const tinaMeeting = tinaList.getByTestId("comm-meeting-card");
  await expect(tinaMeeting).toContainText("Kick-off call");
  expect((await tina.request.get(icsHref!)).status()).toBe(200);

  // ── Phone width: long links wrap, the header ⋯ and Schedule Meeting stay on screen ──
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  await expect(list.getByText(/The checkout button is broken/)).toBeVisible();
  await noSideScroll(page);
  await expect(page.getByRole("button", { name: "More", exact: true })).toBeInViewport();
  await expect(page.getByRole("button", { name: "Schedule Meeting" })).toBeInViewport();
  await shot(page, "06-agency-chat-390");
  // All five client tabs fit (Tickets on screen), and the ticket list wraps without side-scrolling.
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}&tab=tickets`);
  const clientTabs = page.getByRole("navigation", { name: "Client" });
  await expect(clientTabs.getByRole("link", { name: "Tickets" })).toHaveAttribute("aria-current", "page");
  await expect(clientTabs.getByRole("link", { name: "Tickets" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("comm-client-tickets").getByRole("link", { name: "View chat message" })).toBeInViewport();
  await noSideScroll(page);
  await shot(page, "06b-agency-tickets-390");

  // A phone (touch, no hover): a long press opens what the ⋯ menu has (docs/COMM-HUB.md "On a phone").
  const phone = await browser.newContext({ storageState: await ctx.storageState(), viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: "Asia/Kolkata" });
  const tinaPhone = await phone.newPage();
  await tinaPhone.goto(`/s/${subAccountId}/team-chat`);
  const phoneMsg = tinaPhone.getByTestId("comm-messages").locator("article", { hasText: "The checkout button is broken" });
  await expect(phoneMsg.locator("[data-comm-actions]")).toBeHidden();
  await longPress(phoneMsg.getByText("The checkout button is broken"));
  await expect(tinaPhone.getByRole("menu", { name: "Message actions" }).getByRole("menuitem", { name: "Copy text" })).toBeVisible();
  await tinaPhone.keyboard.press("Escape");
  await expect(phoneMsg.getByTestId("comm-ticket-card")).toBeVisible();
  await noSideScroll(tinaPhone);
  await shot(tinaPhone, "07-client-phone-390");
  await phone.close();
  await ctx.close();
});
