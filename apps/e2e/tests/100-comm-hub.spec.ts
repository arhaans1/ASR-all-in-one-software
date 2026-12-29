import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, signInAdded, unique, uniquePhone } from "./helpers";

// Communication Hub Phase A (docs/COMM-HUB.md): the agency's Client Hub and the client's Team Chat, at desktop (1440)
// and phone (390) width. Screenshots go to test-results/comm-hub/.
const SHOTS = join(process.cwd(), "test-results", "comm-hub");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });

// A 2×2 PNG (the chat checks files by their bytes).
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64");

const noSideScroll = async (p: Page) => expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await p.evaluate(() => window.innerWidth));

test("Client Hub: topics, threads, moves the client never sees, chat files saved to the Library, the client's Team Chat, and phone width", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { agencyId, subAccountId } = await newWorkspace(page, "Relay");

  // A person on the client's own team.
  const email = `${unique("cara")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Add user" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Add to team" }).click();
  await expect(inv).toBeHidden();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const cara = await ctx.newPage();
  await signInAdded(cara, "Cara Client", email);
  await cara.waitForURL(new RegExp(`/s/${subAccountId}`));

  // ── Agency: the client's chat in the Client Hub ──
  await page.goto(`/agency/${agencyId}/chat`);
  await expect(page.getByRole("heading", { name: "Client Hub" })).toBeVisible();
  const clientRow = page.getByRole("region", { name: "Client accounts" }).getByRole("link", { name: /Relay Clinic/ });
  await clientRow.click();
  await expect(page.getByRole("heading", { name: "Relay Clinic" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Client" }).getByRole("link")).toHaveText(["Chat", "Projects & Tasks", "Library", "Calls", "Tickets", "Meetings"]);
  await expect(page.locator('[data-comm-slot="header-actions"]')).toHaveCount(1);
  const general = page.getByRole("textbox", { name: "Message #General" });
  await general.fill("Welcome! Share anything with us here.");
  await general.press("Enter");
  const list = page.getByTestId("comm-messages");
  await expect(list.getByText("Welcome! Share anything with us here.")).toBeVisible();
  await expect(general).toHaveValue("");

  // Shift+Enter is a new line, not send.
  await general.fill("Line one");
  await general.press("Shift+Enter");
  await general.pressSequentially("line two");
  await expect(general).toHaveValue("Line one\nline two");
  await general.fill("");

  // With the @ list open, Enter picks the person and sends nothing: with a mouse, and on a phone (where Enter is otherwise a new line).
  const touchCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  const touch = await touchCtx.newPage();
  await touch.goto(page.url());
  for (const p of [page, touch]) {
    const box = p.getByRole("textbox", { name: "Message #General" });
    await box.click();
    await box.pressSequentially("@Car");
    await expect(p.getByRole("listbox", { name: "Mention someone" })).toBeVisible();
    await box.press("Enter");
    await expect(box).toHaveValue(/^@Cara[ _]?Client $/);
    await box.fill("");
  }
  await touchCtx.close();

  // A topic, and a file in it (saved to the client's Library under Chat Uploads / # Ads).
  await page.getByRole("button", { name: "New topic" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Ads");
  await page.getByRole("dialog").getByRole("button", { name: "Add topic" }).click();
  const ads = page.getByRole("textbox", { name: "Message #Ads" });
  await expect(ads).toBeVisible();
  await page.locator('input[type="file"]').first().setInputFiles({ name: "creative.png", mimeType: "image/png", buffer: PNG });
  await expect(page.getByRole("list", { name: "Files to send" })).toContainText("creative.png");
  await ads.fill("First ad creative");
  await ads.press("Enter");
  await expect(list.getByText("First ad creative")).toBeVisible();
  await expect(list.getByRole("img", { name: "creative.png" })).toBeVisible();
  const asset = await db`select m.name, f.name as folder, p.name as parent from media_assets m join media_folders f on f.id = m.folder_id left join media_folders p on p.id = f.parent_id where m.sub_account_id = ${subAccountId}`;
  expect(asset).toEqual([expect.objectContaining({ name: "creative.png", folder: "# Ads", parent: "Chat Uploads" })]);
  await shot(page, "01-agency-client-chat-1440");

  // CSV, TXT, ZIP and MP3 files: the MP3 plays in the chat, the others are chips that download; all in the Library too.
  // An empty ZIP, and one silent MP3 frame. The CSV comes with the type Windows gives it.
  const zip = Buffer.concat([Buffer.from("PK\x05\x06", "latin1"), Buffer.alloc(18)]);
  const mp3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(413)]);
  await page.locator('input[type="file"]').first().setInputFiles([
    { name: "leads.csv", mimeType: "application/vnd.ms-excel", buffer: Buffer.from("name,phone\nAsha,98765\n") },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Call Asha on Friday") },
    { name: "assets.zip", mimeType: "application/x-zip-compressed", buffer: zip },
    { name: "jingle.mp3", mimeType: "audio/mpeg", buffer: mp3 },
    { name: "setup.exe", mimeType: "application/x-msdownload", buffer: Buffer.from("MZ") },
  ]);
  await expect(page.getByRole("list", { name: "Files to send" }).getByRole("listitem")).toHaveCount(4);
  await expect(page.locator("[data-chat-composer]").getByRole("alert")).toContainText("CSV, TXT or ZIP");
  await ads.fill("Leads, notes, assets and the jingle");
  await ads.press("Enter");
  const filesMessage = list.locator("article", { hasText: "Leads, notes, assets and the jingle" });
  await expect(filesMessage.locator("[data-comm-file]")).toHaveCount(3);
  await expect(filesMessage.locator("audio")).toHaveAttribute("aria-label", "jingle.mp3");
  await expect(filesMessage.getByRole("link", { name: "Download jingle.mp3" })).toBeVisible();
  for (const [name, text] of [["leads.csv", "Asha,98765"], ["notes.txt", "Call Asha on Friday"]] as const) {
    const href = (await filesMessage.getByRole("link", { name: new RegExp(name) }).getAttribute("href"))!;
    expect(await (await page.request.get(href)).text()).toContain(text);
    // A download even without ?download=1: never opened in place.
    const res = await page.request.get(href.replace("?download=1", ""), { maxRedirects: 0 });
    expect(new URL(res.headers().location!, page.url()).searchParams.get("download")).toBe(name);
  }
  const plain = await db`select m.name, m.mime, m.bucket, f.name as folder from media_assets m join media_folders f on f.id = m.folder_id where m.sub_account_id = ${subAccountId} and m.bucket = 'library' order by m.name`;
  expect(plain.map((r) => ({ ...r }))).toEqual([
    { name: "assets.zip", mime: "application/zip", bucket: "library", folder: "# Ads" },
    { name: "jingle.mp3", mime: "audio/mpeg", bucket: "library", folder: "# Ads" },
    { name: "leads.csv", mime: "text/csv", bucket: "library", folder: "# Ads" },
    { name: "notes.txt", mime: "text/plain", bucket: "library", folder: "# Ads" },
  ]);
  await shot(page, "01b-agency-plain-files-1440");

  // ── Client: Team Chat (sidebar badge, both topics, a thread reply) ──
  await cara.goto(`/s/${subAccountId}/dashboard`);
  const nav = cara.getByRole("link", { name: /Team Chat/ });
  await expect(nav).toContainText("3");
  await nav.click();
  await expect(cara.getByRole("heading", { name: "Team Chat" })).toBeVisible();
  const caraList = cara.getByTestId("comm-messages");
  await expect(caraList.getByText("Welcome! Share anything with us here.")).toBeVisible();
  await expect(cara.getByRole("navigation", { name: "Topics" }).getByRole("button", { name: /Ads/ })).toContainText("2");
  await expect(cara.getByRole("button", { name: "New topic" })).toHaveCount(0);
  const welcome = caraList.locator("article", { hasText: "Welcome! Share anything" });
  await welcome.hover();
  await welcome.getByRole("button", { name: "Reply in thread" }).click();
  const thread = cara.getByRole("complementary", { name: "Thread" });
  await thread.getByRole("textbox", { name: "Reply…" }).fill("Thanks! Here's our logo brief.");
  await thread.getByRole("textbox", { name: "Reply…" }).press("Enter");
  await expect(thread.getByText("Thanks! Here's our logo brief.")).toBeVisible();
  await shot(cara, "02-client-team-chat-thread-1440");

  // ── Agency: the reply count, and a move to #Ads that leaves a note for the team only ──
  await page.getByRole("navigation", { name: "Topics" }).getByRole("button", { name: /General/ }).click();
  const ownWelcome = list.locator("article", { hasText: "Welcome! Share anything" });
  await expect(ownWelcome.getByRole("button", { name: "1 reply" })).toBeVisible();
  await ownWelcome.hover();
  await ownWelcome.getByRole("button", { name: "Message options" }).click();
  await page.getByRole("menuitem", { name: "Move to another topic" }).click();
  await page.getByRole("dialog").getByLabel("#Ads").check();
  await page.getByRole("dialog").getByRole("button", { name: "Move" }).click();
  await expect(list.getByTestId("comm-moved")).toContainText("moved a message to");
  await expect(list.getByText("Welcome! Share anything with us here.")).toHaveCount(0);
  await shot(page, "03-agency-move-breadcrumb-1440");

  await cara.goto(`/s/${subAccountId}/team-chat`);
  await expect(cara.getByText("This is the start of #General.")).toBeVisible();
  await expect(cara.getByTestId("comm-moved")).toHaveCount(0);
  await cara.getByRole("navigation", { name: "Topics" }).getByRole("button", { name: /Ads/ }).click();
  await expect(caraList.getByText("Welcome! Share anything with us here.")).toBeVisible();
  await expect(caraList.getByText(/Moved from/)).toHaveCount(0);

  // The client can't open the agency's hub (internal chats stay internal).
  await cara.goto(`/agency/${agencyId}/chat`);
  await expect(cara.getByText("Internal Team")).toHaveCount(0);

  // ── Agency: Projects & Tasks, Tickets (its own tab, with the tickets slot) and Library tabs ──
  await page.getByRole("link", { name: "Projects & Tasks" }).click();
  await expect(page.locator('[data-comm-slot="tickets"]')).toHaveCount(0);
  await page.getByRole("navigation", { name: "Client" }).getByRole("link", { name: "Tickets" }).click();
  await page.waitForURL(/tab=tickets/);
  await expect(page.locator('[data-comm-slot="tickets"]')).toHaveCount(1);
  await expect(page.getByTestId("comm-client-tickets")).toContainText("No tickets yet");
  await page.getByRole("link", { name: "Library" }).click();
  await expect(page.getByText("Chat Uploads").first()).toBeVisible();
  await shot(page, "04-agency-library-tab-1440");

  // Search finds messages.
  await page.goto(`/agency/${agencyId}/chat`);
  await page.getByRole("searchbox").fill("logo brief");
  await expect(page.getByRole("region", { name: "Messages" })).toContainText("Thanks! Here's our logo brief.");

  // ── Phone width ──
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/agency/${agencyId}/chat`);
  await expect(clientRow).toBeVisible();
  await noSideScroll(page);
  await shot(page, "05-agency-rail-390");
  await clientRow.click();
  await expect(page.getByRole("heading", { name: "Relay Clinic" })).toBeVisible();
  await expect(clientRow).toBeHidden();
  await noSideScroll(page);
  await shot(page, "06-agency-chat-390");
  await page.getByRole("link", { name: "All chats" }).click();
  await expect(clientRow).toBeVisible();

  await cara.setViewportSize({ width: 390, height: 844 });
  await cara.goto(`/s/${subAccountId}/team-chat`);
  await expect(cara.getByRole("heading", { name: "Team Chat" })).toBeVisible();
  await noSideScroll(cara);
  await shot(cara, "07-client-team-chat-390");
  await ctx.close();
});
