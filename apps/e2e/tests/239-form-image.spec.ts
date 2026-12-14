import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/FORMS.md "Images": an Image element puts a picture between a form's questions (an https address or a Library
// image), with a description read out by screen readers. It holds no answer.
const PIC = "https://cdn.example.com/clinic-team.webp";

test("forms: an Image element shows a picture between the questions", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "FormImage");
  await page.goto(`/s/${subAccountId}/forms`);
  await page.getByRole("button", { name: "New form" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Enquiry");
  await page.getByRole("dialog").getByRole("button", { name: "Create form" }).click();
  await page.waitForURL(/forms\/[0-9a-f-]{36}/);
  const formId = /forms\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByRole("menuitem", { name: "Image", exact: true }).click();
  // Saving without a picture says what's missing.
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/add the picture's address/)).toBeVisible();

  await page.getByLabel("Image address").fill(PIC);
  await page.getByLabel("Description").fill("Our clinic team");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();

  const [row] = await db`select fields from forms where id = ${formId}`;
  const image = (row!.fields as { kind: string; imageUrl?: string; label: string; required: boolean }[]).find((f) => f.kind === "image")!;
  expect(image).toMatchObject({ imageUrl: PIC, label: "Our clinic team", required: false });

  const visitor = await browser.newPage();
  await visitor.goto(`/f/${formId}`);
  const img = visitor.getByRole("img", { name: "Our clinic team" });
  await expect(img).toHaveAttribute("src", PIC);
  await expect(img).toHaveAttribute("loading", "lazy");
  await visitor.getByRole("textbox", { name: /^First name/ }).fill("Meera");
  await visitor.getByRole("textbox", { name: /^Email/ }).fill("meera@gmail.com");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByText("Thank you! We'll be in touch soon.")).toBeVisible();
  const [sub] = await db`select answers from form_submissions where form_id = ${formId}`;
  expect((sub!.answers as { label: string }[]).map((a) => a.label)).not.toContain("Our clinic team");
});
