import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { db, setPortalTheme } from "./helpers";
import { member, seedMessages } from "./messages-helpers";

// Community Phase 3, Messages (docs/COMMUNITY.md "Messages"), groups and files: the team decides who can start group
// chats; a member starts a group with a name and two others; messages, "Seen by N"; a photo (re-encoded to WebP, opened
// in the lightbox) and a PDF (a card that downloads), served only to the group's members; deleting a message removes its
// files; an admin renames the group; a member leaves (the others see it) and can no longer open it.
const SHOTS = process.env.PORTAL_SHOTS ?? "test-results/community-messages";

// A 480×320 PNG (four stripes) and a one-page PDF.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAeAAAAFACAMAAABTFl9JAAAADFBMVEUqnY/0omHnb1HpxGoLgQ2kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAABrElEQVR42u3RsREAIAwDsUD235kVKFz5pBH+Z6k2EhiMwRiMwRiMwRhsMAZjMAZjMAZjsMEYjMEYjMEYjMEYbDAGYzAGYzAGY7DBGIzBGIzBGIzBBmMwBmMwBmMwBmOwwRiMwRiMwRiMwQZjMAZjMAZjMAYbjMEYjMEYjMEYjMEGYzAGYzAGYzAGG4zBGIzBGExs8KGawQZjMAZjMAZjMAYbjMEYjMEYjMEYbDAGYzAGYzAGYzAGG4zBGIzBGIzBGGwwBmMwBmMwBmOwwRiMwRiMwRiMwRhsMAZjMAZjMAZjsMEYjMEYjMEYjMEGS2AwBmMwBmMwBmOwwRiMwRiMwRiMwQZjMAZjMAaTG3ypZrDBGIzBGIzBGIzBBmMwBmMwBmMwBhuMwRiMwRiMwRiMwQZjMAZjMAZjMAYbjMEYjMEYjMEYbDAGYzAGYzAGYzAGG4zBGIzBGIzBGGwwBmMwBmMwBmOwwRIYjMEYjMEYjMEYbDAGYzAGYzAGY7DBGIzBGIzB5AYDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8OUB796ELpkan/cAAAAASUVORK5CYII=", "base64");
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000052 00000 n \n0000000101 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n164\n%%EOF\n",
);

test("messages: groups with photos and files, Seen by N, rename, delete and leave; the team sets who can start groups", async ({ page, browser }) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  const { subAccountId, members } = await seedMessages(page, ["Neha Kapoor", "Ravi Sharma", "Asha Menon", "Kabir Rao"]);
  const [neha, ravi, asha] = members as [(typeof members)[0], (typeof members)[0], (typeof members)[0]];
  const base = `/learn/${subAccountId}`;

  // Only the team: members see why they can't start one.
  const card = page.locator("#member-chat");
  await card.getByLabel("Who can start group chats").selectOption("team");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Members can message each other.")).toBeVisible();
  const a = await member(browser, subAccountId, neha.email);
  await a.goto(`${base}/messages/new`);
  await expect(a.getByText("Only the team can start group chats here.")).toBeVisible();
  await page.reload();
  await card.getByLabel("Who can start group chats").selectOption("everyone");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Members can message each other.").last()).toBeVisible();

  // Neha starts "Speaking Club" with Ravi and Asha.
  await a.goto(`${base}/messages/new`);
  await a.getByRole("button", { name: "New group" }).click();
  await a.locator("[data-group-title]").fill("Speaking Club");
  const create = a.getByRole("button", { name: "Start group" });
  await expect(create).toBeDisabled();
  for (const who of ["Ravi S", "Asha M"]) await a.locator(`[data-person="${who}"]`).click();
  await create.click();
  await a.waitForURL(/\/messages\/[0-9a-f-]{36}$/);
  const groupId = a.url().split("/").pop()!;
  const threadA = a.locator('[data-thread="Speaking Club"]');
  await expect(threadA.locator('[data-message="system"]')).toContainText("started the group");
  await expect(threadA.locator("[data-presence]")).toHaveText("3 members");
  await a.getByRole("textbox", { name: "Message" }).fill("Welcome! Tonight's topic: your favourite book.");
  await a.getByRole("textbox", { name: "Message" }).press("Enter");
  await expect(threadA.locator('[data-message="mine"]')).toContainText("favourite book");

  // Ravi sees it in the list (Groups filter), opens it: Neha sees "Seen by 1". He sends a photo and a PDF.
  const b = await member(browser, subAccountId, ravi.email);
  await b.goto(`${base}/messages`);
  await b.getByRole("button", { name: "Groups", exact: true }).click();
  const rowB = b.locator('[data-thread-row="Speaking Club"]');
  await expect(rowB).toContainText("Neha: Welcome!");
  await expect(rowB.getByLabel("1 unread")).toBeVisible();
  await rowB.getByRole("link").click();
  const threadB = b.locator('[data-thread="Speaking Club"]');
  await expect(threadB.locator('[data-message="theirs"]')).toContainText("favourite book");
  await expect(threadA.locator("[data-seen]")).toHaveText(/Seen by 1/, { timeout: 20_000 });
  await b.locator("[data-message-file-input]").setInputFiles([
    { name: "bookshelf.png", mimeType: "image/png", buffer: PNG },
    { name: "Reading list.pdf", mimeType: "application/pdf", buffer: PDF },
  ]);
  await expect(b.locator('[data-picked="bookshelf.png"]')).toBeVisible();
  await b.getByRole("textbox", { name: "Message" }).fill("My shelf and the reading list");
  await b.getByRole("button", { name: "Send" }).click();
  const sent = threadB.locator('[data-message="mine"]').last();
  await expect(sent.locator("[data-message-photo]")).toBeVisible({ timeout: 20_000 });
  await expect(sent.locator('[data-message-file="Reading list.pdf"]')).toBeVisible();
  // The photo was stored again as WebP, both under Ravi's own folder.
  const files = await db<{ kind: string; storage_key: string; mime: string }[]>`select a.kind, a.storage_key, a.mime from member_message_attachments a where a.thread_id = ${groupId} order by a.kind`;
  expect(files.map((f) => [f.kind, f.mime])).toEqual([
    ["file", "application/pdf"],
    ["image", "image/webp"],
  ]);
  for (const f of files) expect(f.storage_key.startsWith(`${subAccountId}/${ravi.id}/`)).toBe(true);

  // Neha sees them without reloading; the photo opens in the lightbox; the file link is for members only.
  const got = threadA.locator('[data-message="theirs"]').last();
  await expect(got.locator("[data-message-photo]")).toBeVisible({ timeout: 20_000 });
  expect(await got.locator("[data-message-photo]").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  await got.getByRole("button", { name: /Open photo/ }).click();
  await expect(a.locator("[data-lightbox]")).toBeVisible();
  await a.keyboard.press("Escape");
  await expect(a.locator("[data-lightbox]")).toHaveCount(0);
  const fileHref = await got.locator('[data-message-file="Reading list.pdf"]').getAttribute("href");
  expect((await a.request.get(fileHref!, { maxRedirects: 0 })).status()).toBe(302);
  // Kabir isn't in the group: the same link is not found for him.
  const k = await member(browser, subAccountId, members[3]!.email);
  expect((await k.request.get(fileHref!, { maxRedirects: 0 })).status()).toBe(404);
  await k.goto(`${base}/messages/${groupId}`);
  await expect(k.locator("[data-thread-missing]")).toBeVisible();

  // Screenshots of a group with files, in both presets. (Asha's one page is reused: sign-in links are rate limited.)
  const c = await member(browser, subAccountId, asha.email, { width: 390, height: 844 });
  for (const preset of ["warm-beige", "futuristic-dark"] as const) {
    await setPortalTheme(subAccountId, preset);
    await a.goto(`${base}/messages/${groupId}`);
    await expect(a.locator('[data-thread="Speaking Club"] [data-message-photo]').first()).toBeVisible();
    await a.screenshot({ path: `${SHOTS}/1440-${preset}-group.png` });
    await a.getByRole("button", { name: "Conversation info" }).click();
    await a.screenshot({ path: `${SHOTS}/1440-${preset}-group-info.png` });
    await a.getByRole("button", { name: "Close info" }).click();
    const phone = c;
    await phone.goto(`${base}/messages/${groupId}`);
    await expect(phone.locator('[data-thread="Speaking Club"]')).toBeVisible();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await phone.screenshot({ path: `${SHOTS}/390-${preset}-group.png` });
    await phone.goto(`${base}/messages/new`);
    await phone.getByRole("button", { name: "New group" }).click();
    await phone.screenshot({ path: `${SHOTS}/390-${preset}-new-group.png` });
  }
  await setPortalTheme(subAccountId, null);

  // Ravi deletes his message: "Message deleted" for everyone, and its files are gone.
  const mine = threadB.locator('[data-message="mine"]').last();
  await mine.hover();
  await mine.getByRole("button", { name: "Message options" }).click();
  b.once("dialog", (d) => d.accept());
  await b.getByRole("menuitem", { name: "Delete" }).click();
  await expect(threadB.locator('[data-message="mine"]').last()).toContainText("Message deleted");
  await expect(threadA.locator('[data-message="theirs"]').last()).toContainText("Message deleted", { timeout: 20_000 });
  const [{ n: left }] = await db<[{ n: number }]>`select count(*)::int as n from member_message_attachments where thread_id = ${groupId}`;
  expect(left).toBe(0);

  // The owner renames the group.
  await a.getByRole("button", { name: "Conversation info" }).click();
  await a.locator("[data-group-name]").fill("Speaking Club (Tue)");
  await a.locator("[data-thread-info]").getByRole("button", { name: "Save" }).click();
  await expect(a.getByText("Group renamed.")).toBeVisible();
  await a.getByRole("button", { name: "Close info" }).click();

  // Asha leaves; the others see it, and she can't open it any more.
  await c.setViewportSize({ width: 1440, height: 900 });
  await c.goto(`${base}/messages/${groupId}`);
  await c.getByRole("button", { name: "Conversation info" }).click();
  c.once("dialog", (d) => d.accept());
  await c.locator("[data-leave]").click();
  await c.waitForURL(/\/messages$/);
  await expect(c.locator('[data-thread-row^="Speaking Club"]')).toHaveCount(0);
  await c.goto(`${base}/messages/${groupId}`);
  await expect(c.locator("[data-thread-missing]")).toBeVisible();
  await expect(a.locator('[data-thread="Speaking Club (Tue)"] [data-message="system"]').last()).toContainText("left", { timeout: 20_000 });
  await expect(a.locator('[data-thread="Speaking Club (Tue)"] [data-presence]')).toHaveText("2 members");
});
