import { expect, test } from "@playwright/test";
import { crc32, deflateSync } from "node:zlib";
import { db, newWorkspace } from "./helpers";

function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([len, Buffer.from(type), data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgb).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}

// docs/ONBOARDING-REVAMP.md "Onboarding form: file questions and conditions": the agency adds its own file-upload
// questions and shows a question only for some answers above it. The client uploads in the question; the team sees the
// files with the answers.
test("intake: a file question shown by a choice above it takes the client's upload", async ({ page }) => {
  const { agencyId, subAccountId: sub } = await newWorkspace(page, "Qfiles");

  await page.goto(`/agency/${agencyId}/client-delivery`);
  await page.getByRole("button", { name: "Copy this starter" }).click();
  await page.getByLabel("Add a section").selectOption("new");
  const brand = page.getByTestId("intake-section-10");
  await brand.getByLabel("Section title").fill("Your brand");
  await brand.getByLabel("Add a question to Your brand").selectOption("select");
  await brand.getByTestId("intake-field-10-0").getByLabel("Question label").fill("Brand guide ready?");
  await brand.getByLabel("Choices for Brand guide ready?").fill("Yes\nNo");
  await brand.getByLabel("Add a question to Your brand").selectOption("file");
  const guide = brand.getByTestId("intake-field-10-1");
  await guide.getByLabel("Question label").fill("Brand guide");
  await guide.getByLabel("Brand guide is required").check();
  await guide.getByLabel("File types for Brand guide").selectOption("images");
  await guide.getByLabel("Most files for Brand guide").fill("2");
  await guide.getByLabel("When to show Brand guide").selectOption({ label: "only when “Brand guide ready?” is…" });
  await expect(guide.getByLabel("Show Brand guide when Brand guide ready? is Yes")).toBeChecked();
  await page.getByRole("button", { name: "Save form" }).click();
  await expect(page.getByText("Onboarding form saved.")).toBeVisible();
  const [row] = await db<{ form: { key: string; fields: Record<string, unknown>[] }[] }[]>`select intake_form as form from agency_delivery where agency_id = ${agencyId}`;
  expect(row!.form[10]!.fields[1]).toMatchObject({ key: "f_brand_guide", kind: "file", accept: "images", maxFiles: 2, counted: true, showIf: { field: "f_brand_guide_ready", equals: ["yes"] } });

  // The client's form: the file question shows once they answer Yes, and takes an image.
  await page.goto(`/s/${sub}/dashboard/onboarding?step=sec_your_brand`);
  const wizard = page.getByTestId("intake-wizard");
  await expect(wizard.getByRole("heading", { name: "Your brand" })).toBeVisible();
  await expect(wizard.getByTestId("question-files-f_brand_guide")).toHaveCount(0);
  await wizard.getByLabel("Brand guide ready?").selectOption("yes");
  const files = wizard.getByTestId("question-files-f_brand_guide");
  await expect(files).toContainText("Images, up to 2 files.");
  await expect(wizard.getByText("0/1")).toBeVisible();
  await files.locator('input[type="file"]').setInputFiles({ name: "guide-cover.png", mimeType: "image/png", buffer: png(40, 20, [200, 40, 40]) });
  await expect(files.getByText("guide-cover.png")).toBeVisible();
  await expect(wizard.getByText("1/1")).toBeVisible();
  await expect
    .poll(async () => (await db<{ answers: Record<string, Record<string, unknown>> }[]>`select answers from client_intake where sub_account_id = ${sub}`)[0]?.answers.sec_your_brand)
    .toEqual({ f_brand_guide_ready: "yes" });
  const [asset] = await db<{ tags: string[]; folder: string }[]>`select tags, folder from media_assets where sub_account_id = ${sub} and name = 'guide-cover.png'`;
  expect(asset).toEqual({ tags: ["onboarding", "question", "q:sec_your_brand.f_brand_guide"], folder: "other" });

  // The team's responses list it with the answer.
  await page.goto(`/s/${sub}/dashboard/onboarding?view=responses`);
  await expect(page.getByTestId("intake-question-files")).toContainText("guide-cover.png");
  await expect(page.getByText("Brand guide", { exact: true })).toBeVisible();

  // Removing it leaves the question unanswered again.
  await page.goto(`/s/${sub}/dashboard/onboarding?step=sec_your_brand`);
  await page.getByRole("button", { name: "Remove guide-cover.png" }).click();
  await expect(page.getByTestId("intake-wizard").getByText("0/1")).toBeVisible();
});
