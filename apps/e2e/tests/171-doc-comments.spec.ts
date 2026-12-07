import { expect, test, type Page } from "@playwright/test";
import { db, inviteTeammate, newWorkspace } from "./helpers";

// Doc comments, Google Docs style (docs/DOCS.md "Comments"): select text and comment (the text is highlighted and the
// highlight follows edits), @mention a teammate (alerted), reply, resolve and reopen, comment on the whole doc, edit,
// delete (the highlight goes too), and turn comments off.
const stored = async (docId: string) => (await db<{ html: string; edited_at: Date }[]>`select html, edited_at from docs where id = ${docId}`)[0]!;

/** Selects a word or phrase in the editor by finding its text. */
async function select(page: Page, text: string) {
  await page.evaluate((t) => {
    const root = document.querySelector(".ProseMirror")!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf(t);
      if (i === -1) continue;
      const range = document.createRange();
      range.setStart(n, i);
      range.setEnd(n, i + t.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    throw new Error(`"${t}" isn't in the doc`);
  }, text);
}

test("Doc comments: on selected text with a mention, reply, resolve, reopen, whole-doc comment, edit, delete, comments off", async ({ page, browser }) => {
  const { subAccountId: sub } = await newWorkspace(page, "Doccomments");
  const mateEmail = await inviteTeammate(page, browser, sub, "Meera Shah");
  await db`update sub_account_members set modules = array_append(modules, 'docs') where sub_account_id = ${sub} and user_id = (select id from profiles where email = ${mateEmail})`;

  await page.goto(`/s/${sub}/docs`);
  await page.getByRole("button", { name: "New doc" }).first().click();
  await page.waitForURL(new RegExp(`/s/${sub}/docs/[0-9a-f-]{36}$`));
  const docId = page.url().split("/").pop()!;
  await page.getByLabel("Title").fill("Sales page");
  const body = page.locator(".ProseMirror");
  await body.click();
  await page.keyboard.type("Join the Calm Kids course for 699 rupees.");
  await expect.poll(async () => (await stored(docId)).html).toBe("<p>Join the Calm Kids course for 699 rupees.</p>");
  const editedAt = (await stored(docId)).edited_at.getTime();

  // Select text: the floating Comment button opens a draft in the panel; "@Mee" suggests the teammate.
  await select(page, "699 rupees");
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Comments" });
  await expect(panel.locator("blockquote").first()).toHaveText("699 rupees");
  const box = panel.getByLabel("New comment");
  await box.pressSequentially("Should this be ₹999, @Mee");
  await panel.getByRole("option", { name: "Meera Shah" }).click();
  await expect(box).toHaveValue("Should this be ₹999, @Meera Shah ");
  await panel.getByRole("button", { name: "Comment", exact: true }).click();
  const thread = panel.getByTestId("comment-thread").first();
  await expect(thread).toContainText("Should this be ₹999, @Meera Shah");

  // The text is highlighted in the doc and saved with it, which isn't an edit.
  const [{ id: threadId }] = await db<{ id: string }[]>`select id from doc_comments where doc_id = ${docId}`;
  await expect(body.locator(`span[data-comment="${threadId}"]`)).toHaveText("699 rupees");
  await expect.poll(async () => (await stored(docId)).html).toBe(`<p>Join the Calm Kids course for <span data-comment="${threadId}">699 rupees</span>.</p>`);
  expect((await stored(docId)).edited_at.getTime()).toBe(editedAt);
  // Meera is alerted (in the app and by email, through team notifications).
  const [alert] = await db<{ kind: string; title: string; link: string }[]>`select kind, title, link from team_notifications where user_id = (select id from profiles where email = ${mateEmail})`;
  expect(alert).toEqual({ kind: "doc_mention", title: "Doccomments Owner mentioned you in a comment", link: `/s/${sub}/docs/${docId}?comment=${threadId}#comment-${threadId}` });

  // Typing before the highlight moves it with the text.
  await body.locator("p").first().click({ position: { x: 2, y: 8 } });
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.type("Today: ");
  await expect.poll(async () => (await stored(docId)).html).toBe(`<p>Today: Join the Calm Kids course for <span data-comment="${threadId}">699 rupees</span>.</p>`);

  // Reply, resolve (moves to Resolved), reopen.
  await thread.click();
  await thread.getByLabel("Reply").fill("Keep 699 for launch week");
  await thread.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(thread).toContainText("Keep 699 for launch week");
  await thread.getByRole("button", { name: "Resolve" }).click();
  await expect(panel.getByRole("tab", { name: "Resolved (1)" })).toBeVisible();
  await panel.getByRole("tab", { name: "Resolved (1)" }).click();
  await expect(panel.getByTestId("comment-thread")).toContainText("Resolved by Doccomments Owner");
  await panel.getByRole("button", { name: "Reopen" }).click();
  await panel.getByRole("tab", { name: /^Open/ }).click();
  await expect(panel.getByTestId("comment-thread")).toHaveCount(1);

  // A comment on the whole doc, then edited.
  await panel.getByLabel("Comment on the whole doc").fill("Add a guarantee section");
  await panel.getByRole("button", { name: "Comment", exact: true }).click();
  const whole = panel.getByTestId("comment-thread").nth(1);
  await expect(whole).toContainText("On the whole doc");
  await whole.getByRole("button", { name: "Comment actions" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await whole.getByLabel("Edit comment").fill("Add a 7-day guarantee section");
  await whole.getByRole("button", { name: "Save" }).click();
  await expect(whole).toContainText("Add a 7-day guarantee section");
  await expect(whole).toContainText("edited");

  // After a reload: the highlight and threads are there; clicking the highlighted text opens its thread.
  await page.reload();
  await expect(body.locator(`span[data-comment="${threadId}"]`)).toHaveText("699 rupees");
  await expect(panel.getByTestId("comment-thread")).toHaveCount(2);
  await body.locator(`span[data-comment="${threadId}"]`).click();
  await expect(panel.locator(`#comment-${threadId}`)).toHaveClass(/border-amber-400/);

  // Deleting the thread removes its highlight from the doc.
  page.once("dialog", (d) => void d.accept());
  await panel.locator(`#comment-${threadId}`).getByRole("button", { name: "Comment actions" }).first().click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(panel.getByTestId("comment-thread")).toHaveCount(1);
  await expect.poll(async () => (await stored(docId)).html).toBe("<p>Today: Join the Calm Kids course for 699 rupees.</p>");
  await expect(body.locator("span[data-comment]")).toHaveCount(0);

  // Comments off: no new comments; the one there stays.
  await panel.getByLabel("Allow comments").uncheck();
  await expect(panel.getByText("Comments are turned off for this doc.")).toBeVisible();
  await expect(panel.getByLabel("Comment on the whole doc")).toHaveCount(0);
  await expect(panel.getByTestId("comment-thread")).toHaveCount(1);
});
