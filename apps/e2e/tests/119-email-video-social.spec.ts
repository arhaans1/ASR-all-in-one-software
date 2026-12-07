import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("email video, social links and image + text blocks: a YouTube video shows its picture and link; social links show as buttons; a picture sits beside text; all are saved", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Socials");
  await page.goto(`/s/${subAccountId}/broadcasts/templates/new`);
  await page.getByLabel(/^Name/).fill("Class invite");
  const preview = page.frameLocator('iframe[title="Email preview"]');

  // Video: until it has a link it isn't in the email; a YouTube link brings its own picture.
  await page.getByRole("button", { name: "Video", exact: true }).click();
  await expect(page.getByText("Add the video's link. Until it has one, the video isn't in the email.")).toBeVisible();
  await page.getByLabel("Video link", { exact: true }).fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await page.getByLabel("Video link text").fill("▶ Watch the free class");
  await expect(preview.getByRole("link", { name: "▶ Watch the free class" }).last()).toHaveAttribute("href", "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await expect(preview.locator('img[src="https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg"]')).toBeAttached();

  // Social links: two to start with; fill Instagram, change the first to WhatsApp, add a website, remove nothing empty.
  await page.getByRole("button", { name: "Social links", exact: true }).click();
  await page.getByLabel("Social link 1 network").selectOption("whatsapp");
  await page.getByLabel("Social link 1", { exact: true }).fill("https://wa.me/919800000000");
  await page.getByLabel("Social link 2", { exact: true }).fill("https://instagram.com/smileclinic");
  await page.getByRole("button", { name: "Add link" }).click();
  await page.getByLabel("Social link 3 network").selectOption("website");
  await expect(page.getByText("Links without an address aren't in the email.")).toBeVisible();
  await page.getByLabel("Social link 3", { exact: true }).fill("https://smile.example.com");
  await expect(page.getByText("Links without an address aren't in the email.")).toHaveCount(0);
  await expect(preview.getByRole("link", { name: "WhatsApp" })).toHaveAttribute("href", "https://wa.me/919800000000");
  await expect(preview.getByRole("link", { name: "Instagram" })).toHaveAttribute("href", "https://instagram.com/smileclinic");
  await expect(preview.getByRole("link", { name: "Website" })).toHaveAttribute("href", "https://smile.example.com");
  await expect(page.getByRole("button", { name: /^Remove block \d+ \(social links\)$/ })).toBeVisible();

  // Image + text: the picture beside a heading, text and a button (two columns that stack on phones).
  await page.getByRole("button", { name: "Image + text", exact: true }).click();
  await page.getByLabel("Image address").last().fill("https://cdn.example.com/clinic.jpg");
  await page.getByLabel("Image description").last().fill("Our clinic");
  await page.getByLabel("Picture side").selectOption("right");
  await page.getByLabel("Image and text heading").fill("Meet Dr Rao");
  await page.getByLabel("Image and text text").fill("Twenty years of **gentle** care.");
  await page.getByLabel("Image and text button label").fill("Book a visit");
  await page.getByLabel("Image and text button link").fill("https://smile.example.com/book");
  await expect(preview.locator('img[src="https://cdn.example.com/clinic.jpg"][alt="Our clinic"]')).toBeAttached();
  await expect(preview.getByRole("heading", { name: "Meet Dr Rao" })).toBeVisible();
  await expect(preview.getByRole("link", { name: "Book a visit" })).toHaveAttribute("href", "https://smile.example.com/book");
  await expect(page.getByRole("button", { name: /^Remove block \d+ \(image and text\)$/ })).toBeVisible();

  await page.getByRole("button", { name: "Create template" }).click();
  await expect(page.getByText("Template saved.")).toBeVisible();
  const [row] = await db<{ design: { blocks: { type: string; url?: string; links?: { network: string; url: string }[] }[] } }[]>`
    select design from email_templates where sub_account_id = ${subAccountId} and name = 'Class invite'`;
  expect(row!.design.blocks.find((b) => b.type === "video")).toMatchObject({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", caption: "▶ Watch the free class" });
  expect(row!.design.blocks.find((b) => b.type === "imagetext")).toMatchObject({ src: "https://cdn.example.com/clinic.jpg", imageSide: "right", heading: "Meet Dr Rao", buttonLabel: "Book a visit" });
  expect(row!.design.blocks.find((b) => b.type === "social")?.links).toEqual([
    { network: "whatsapp", url: "https://wa.me/919800000000" },
    { network: "instagram", url: "https://instagram.com/smileclinic" },
    { network: "website", url: "https://smile.example.com" },
  ]);
});
