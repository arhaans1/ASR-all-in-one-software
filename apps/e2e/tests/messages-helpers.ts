import { expect, type Browser, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

/**
 * Messages' e2e setup (280-28x-community-messages-*): a client account with a published course, members enrolled in it
 * (so they're in the main community), and member chat turned on by the team in Settings → Member chat.
 */
export async function seedMessages(page: Page, people: string[]) {
  const { subAccountId } = await newWorkspace(page, "Messages");
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Spoken English");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const [s] = await db<{ agency_id: string }[]>`select agency_id from sub_accounts where id = ${subAccountId}`;
  const t = { agency_id: s!.agency_id, sub_account_id: subAccountId };
  const members: { id: string; email: string; name: string }[] = [];
  for (const name of people) {
    const [first, last] = name.split(" ");
    const email = `${unique(first!.toLowerCase())}@gmail.com`;
    const [c] = await db<{ id: string }[]>`insert into contacts ${db({ ...t, first_name: first!, last_name: last ?? null, email })} returning id`;
    await db`insert into course_enrollments ${db({ ...t, course_id: courseId, contact_id: c!.id })}`;
    members.push({ id: c!.id, email, name });
  }
  // The team turns member chat on (Courses & Community → Settings → Member chat).
  await page.goto(`/s/${subAccountId}/learning/settings`);
  const card = page.locator("#member-chat");
  await card.getByLabel(/Let members message each other/).check();
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Members can message each other.")).toBeVisible();
  return { subAccountId, members };
}

/** A member signed in to the portal in their own browser page. */
export async function member(browser: Browser, subAccountId: string, email: string, size = { width: 1440, height: 900 }) {
  const p = await browser.newPage({ viewport: size });
  await studentSignIn(p, subAccountId, email);
  return p;
}

