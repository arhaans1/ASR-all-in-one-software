import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

test("Project Studio: a draft sent for review (emailed, password link), a guest comments and asks for changes, the team sends a new version and approves it, links turn off", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Studio");
  await page.goto(`/s/${subAccountId}/project-studio`);
  await expect(page.getByRole("heading", { name: "Project Studio" })).toBeVisible();

  // A draft.
  await page.getByRole("button", { name: "New draft" }).first().click();
  await page.getByRole("dialog").getByLabel("Title").fill("Landing page copy");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/project-studio\/[0-9a-f-]{36}/);
  const itemUrl = page.url();
  await page.getByLabel("Content").fill("Glow in 30 days\n\nA simple routine for brighter teeth.");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await expect(page.getByText("Not sent for review yet.")).toBeVisible();

  // Send it: emailed to a reviewer, with a password on the no-login link.
  const reviewer = `${unique("asha")}@e2e.test`;
  const before = (await sentTo("resend")).length;
  await page.getByRole("button", { name: "Send for review" }).click();
  const send = page.getByRole("dialog");
  await send.getByLabel("Message").fill("Please check the headline.");
  await send.getByLabel("Email reviewers").fill(reviewer);
  await send.getByLabel("Password for the no-login link").fill("open-sesame");
  await send.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Sent to 1 reviewer(s).")).toBeVisible();
  const guestUrl = (await page.locator("p.break-all").first().textContent())!.match(/https?:\/\/\S+\/review\/[0-9a-f]{64}/)![0];
  await expect(page.getByText("Please check the headline.")).toBeVisible();
  await expect(page.getByText("In review", { exact: true })).toBeVisible();
  await expect(page.getByText(/Works until .* · password/)).toBeVisible();
  const mail = await eventually(async () => (await sentTo("resend")).slice(before).map((r) => JSON.stringify(r.body)).find((m) => m.includes(reviewer)), "the review email");
  expect(mail).toContain("Landing page copy");

  // The guest: wrong password, then the right one.
  const ctx = await browser.newContext();
  const guest = await ctx.newPage();
  await guest.goto(new URL(guestUrl).pathname);
  await expect(guest.getByRole("heading", { name: "This review is password-protected" })).toBeVisible();
  await guest.getByLabel("Password").fill("wrong");
  await guest.getByRole("button", { name: "Open" }).click();
  await expect(guest.getByText("That password isn't right.")).toBeVisible();
  await guest.getByLabel("Password").fill("open-sesame");
  await guest.getByRole("button", { name: "Open" }).click();
  await expect(guest.getByRole("heading", { name: "Landing page copy" })).toBeVisible();
  await expect(guest.getByText("Glow in 30 days")).toBeVisible();

  // A name is needed; then a comment and "Request changes" with a note.
  await guest.getByRole("button", { name: "Approve" }).click();
  await expect(guest.getByText("Add your name first.")).toBeVisible();
  await guest.getByLabel("Your name").fill("Asha Rao");
  await guest.getByLabel("Comment").fill("Make the headline shorter.");
  await guest.getByRole("button", { name: "Comment" }).click();
  await expect(guest.getByText("Make the headline shorter.")).toBeVisible();
  await guest.getByLabel("Note (optional)").fill("Shorter headline, please.");
  await guest.getByRole("button", { name: "Request changes" }).click();
  await expect(guest.getByText("Sent back with your notes.")).toBeVisible();
  await expect(guest.getByText("Changes were requested.")).toBeVisible();
  await expect(guest.getByRole("button", { name: "Approve" })).toHaveCount(0);

  // The team sees the guest's decision and comment.
  await page.goto(itemUrl);
  await expect(page.getByText("Changes requested", { exact: true })).toBeVisible();
  await expect(page.getByText("Asha Rao (guest): Shorter headline, please.")).toBeVisible();
  await expect(page.getByText("Make the headline shorter.")).toBeVisible();

  // A new version, sent without a password; the team approves it in the app.
  await page.getByLabel("Content").fill("Glow fast\n\nA simple routine for brighter teeth.");
  await page.getByRole("button", { name: "Send for review" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Ready for review. Share the link below.")).toBeVisible();
  await expect(page.getByText("In review", { exact: true })).toBeVisible();
  await expect(page.getByText("Glow fast", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Approved.", { exact: true })).toBeVisible();
  await expect(page.getByText("Approved", { exact: true })).toBeVisible();
  await page.goto(`/s/${subAccountId}/project-studio`);
  await expect(page.getByRole("link", { name: /Landing page copy/ }).getByText("Approved")).toBeVisible();

  // The guest's old link now says what happened to that version; turning links off closes them.
  await guest.reload();
  await expect(guest.getByText("Changes were requested.")).toBeVisible();
  await page.goto(itemUrl);
  // Both versions' links are listed (the first version's still works until it expires), so both can be turned off.
  await expect(page.getByText(/Works until .* · password · earlier version/)).toBeVisible();
  const offButtons = page.getByRole("button", { name: "Turn off" });
  await expect(offButtons).toHaveCount(2);
  const n = 2;
  for (let i = 0; i < n; i++) {
    await offButtons.first().click();
    await expect(page.getByText("Link turned off.").first()).toBeVisible();
    await expect(offButtons).toHaveCount(n - i - 1);
  }
  await guest.reload();
  await expect(guest.getByText("This review link was turned off. Ask for a new one.")).toBeVisible();
  expect(await db`select 1 from review_links where sub_account_id = ${subAccountId} and revoked_at is null`).toHaveLength(0);
  await ctx.close();
});
