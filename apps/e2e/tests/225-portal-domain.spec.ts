import { expect, request, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

// The portal on the account's own domain (docs/COURSES.md "Portal domain"): the Domain tab connects it, and a member on
// that domain signs in and moves around on clean paths. The browser sends x-forwarded-host, as the platform does for a
// real domain; its cookies stay on the test address.
test("portal domain: the Domain tab connects it, and members use the portal at the domain's root", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PortalDomain");
  const host = `${unique("learn")}.e2e-portal.test`;

  // A published course with a student.
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Yoga basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const email = `${unique("ravi")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Ravi Kumar");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The Domain tab: the portal's link, then the domain and its DNS record.
  await page.goto(`/s/${subAccountId}/learning/domain`);
  await expect(page.getByLabel("Member portal link")).toHaveValue(new RegExp(`/learn/${subAccountId}$`));
  await page.getByLabel("Domain").fill(`https://${host.toUpperCase()}/`);
  await page.getByRole("button", { name: "Connect domain" }).click();
  await expect(page.getByText(`${host} added. Now add the DNS record shown.`)).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "CNAME" }).getByRole("cell").nth(2)).toHaveText("cname.vercel-dns.com");
  await expect(page.getByText(/DNS only/)).toBeVisible();
  // One per account.
  await expect(page.getByRole("button", { name: "Connect domain" })).toHaveCount(0);
  // Pages & websites → Domains marks it as the portal's.
  await page.goto(`/s/${subAccountId}/pages/domains`);
  await expect(page.getByText("Member portal", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Home page")).toHaveCount(0);
  // DNS is verified and the certificate is on its way (docs/FUNNELS.md "Connecting a domain"): both screens say so, with
  // no DNS records left to add.
  await db`update domains set status = 'issuing_ssl', status_detail = 'DNS is verified.' where hostname = ${host}`;
  for (const path of ["pages/domains", "learning/domain"]) {
    await page.goto(`/s/${subAccountId}/${path}`);
    await expect(page.getByText("Issuing SSL certificate", { exact: true })).toBeVisible();
    await expect(page.getByText("DNS is verified.")).toBeVisible();
    await expect(page.getByRole("button", { name: `Try again now: ${host}` })).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: "CNAME" })).toHaveCount(0);
  }
  // The check would mark it live once DNS is in place; here it's marked by hand.
  await db`update domains set status = 'active' where hostname = ${host}`;
  await page.goto(`/s/${subAccountId}/learning/domain`);
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Member portal link")).toHaveValue(`https://${host}`);

  // Signed out on the domain: "/" goes to /login, the sign-in page.
  const visitor = await request.newContext({ baseURL: new URL(page.url()).origin });
  const visit = (path: string) => visitor.get(path, { headers: { "x-forwarded-host": host }, maxRedirects: 0 });
  const root = await visit("/");
  expect(root.status()).toBe(307);
  expect(root.headers().location).toBe("/login");
  expect((await visit("/calendar")).headers().location).toBe("/login");
  expect(await (await visit("/login")).text()).toContain("Email me a code");
  await visitor.dispose();

  // A member asks for a sign-in link (on the app's address here: a test browser can't send the domain's own Origin with
  // the form, which a real visit on the domain does); the email links to the portal domain, where they open it.
  const asker = await browser.newPage();
  await asker.goto(`/learn/${subAccountId}`);
  const before = (await sentTo("ses")).length;
  await asker.getByRole("button", { name: "Send a sign-in link" }).click();
  await asker.getByLabel("Email").fill(email);
  await asker.getByRole("button", { name: "Email me a sign-in link" }).click();
  const link = await eventually(async () => {
    for (const m of (await sentTo("ses")).slice(before).map((r) => JSON.stringify(r.body).replace(/\\\//g, "/"))) {
      // The email links to the portal domain itself (docs/COURSES.md "Portal address"), at its root.
      const found = new RegExp(`https://${host.replaceAll(".", "\\.")}/access/[A-Za-z0-9._~-]+`).exec(m);
      if (found && m.includes(email)) return found[0];
    }
    return null;
  }, "the sign-in email");
  await asker.close();
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-host": host } });
  const member = await ctx.newPage();
  // Opened on the portal domain, it signs them in for the whole domain and lands on its root.
  await member.goto(new URL(link).pathname);
  await member.waitForURL((u) => u.pathname === "/");
  await expect(member.getByRole("link", { name: "Courses", exact: true }).filter({ visible: true }).first()).toHaveAttribute("href", "/learning");
  await member.getByRole("link", { name: "Courses", exact: true }).filter({ visible: true }).first().click();
  await member.waitForURL((u) => u.pathname === "/learning");
  await member.locator("#portal-main").getByRole("link", { name: /Yoga basics/ }).first().click();
  await member.waitForURL((u) => u.pathname === `/c/${courseId}`);
  await expect(member.getByText("Yoga basics").first()).toBeVisible();
  await ctx.close();

  // The usual /learn link keeps working on the app's address.
  const usual = await page.request.get(`/learn/${subAccountId}`);
  expect(usual.status()).toBe(200);
});
