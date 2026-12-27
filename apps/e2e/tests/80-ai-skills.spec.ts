import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

const MOCKUPS = "cam-digital-product-mockup-creator";
const DESIGNER = "cam-image-ad-designer";

test("AI skills: the owner saves the agency's own version of a skill (its layout images stay); an admin can only read it", async ({ page, browser }) => {
  // Platform defaults, as scripts/import-ai-skills.ts writes them (layout images under the version's folder).
  await db`insert into ai_skills (slug, title, kind, job_type, system_prompt, "references", storage_prefix, version)
    values (${MOCKUPS}, 'CAM product mockups', 'image', 'image', 'You are the mockup skill. Follow the layout reference image.', ${db.json([{ path: "references/sizes.md", content: "1080x1350" }, { path: "references/style.md", content: "3D boxes" }])}, ${`ai-skills/${MOCKUPS}/v1/`}, 1),
           (${DESIGNER}, 'CAM image ad designer', 'image', 'image', 'You are the image ad designer skill. Use the ad layouts.', ${db.json([{ path: "references/ads.md", content: "three sizes" }])}, ${`ai-skills/${DESIGNER}/v1/`}, 1)
    on conflict do nothing`;

  const { agencyId } = await newWorkspace(page, "Skills");
  await page.goto(`/agency/${agencyId}/ai`);
  await page.getByRole("link", { name: "AI skills" }).click();
  await page.waitForURL(/\/ai\/skills$/);
  await expect(page.getByText(/^Not imported yet: .*cam-persuasion-playbook/)).toBeVisible();

  const card = (title: string) => page.locator("div.rounded-xl, div.rounded-2xl").filter({ hasText: title }).filter({ has: page.getByRole("button") }).last();
  await expect(card("CAM product mockups")).toContainText("v1 · 2 reference files");
  await expect(card("CAM product mockups")).toContainText("platform default");
  await expect(card("CAM image ad designer")).toContainText("v1 · 1 reference file");

  // Each card's button says which skill it opens.
  await page.getByRole("button", { name: "View or edit CAM product mockups" }).click();
  const prompt = page.getByLabel("CAM product mockups prompt");
  await expect(prompt).toHaveValue("You are the mockup skill. Follow the layout reference image.");
  await expect(page.getByRole("button", { name: "Hide CAM product mockups" })).toHaveAttribute("aria-expanded", "true");
  const save = page.getByRole("button", { name: "Save new version" });
  await expect(save).toBeDisabled();

  // Too short: refused with a reason.
  await prompt.fill("Be brief.");
  await save.click();
  await expect(page.getByText("The prompt needs at least 20 characters.")).toBeVisible();

  // Saved as the agency's version 1; the platform's layout images still apply to it.
  await prompt.fill("Our mockups: navy boxes, gold titles. Follow the layout reference image.");
  await save.click();
  await expect(page.getByText("CAM product mockups: saved as version 1 for your agency.")).toBeVisible();
  await expect(card("CAM product mockups")).toContainText("your version");
  const versions = () => db<{ version: number; storage_prefix: string; system_prompt: string }[]>`select version, storage_prefix, system_prompt from ai_skills where agency_id = ${agencyId} and slug = ${MOCKUPS} order by version`;
  await expect.poll(async () => (await versions()).length).toBe(1);
  expect((await versions())[0]).toMatchObject({ version: 1, storage_prefix: `ai-skills/${MOCKUPS}/v1/` });

  // Edited again: version 2, same images; the earlier version stays.
  await page.getByRole("button", { name: "View or edit CAM product mockups" }).click();
  await page.getByLabel("CAM product mockups prompt").fill("Our mockups v2: navy boxes, gold titles, soft shadow. Follow the layout.");
  await page.getByRole("button", { name: "Save new version" }).click();
  await expect(page.getByText("CAM product mockups: saved as version 2 for your agency.")).toBeVisible();
  await expect.poll(async () => (await versions()).map((v) => [v.version, v.storage_prefix])).toEqual([
    [1, `ai-skills/${MOCKUPS}/v1/`],
    [2, `ai-skills/${MOCKUPS}/v1/`],
  ]);
  await expect(card("CAM product mockups")).toContainText("v2");
  // Other agencies still get the platform default.
  expect((await db`select count(*)::int n from ai_skills where agency_id is null and slug = ${MOCKUPS}`)[0]!.n).toBe(1);

  // An agency admin reads the agency's version but can't change it.
  const email = `${unique("asha")}@e2e.test`;
  await page.goto(`/agency/${agencyId}/team`);
  await page.getByRole("button", { name: "Invite" }).click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const admin = await (await browser.newContext()).newPage();
  await signUp(admin, "Asha Rao", email);
  await admin.goto(new URL((await linkIn())!).pathname);
  await admin.getByRole("button", { name: "Accept invitation" }).click();
  await admin.waitForURL(new RegExp(`/agency/${agencyId}`));
  await admin.goto(`/agency/${agencyId}/ai/skills`);
  await admin.getByRole("button", { name: "View CAM product mockups" }).click();
  const read = admin.getByLabel("CAM product mockups prompt");
  await expect(read).toHaveValue("Our mockups v2: navy boxes, gold titles, soft shadow. Follow the layout.");
  await expect(read).toHaveAttribute("readonly", "");
  await expect(admin.getByRole("button", { name: "Save new version" })).toHaveCount(0);
});
