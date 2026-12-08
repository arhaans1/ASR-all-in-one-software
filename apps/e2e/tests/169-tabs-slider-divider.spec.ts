import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Tabs, image slider and dividers".
test("pages: tabs switch by click and arrow keys, the slider moves by itself and by its arrows, dividers show", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "TabsSlider");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Programme");
  await dialog.getByLabel("Web address").fill("programme-tabs");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const sections = [
    { id: "t1", type: "tabs", heading: "About the programme", items: [{ label: "Who it's for", body: "Busy founders." }, { label: "What you get", body: "Eight live sessions." }, { label: "Price", body: "₹4,999 once." }] },
    { id: "d1", type: "divider", style: "line", size: "md" },
    {
      id: "s1",
      type: "slider",
      heading: "Results",
      autoplay: true,
      slides: [
        { imageUrl: "https://example.com/one.jpg", alt: "First result", caption: "Week one" },
        { imageUrl: "", alt: "Missing", caption: null },
        { imageUrl: "https://example.com/two.jpg", alt: "Second result", caption: "Week four" },
      ],
    },
  ];
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json(sections)}::jsonb) where id = ${pageId}`;
  await page.reload();

  // Offered in Add section; the divider's settings are two choices.
  await page.getByRole("button", { name: "Add section" }).first().click();
  const add = page.getByRole("dialog", { name: "Add a section" });
  for (const label of ["Tabs", "Image slider", "Divider / space"]) await expect(add.getByRole("button", { name: label, exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const divider = page.locator("div.group\\/section").filter({ has: page.getByText("Divider / space", { exact: true }) });
  await divider.getByRole("button", { name: "Links, images & items" }).click();
  const sheet = page.getByRole("dialog", { name: "Divider / space settings" });
  await sheet.getByLabel("Show", { exact: true }).selectOption("dots");
  await sheet.getByLabel("Space", { exact: true }).selectOption("lg");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/programme-tabs`);
  // Tabs.
  const tabs = visitor.locator("[data-tabs-section]");
  await expect(tabs.getByRole("tab", { name: "Who it's for" })).toHaveAttribute("aria-selected", "true");
  await expect(tabs.getByRole("tabpanel")).toHaveText("Busy founders.");
  await tabs.getByRole("tab", { name: "What you get" }).click();
  await expect(tabs.getByRole("tabpanel")).toHaveText("Eight live sessions.");
  await visitor.keyboard.press("ArrowRight");
  await expect(tabs.getByRole("tab", { name: "Price" })).toBeFocused();
  await expect(tabs.getByRole("tabpanel")).toHaveText("₹4,999 once.");
  await visitor.keyboard.press("ArrowRight");
  await expect(tabs.getByRole("tab", { name: "Who it's for" })).toHaveAttribute("aria-selected", "true");

  // Divider as changed in the editor.
  await expect(visitor.locator('[data-divider="dots"]')).toHaveClass(/py-16/);

  // Slider: the slide without a picture is left out; arrows, dots and autoplay.
  const slider = visitor.locator("[data-slider-section]");
  await expect(slider.locator("[data-slide]")).toHaveCount(2);
  await expect(slider.getByRole("button", { name: "Picture 1" })).toHaveAttribute("aria-current", "true");
  await slider.getByRole("button", { name: "Next picture" }).click();
  await expect(slider.getByRole("button", { name: "Picture 2" })).toHaveAttribute("aria-current", "true");
  await slider.getByRole("button", { name: "Next picture" }).click();
  await expect(slider.getByRole("button", { name: "Picture 1" })).toHaveAttribute("aria-current", "true");
  // Autoplay (not while the pointer is on it).
  await visitor.mouse.move(0, 0);
  await expect(slider.getByRole("button", { name: "Picture 2" })).toHaveAttribute("aria-current", "true", { timeout: 8_000 });
  await visitor.close();
});
