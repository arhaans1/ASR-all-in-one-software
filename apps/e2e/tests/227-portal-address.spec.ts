import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

// The portal's address name (docs/COURSES.md "Portal address"): set on the Domain tab, the portal opens at /learn/<name>,
// emails link there, the pages' links keep the name, and old /learn/<account> links go there without signing anyone out.
test("portal address: /learn/<name> instead of the account's id, old links still work", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PortalAddress");
  const name = unique("yoga").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 32).replace(/-+$/, "");

  // A published course with a student.
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Yoga basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const email = `${unique("asha")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Asha Rao");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The Domain tab: a suggested name, then ours.
  await page.goto(`/s/${subAccountId}/learning/domain`);
  await expect(page.getByLabel("Member portal link")).toHaveValue(new RegExp(`/learn/${subAccountId}$`));
  await expect(page.getByLabel(/Address name/)).not.toHaveValue("");
  await page.getByLabel(/Address name/).fill("No Spaces Please");
  await page.getByRole("button", { name: "Use this address" }).click();
  await expect(page.getByLabel(/Address name/)).toHaveJSProperty("validity.valid", false);
  await page.getByLabel(/Address name/).fill(name);
  await page.getByRole("button", { name: "Use this address" }).click();
  await expect(page.getByText(`Saved. Your portal's link now ends with /learn/${name}; old links keep working.`)).toBeVisible();
  await expect(page.getByLabel("Member portal link")).toHaveValue(new RegExp(`/learn/${name}$`));

  // A member opens the old link: it goes to the name. They ask for a sign-in link there; the email links to the name.
  const asker = await browser.newPage();
  await asker.goto(`/learn/${subAccountId}`);
  await asker.waitForURL((u) => u.pathname === `/learn/${name}`);
  const before = (await sentTo("ses")).length;
  await asker.getByRole("button", { name: "Send a sign-in link" }).click();
  await asker.getByLabel("Email").fill(email);
  await asker.getByRole("button", { name: "Email me a sign-in link" }).click();
  const link = await eventually(async () => {
    for (const m of (await sentTo("ses")).slice(before).map((r) => JSON.stringify(r.body).replace(/\\\//g, "/"))) {
      const found = new RegExp(`https?:[^"\\s]*?/learn/${name}/access/[A-Za-z0-9._~-]+`).exec(m);
      if (found && m.includes(email)) return found[0];
    }
    return null;
  }, "the sign-in email");
  await asker.close();

  // Signed in at the name: the pages' links keep it.
  const ctx = await browser.newContext();
  const member = await ctx.newPage();
  await member.goto(new URL(link).pathname);
  await member.waitForURL((u) => u.pathname === `/learn/${name}`);
  await expect(member.getByRole("link", { name: "Courses", exact: true }).filter({ visible: true }).first()).toHaveAttribute("href", `/learn/${name}/learning`);
  await member.getByRole("link", { name: "Courses", exact: true }).filter({ visible: true }).first().click();
  await member.waitForURL((u) => u.pathname === `/learn/${name}/learning`);
  await member.locator("#portal-main").getByRole("link", { name: /Yoga basics/ }).first().click();
  await member.waitForURL((u) => u.pathname === `/learn/${name}/c/${courseId}`);
  await expect(member.getByText("Yoga basics").first()).toBeVisible();

  // An old bookmark still opens, at the name, still signed in.
  await member.goto(`/learn/${subAccountId}/learning`);
  await member.waitForURL((u) => u.pathname === `/learn/${name}/learning`);
  await expect(member.getByRole("link", { name: /Yoga basics/ }).first()).toBeVisible();
  await ctx.close();
});
