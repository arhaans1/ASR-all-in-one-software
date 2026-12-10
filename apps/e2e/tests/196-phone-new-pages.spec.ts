import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Phone width (390px) for the newer automation and custom object pages: nothing wider than the screen.
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

async function expectFits(page: Page, url: string) {
  await page.goto(url);
  await page.waitForLoadState("networkidle").catch(() => {});
  const { scroll, width, widest } = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    let widest = "";
    let right = width;
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const r = el.getBoundingClientRect();
      if (r.width && r.right > right) [right, widest] = [r.right, `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 80)}`];
    }
    return { scroll: document.documentElement.scrollWidth, width, widest };
  });
  expect(scroll, `${url} is ${scroll}px wide on a ${width}px screen (widest: ${widest})`).toBeLessThanOrEqual(width);
}

test("phone width: lead scoring, an automation with else if and a goal, custom object pages fit the screen", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "PhoneNew");
  const [obj] = await db<{ id: string }[]>`insert into custom_objects (agency_id, sub_account_id, key, name, plural_name, primary_label, fields)
    values (${agencyId}, ${subAccountId}, 'policy', 'Policy', 'Policies', 'Policy number', ${db.json([{ key: "premium", label: "Premium", type: "monetary", options: [] }])}) returning id`;
  const [rec] = await db<{ id: string }[]>`insert into custom_object_records (agency_id, sub_account_id, object_id, name, values)
    values (${agencyId}, ${subAccountId}, ${obj!.id}, 'POL-0001-A-very-long-policy-number-that-should-wrap', ${db.json({ premium: 12000 })}) returning id`;
  const steps = [
    { id: "i", type: "if_else", condition: "has_tag", tag: "hot", field: "", value: "", yes: [{ id: "y", type: "add_tag", tag: "a" }], branches: [{ id: "b", condition: "has_phone", tag: "", field: "", value: "", steps: [{ id: "bb", type: "add_tag", tag: "b" }] }], no: [{ id: "n", type: "add_tag", tag: "c" }] },
    { id: "g", type: "goal", goal: "tag_added", tag: "booked-a-really-long-tag-name", ifNotMet: "wait" },
  ];
  const [wf] = await db<{ id: string }[]>`insert into workflows (agency_id, sub_account_id, name, trigger, steps, folder)
    values (${agencyId}, ${subAccountId}, 'Phone check', ${db.json({ type: "tag_added", tag: "x" })}, ${db.json(steps)}, null) returning id`;
  const [rule] = await db<{ id: string }[]>`insert into workflows (agency_id, sub_account_id, name, trigger, steps, folder, status)
    values (${agencyId}, ${subAccountId}, 'Gets a tag: vip (+20)', ${db.json({ type: "tag_added", tag: "vip" })}, ${db.json([{ id: "score", type: "adjust_score", mode: "add", amount: 20 }])}, 'Lead scoring', 'active') returning id`;
  expect(rule).toBeTruthy();

  for (const url of [
    `/s/${subAccountId}/automations/lead-scoring`,
    `/s/${subAccountId}/automations/${wf!.id}`,
    `/s/${subAccountId}/contacts/objects/${obj!.id}`,
    `/s/${subAccountId}/contacts/objects/${obj!.id}/${rec!.id}`,
  ])
    await expectFits(page, url);
});
