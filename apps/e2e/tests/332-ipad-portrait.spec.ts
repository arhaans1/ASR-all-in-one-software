import { expect, test } from "@playwright/test";
import { db, inviteTeammate, newWorkspace } from "./helpers";
import { layoutProblems } from "./layout-problems";

/**
 * The main client tabs on an iPad held upright, as a client's admin: 1024 px still has the menu open beside the page
 * (it hides below 1024), so pages get about 700 px while Tailwind's `lg:` rules apply. No text squeezed to a word per
 * line, nothing on top of something else, no table or badge cut off. SHOTS=<dir> saves a screenshot of each.
 */
test("iPad portrait: a client's main tabs have nothing squeezed, overlapping or cut off", async ({ page, browser }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "iPad");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };
  const s = `/s/${subAccountId}`;

  const people = [
    ["Meenakshi", "Sundaram-Venkataraman", "meenakshi.sundaram.venkataraman@example.com", "+919812345670", ["webinar lead", "hot", "smile makeover", "returning"]],
    ["Arjun", "Rao", "arjun.rao@example.com", "+919812345671", ["facebook ads", "consultation booked"]],
    ["Priya", "Nair", "priya.nair@example.com", "+919812345672", ["new lead"]],
    ["Kavya", "Krishnamurthy", "kavya.krishnamurthy.test@smile-makeover-clinic.example.com", "+919812345673", ["e2e-booked", "fn-pvsl-booked", "e2e-form-automation"]],
    ["Ramakrishnan", "Subramaniam", "a@example.com", "+919812345674", ["one_tag_that_has_no_place_to_break_at_all"]],
  ] as const;
  const contacts: string[] = [];
  let thread = "";
  for (const [first_name, last_name, email, phone, tags] of people) {
    const [c] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name, last_name, email, phone, tags: [...tags] })} returning id`;
    contacts.push(c!.id);
    const [conv] = await db<{ id: string }[]>`insert into conversations ${db({ ...ids, contact_id: c!.id, last_message_preview: "Can I move my appointment to Friday evening?", unread_count: 1 })} returning id`;
    thread = conv!.id;
    await db`insert into messages ${db({ ...ids, conversation_id: conv!.id, channel: "email", direction: "inbound", body: "Can I move my appointment to Friday evening? I have a meeting until five." })}`;
  }
  const [calendar] = await db<{ id: string }[]>`insert into calendars ${db({ ...ids, name: "Free smile consultation" })} returning id`;
  for (const [i, contact_id] of contacts.entries()) {
    const at = new Date(Date.now() + (i + 1) * 3 * 3_600_000);
    await db`insert into appointments ${db({ ...ids, calendar_id: calendar!.id, contact_id, starts_at: at, ends_at: new Date(at.getTime() + 1_800_000), status: "booked", source: "booking page" })}`;
  }
  const [pipeline] = await db<{ id: string }[]>`select id from pipelines where sub_account_id = ${subAccountId}`;
  const stages = await db<{ id: string }[]>`select id from pipeline_stages where pipeline_id = ${pipeline!.id} order by position`;
  for (const [i, contact_id] of contacts.entries())
    await db`insert into opportunities ${db({ ...ids, pipeline_id: pipeline!.id, stage_id: stages[i % stages.length]!.id, contact_id, title: "Smile makeover with aligners", value: 145000 })}`;
  const [course] = await db<{ id: string }[]>`insert into courses ${db({ ...ids, title: "Aligner basics for busy dentists", status: "published" })} returning id`;

  await page.goto(`${s}/learning/courses/${course!.id}?tab=students`);
  await page.getByLabel("Email").fill("arjun.rao@example.com");
  await page.getByLabel("Name").fill("Arjun Rao");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText("Arjun Rao")).toBeVisible();

  const email = await inviteTeammate(page, browser, subAccountId, "Client Admin");
  const made = await db`update memberships set role_id = (select id from roles where key = 'sub_admin' and agency_id is null)
    where sub_account_id = ${subAccountId} and user_id = (select id from auth.users where email = ${email}) returning id`;
  expect(made).toHaveLength(1);

  const pages: [string, string][] = [
    [`${s}/dashboard`, "dashboard"],
    [`${s}/dashboard/project`, "project"],
    [`${s}/contacts`, "contacts"],
    [`${s}/contacts/${contacts[0]}`, "contact"],
    [`${s}/contacts/companies`, "companies"],
    [`${s}/contacts/tasks`, "tasks"],
    [`${s}/conversations`, "conversations"],
    [`${s}/conversations?c=${thread}`, "conversation"],
    [`${s}/calendars`, "calendars"],
    [`${s}/calendars?tab=list`, "appointments"],
    [`${s}/opportunities`, "deals"],
    [`${s}/opportunities?view=list`, "deals-list"],
    [`${s}/learning`, "learning"],
    [`${s}/learning/courses`, "courses"],
    [`${s}/learning/courses/${course!.id}`, "course"],
    [`${s}/learning/community`, "community"],
    [`${s}/learning/members`, "members"],
    [`${s}/learning/engagement`, "engagement"],
    [`${s}/learning/analytics`, "learning-analytics"],
    [`${s}/learning/settings`, "learning-settings"],
    [`${s}/team-chat`, "team-chat"],
    [`${s}/profile`, "settings"],
    [`${s}/profile?tab=brand`, "settings-brand"],
    [`${s}/profile?tab=gst`, "settings-gst"],
    [`${s}/settings/email`, "settings-email"],
    [`${s}/settings/ai`, "settings-ai"],
    [`${s}/custom-values`, "custom-values"],
    [`${s}/team`, "team"],
  ];
  const problems: string[] = [];
  const check = async (width: number, height: number, only?: string[]) => {
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true });
    const them = await ctx.newPage();
    await them.goto("/login?method=password");
    await them.getByLabel("Email").fill(email);
    await them.getByLabel("Password").fill("e2e-password-1");
    await them.getByRole("button", { name: "Sign in" }).click();
    await them.waitForURL((u) => !u.pathname.startsWith("/login"));
    for (const [url, name] of pages.filter(([, n]) => !only || only.includes(n))) {
      const res = await them.goto(url);
      expect(res!.status(), url).toBeLessThan(400);
      await them.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
      if (process.env.SHOTS) await them.screenshot({ path: `${process.env.SHOTS}/${width}-${name}.png` });
      for (const p of await layoutProblems(them)) problems.push(`${width}px ${name}: ${p}`);
      // The whole week shows, not Monday to Saturday.
      if (name === "calendars" && width >= 768) await expect.soft(them.getByText(/^Sun, /).first()).toBeInViewport({ ratio: 1 });
    }
    await ctx.close();
  };
  await Promise.all([check(1024, 1366), check(768, 1024)]);
  // The onboarding card and the contacts at every other size, from a phone to a computer.
  const both = ["dashboard", "contacts"];
  await Promise.all([check(375, 812, both), check(834, 1194, both), check(1180, 820, both)]);
  await Promise.all([check(744, 1133, both), check(1280, 800, both), check(1440, 900, both)]);
  expect(problems.join("\n")).toBe("");
});
