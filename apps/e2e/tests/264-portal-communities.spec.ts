import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

// Several communities (member portals) per client account (docs/MULTI-PORTAL.md): each has its own address, look,
// courses and members. A session is for one community: signing in to VIP doesn't open the main one, and someone who
// isn't a member of VIP gets a "no access yet" email instead of a sign-in link.
test("two communities in one account: own address, look, courses and sign-in", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Communities");
  const agencyId = (await db<{ agency_id: string }[]>`select agency_id from sub_accounts where id = ${subAccountId}`)[0]!.agency_id;

  // The main community: a published course with one member.
  const mainCourse = (await db<{ id: string }[]>`
    insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subAccountId}, 'Main basics', 'published') returning id`)[0]!.id;
  // VIP: a second community with its own name, a published course and its group.
  const vip = (await db<{ id: string }[]>`insert into portals (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'VIP') returning id`)[0]!.id;
  await db`insert into portal_settings (agency_id, sub_account_id, portal_id, portal_name) values (${agencyId}, ${subAccountId}, ${vip}, 'VIP Club')`;
  const vipCourse = (await db<{ id: string }[]>`
    insert into courses (agency_id, sub_account_id, portal_id, title, status) values (${agencyId}, ${subAccountId}, ${vip}, 'VIP masterclass', 'published') returning id`)[0]!.id;
  await db`update communities set status = 'published' where course_id = ${vipCourse}`;

  const vipEmail = `${unique("vee")}@gmail.com`;
  const mainEmail = `${unique("em")}@gmail.com`;
  const vipMember = (await db<{ id: string }[]>`
    insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Vee', ${vipEmail}) returning id`)[0]!.id;
  const mainMember = (await db<{ id: string }[]>`
    insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Em', ${mainEmail}) returning id`)[0]!.id;
  await db`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values
    (${agencyId}, ${subAccountId}, ${vipCourse}, ${vipMember}), (${agencyId}, ${subAccountId}, ${mainCourse}, ${mainMember})`;

  /** Asks for a sign-in link on a portal's sign-in page and answers the email that came. */
  const ask = async (path: string, email: string) => {
    const visitor = await browser.newPage();
    await visitor.goto(path);
    const before = (await sentTo("ses")).length;
    await visitor.getByRole("button", { name: "Send a sign-in link" }).click();
    await visitor.getByLabel("Email").fill(email);
    await visitor.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(visitor.getByText(/a sign-in link is on its way/)).toBeVisible();
    await visitor.close();
    return eventually(async () => (await sentTo("ses")).slice(before).map((r) => JSON.stringify(r.body).replace(/\\\//g, "/")).find((m) => m.includes(email)), `the email to ${email}`);
  };

  // VIP's own sign-in page, with its own name.
  const signedOut = await browser.newPage();
  await signedOut.goto(`/learn/${vip}`);
  await expect(signedOut.getByRole("heading", { name: "Sign in to VIP Club" })).toBeVisible();
  await signedOut.close();

  // A member of the main community only: no link to VIP, a "no access yet" email.
  const noAccess = await ask(`/learn/${vip}`, mainEmail);
  expect(noAccess).toContain("You don't have access to VIP Club yet");
  expect(noAccess).not.toMatch(/\/access\//);

  // VIP's member: the link is VIP's.
  const vipMail = await ask(`/learn/${vip}`, vipEmail);
  const link = new RegExp(`https?:[^"\\s]*?/learn/${vip}/access/[A-Za-z0-9._~-]+`).exec(vipMail)?.[0];
  expect(link, "a sign-in link to VIP").toBeTruthy();

  // Signed in to VIP: VIP's course, links stay on VIP's address, nothing of the main community.
  const ctx = await browser.newContext();
  const member = await ctx.newPage();
  await member.goto(new URL(link!).pathname);
  await member.waitForURL((u) => u.pathname === `/learn/${vip}`);
  await expect(member.getByRole("link", { name: "Courses", exact: true }).filter({ visible: true }).first()).toHaveAttribute("href", `/learn/${vip}/learning`);
  await member.goto(`/learn/${vip}/learning`);
  await expect(member.getByRole("link", { name: /VIP masterclass/ }).first()).toBeVisible();
  await expect(member.getByText("Main basics")).toHaveCount(0);
  await member.locator("#portal-main").getByRole("link", { name: /VIP masterclass/ }).first().click();
  await member.waitForURL((u) => u.pathname === `/learn/${vip}/c/${vipCourse}`);
  // The main community's course isn't here (the page streams behind its loading screen, so the status stays 200).
  await member.goto(`/learn/${vip}/c/${mainCourse}`);
  await expect(member.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(member.getByText("Main basics")).toHaveCount(0);

  // The same browser on the main community: not signed in there.
  await member.goto(`/learn/${subAccountId}`);
  await expect(member.getByLabel("Email")).toBeVisible();
  await expect(member.getByRole("button", { name: "Email me a code" })).toBeVisible();
  await ctx.close();

  // The main community's member signs in there and sees only its course.
  const mainMail = await ask(`/learn/${subAccountId}`, mainEmail);
  const mainLink = new RegExp(`https?:[^"\\s]*?/learn/${subAccountId}/access/[A-Za-z0-9._~-]+`).exec(mainMail)?.[0];
  expect(mainLink, "a sign-in link to the main community").toBeTruthy();
  const mainCtx = await browser.newContext();
  const mainPage = await mainCtx.newPage();
  await mainPage.goto(new URL(mainLink!).pathname);
  await mainPage.waitForURL((u) => u.pathname === `/learn/${subAccountId}`);
  await mainPage.goto(`/learn/${subAccountId}/learning`);
  await expect(mainPage.getByRole("link", { name: /Main basics/ }).first()).toBeVisible();
  await expect(mainPage.getByText("VIP masterclass")).toHaveCount(0);
  await mainPage.goto(`/learn/${subAccountId}/c/${vipCourse}`);
  await expect(mainPage.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(mainPage.getByText("VIP masterclass")).toHaveCount(0);
  // Its session doesn't open VIP.
  await mainPage.goto(`/learn/${vip}`);
  await expect(mainPage.getByRole("heading", { name: "Sign in to VIP Club" })).toBeVisible();
  await mainCtx.close();
});
