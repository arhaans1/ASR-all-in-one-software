import { expect, test, type Locator, type Page } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Page builder": the drag-and-drop builder (?builder=new) builds a page from blank, with per-device
// changes, undo / redo and publishing; the live page matches at phone and computer widths and ships no editor code.

async function newPage(page: Page, subAccountId: string, name: string, slug: string, sections: unknown[]) {
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill(name);
  await dialog.getByLabel("Web address").fill(slug);
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json(sections as never)}::jsonb) where id = ${pageId}`;
  return pageId;
}

/** Drags with the mouse in small steps (the builder's own pointer drag and drop). */
async function dragTo(page: Page, from: Locator, to: Locator, where: "top" | "middle" | "bottom" = "middle") {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 10, { steps: 3 });
  const y = where === "top" ? b.y + Math.min(6, b.height / 4) : where === "bottom" ? b.y + b.height - Math.min(6, b.height / 4) : b.y + b.height / 2;
  await page.mouse.move(b.x + b.width / 2, y, { steps: 12 });
  await page.mouse.up();
}

type Node = { id: string; type: string; props: Record<string, unknown>; children?: Node[]; responsive?: Record<string, Record<string, unknown>>; hidden?: Record<string, boolean> };
async function storedRoot(pageId: string) {
  const [row] = await db<{ content: { version?: number; root?: Node[] } }[]>`select content from pages where id = ${pageId}`;
  return row!.content;
}
const find = (nodes: Node[], pred: (n: Node) => boolean): Node | undefined => {
  for (const n of nodes) {
    if (pred(n)) return n;
    const inner = n.children ? find(n.children, pred) : undefined;
    if (inner) return inner;
  }
};

test("page builder: build from blank with columns, per-device changes, undo, publish", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Builder");
  const pageId = await newPage(page, subAccountId, "Builder page", "builder-page", []);
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  const el = (key: string) => page.locator(`[data-element="${key}"]`);
  const node = (type: string) => canvas.locator(`[data-node-type="${type}"]`);

  // Section, then 2 columns into it (they take the new section's empty row's place).
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await dragTo(page, el("section"), page.locator("[data-builder-canvas]"), "middle");
  await expect(node("section")).toHaveCount(1);
  await dragTo(page, el("columns-2"), node("column").first());
  await expect(node("column")).toHaveCount(2);
  await expect(node("row")).toHaveCount(1);

  // Headline and Button into column 1, Image into column 2.
  await dragTo(page, el("headline"), node("column").first());
  await expect(node("heading")).toHaveCount(1);
  await dragTo(page, el("button"), node("heading"), "bottom");
  await dragTo(page, el("image"), node("column").nth(1));
  await expect(node("picture")).toHaveCount(1);
  // The new image is selected: give it a picture.
  await page.locator('[id^="f-"][id$="-src"]').fill("https://example.com/smile.png");
  await eventually(async () => {
    const c = await storedRoot(pageId);
    const row = c.root && find(c.root, (n) => n.type === "row");
    return c.version === 2 && row?.children?.[0]?.children?.map((n) => n.type).join() === "heading,button" && row.children[1]?.children?.[0]?.type === "picture";
  }, "the layout saved");

  // Reorder on the canvas (the button above the headline), then back in Layers.
  await node("button").click();
  const grip = canvas.getByRole("toolbar").getByRole("button", { name: "Move" });
  await dragTo(page, grip, node("heading"), "top");
  await eventually(async () => {
    const c = await storedRoot(pageId);
    return find(c.root!, (n) => n.type === "column")?.children?.map((n) => n.type).join() === "button,heading";
  }, "the button moved up");
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  const layer = (name: string) => page.getByRole("treeitem").filter({ hasText: name });
  await dragTo(page, layer("Headline"), layer("Button"), "top");
  await eventually(async () => {
    const c = await storedRoot(pageId);
    return find(c.root!, (n) => n.type === "column")?.children?.map((n) => n.type).join() === "heading,button";
  }, "the headline moved back up in Layers");

  // Button colour.
  await node("button").click();
  await page.getByRole("tab", { name: "style" }).click();
  await page.locator('[id^="s-"][id$="-background"]').fill("#16a34a");
  // A smaller headline on phones only.
  await page.getByRole("radio", { name: "Mobile" }).click();
  await node("heading").click();
  await page.locator('[id^="s-"][id$="-fontSize"]').fill("26");
  // The image hidden on phones.
  await node("picture").click();
  await page.getByRole("tab", { name: "advanced" }).click();
  await page.getByRole("button", { name: /Phones/ }).click();
  await eventually(async () => {
    const c = await storedRoot(pageId);
    const btn = find(c.root!, (n) => n.type === "button");
    const h = find(c.root!, (n) => n.type === "heading");
    const pic = find(c.root!, (n) => n.type === "picture");
    return (btn?.props.style as { background?: string } | undefined)?.background === "#16a34a" && (h?.responsive?.mobile?.style as { fontSize?: number } | undefined)?.fontSize === 26 && pic?.hidden?.mobile === true;
  }, "the style changes saved");

  // Undo takes back the hiding, Redo brings it back.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await eventually(async () => !find((await storedRoot(pageId)).root!, (n) => n.type === "picture")?.hidden?.mobile, "undo saved");
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await eventually(async () => find((await storedRoot(pageId)).root!, (n) => n.type === "picture")?.hidden?.mobile === true, "redo saved");

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  // The live page at computer and phone widths, without editor code.
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const res = await desktop.goto(`/p/${subAccountId}/builder-page`);
  const html = await res!.text();
  expect(html).not.toContain("data-node-id");
  expect(html).not.toContain("asr-builder");
  await expect(desktop.getByRole("heading", { name: "Your headline" })).toBeVisible();
  expect(await desktop.getByRole("heading", { name: "Your headline" }).evaluate((e) => getComputedStyle(e).fontSize)).toBe("40px");
  // (The picture's address isn't reachable here, so it's checked by its box being shown, not by its pixels.)
  expect(await desktop.locator("figure.asr-pic").evaluate((e) => getComputedStyle(e).display)).not.toBe("none");
  const btnBg = await desktop.locator(".asr-btn").first().evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(btnBg).toBe("rgb(22, 163, 74)");
  // Columns side by side on computers.
  const cols = desktop.locator(".asr-col");
  const [b1, b2] = [await cols.nth(0).boundingBox(), await cols.nth(1).boundingBox()];
  expect(Math.abs(b1!.y - b2!.y)).toBeLessThan(2);
  await desktop.close();

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto(`/p/${subAccountId}/builder-page`);
  expect(await phone.getByRole("heading", { name: "Your headline" }).evaluate((e) => getComputedStyle(e).fontSize)).toBe("26px");
  const scrollW = await phone.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollW).toBeLessThanOrEqual(390);
  expect(await phone.locator("figure.asr-pic").evaluate((e) => getComputedStyle(e).display)).toBe("none");
  await expect(phone.getByRole("link", { name: "Get started" })).toBeVisible();
  await phone.close();
});

test("page builder: an existing section page opens unchanged, edits inline and keeps its sections", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderV1");
  const pageId = await newPage(page, subAccountId, "Old page", "old-page", [
    { id: "t1", type: "text", heading: "Welcome in", body: "Hello there." },
    { id: "c1", type: "cta", heading: "Book now", subheading: null, ctaLabel: "Call us", ctaHref: "tel:+919833778712" },
  ]);
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await expect(canvas.getByRole("heading", { name: "Welcome in" })).toBeVisible();
  await expect(canvas.getByRole("heading", { name: "Book now" })).toBeVisible();

  // Edit the text section's heading in place.
  const heading = canvas.locator('[data-node-id="t1"]').getByRole("heading").first();
  await heading.click();
  await heading.press("ControlOrMeta+a");
  await heading.pressSequentially("Welcome back");
  await heading.press("Enter");
  await eventually(async () => {
    const [row] = await db<{ content: { version?: number; sections: { id: string; heading?: string }[] } }[]>`select content from pages where id = ${pageId}`;
    const c = row!.content;
    return c.version === 2 && c.sections.map((s) => s.id).join() === "t1,c1" && c.sections[0]!.heading === "Welcome back";
  }, "the edit saved, with the sections index");

  // Add a headline between the two sections: it gets a section of its own.
  await dragTo(page, page.locator('[data-element="headline"]'), canvas.getByRole("heading", { name: "Book now" }), "top");
  await eventually(async () => {
    const c = await storedRoot(pageId);
    return c.root?.map((n) => n.type).join() === "text,section,cta";
  }, "the headline added in a section between them");

  // Saved sections: the call-to-action as a template (copied), the text block made global (linked).
  await page.getByRole("button", { name: "Layers" }).click();
  await page.locator('[data-layer-id="c1"]').click();
  await page.getByRole("tab", { name: "advanced" }).click();
  await page.locator('[id$="-saved-name"]').fill("Call us block");
  await page.getByRole("button", { name: "Save as template" }).click();
  await eventually(async () => {
    const rows = await db<{ kind: string }[]>`select kind from global_sections where sub_account_id = ${subAccountId} and name = 'Call us block'`;
    return rows.length === 1 && rows[0]!.kind === "template";
  }, "the template saved");
  await page.getByRole("button", { name: "Saved" }).click();
  await page.getByRole("button", { name: /^Call us block/ }).click();
  await eventually(async () => (await storedRoot(pageId)).root?.filter((n) => n.type === "cta").length === 2, "a copy of the template added");

  await page.getByRole("button", { name: "Layers" }).click();
  await page.locator('[data-layer-id="t1"]').click();
  await page.getByRole("tab", { name: "advanced" }).click();
  await page.locator('[id$="-saved-name"]').fill("Welcome text");
  await page.getByRole("button", { name: "Make global" }).click();
  await expect(page.getByText("This is a global section")).toBeVisible();
  await eventually(async () => {
    const [g] = await db<{ id: string; kind: string }[]>`select id, kind from global_sections where sub_account_id = ${subAccountId} and name = 'Welcome text'`;
    const t1 = (await storedRoot(pageId)).root?.find((n) => n.id === "t1") as (Node & { globalId?: string }) | undefined;
    return g?.kind === "global" && t1?.globalId === g.id;
  }, "the text block linked to its new global section");

  // Saved sections are renamed and deleted from the Saved panel.
  await page.getByRole("button", { name: "Saved" }).click();
  await page.getByRole("button", { name: "Rename Call us block" }).click();
  await page.getByLabel("New name for Call us block").fill("Call block");
  await page.getByLabel("New name for Call us block").press("Enter");
  await expect(page.getByRole("button", { name: /^Call block/ })).toBeVisible();
  await eventually(async () => (await db`select 1 from global_sections where sub_account_id = ${subAccountId} and name = 'Call block'`).length === 1, "the template renamed");
  await page.getByRole("button", { name: "Delete Call block" }).click();
  await page.getByRole("group", { name: "Delete Call block?" }).getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("button", { name: /^Call block/ })).toBeHidden();
  await eventually(async () => (await db`select 1 from global_sections where sub_account_id = ${subAccountId} and name = 'Call block'`).length === 0, "the template deleted");
  // A deleted global section leaves this page's copy as its own section.
  await page.getByRole("button", { name: "Delete Welcome text" }).click();
  await page.getByRole("group", { name: "Delete Welcome text?" }).getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("button", { name: /^Welcome text/ })).toBeHidden();
  await eventually(async () => {
    const gone = (await db`select 1 from global_sections where sub_account_id = ${subAccountId} and name = 'Welcome text'`).length === 0;
    const t1 = (await storedRoot(pageId)).root?.find((n) => n.id === "t1") as (Node & { globalId?: string }) | undefined;
    return gone && !!t1 && !t1.globalId;
  }, "the global section deleted and the page's copy unlinked");
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  expect((await storedRoot(pageId)).root?.filter((n) => n.type === "cta")).toHaveLength(2);
});

test("page builder: a message pop-up opened by a button", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderPopup");
  const pageId = await newPage(page, subAccountId, "Popup page", "popup-page", []);
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  // A button (clicked from the library: added at the end of the page, in a section), then a message pop-up.
  await page.locator('[data-element="button"]').click();
  await expect(canvas.locator('[data-node-type="button"]')).toHaveCount(1);
  await page.getByRole("button", { name: "Pop-ups" }).click();
  await page.getByRole("button", { name: "Message pop-up" }).click();
  await expect(page.locator("[data-popup-card]")).toHaveCount(1);

  // The button opens it.
  await canvas.locator('[data-node-type="button"]').click();
  await page.getByRole("tab", { name: "content" }).click();
  await page.locator('[id^="click-"][id$="-href"]').selectOption("popup");
  await page.getByLabel("Pop-up", { exact: true }).selectOption({ index: 1 });
  await eventually(async () => {
    const [row] = await db<{ content: { popups?: { id: string }[]; root?: Node[] } }[]>`select content from pages where id = ${pageId}`;
    const c = row!.content;
    const btn = c.root && find(c.root, (n) => n.type === "button");
    return !!c.popups?.length && btn?.props.href === `#popup:${c.popups[0]!.id}`;
  }, "the pop-up saved and the button opens it");

  // A second button gets a new form pop-up made in place (Create new form): the server points that button at it and
  // leaves the first one on the message pop-up.
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.locator('[data-element="button"]').click();
  await expect(canvas.locator('[data-node-type="button"]')).toHaveCount(2);
  const first = find((await storedRoot(pageId)).root!, (n) => n.type === "button")!.id;
  const second = canvas.locator(`[data-node-type="button"]:not([data-node-id="${first}"])`);
  const secondId = await second.getAttribute("data-node-id");
  await second.click();
  await page.getByRole("tab", { name: "content" }).click();
  await page.locator('[id^="click-"][id$="-href"]').selectOption("popup");
  await page.getByRole("button", { name: "Create new form" }).click();
  const drawer = page.getByRole("dialog", { name: "New pop-up form" });
  await drawer.getByLabel("Form name").fill("Builder pop-up");
  await drawer.getByRole("button", { name: "Save form" }).click();
  await expect(drawer).toBeHidden({ timeout: 20_000 });
  const form = await eventually(async () => (await db<{ id: string }[]>`select id from forms where sub_account_id = ${subAccountId} and name = 'Builder pop-up'`)[0], "the form");
  await eventually(async () => {
    const [row] = await db<{ content: { popup?: { formId?: string }; popups?: { id: string; formId?: string | null }[]; root?: Node[] } }[]>`select content from pages where id = ${pageId}`;
    const c = row!.content;
    // The page had no main pop-up, so the new form pop-up is it ("#popup"); the message pop-up keeps its own id.
    const message = c.popups?.find((p) => !p.formId);
    const b1 = c.root && find(c.root, (n) => n.id === first);
    const b2 = c.root && find(c.root, (n) => n.id === secondId);
    return c.popup?.formId === form.id && !!message && b1?.props.href === `#popup:${message.id}` && b2?.props.href === "#popup";
  }, "the new form pop-up saved and the second button opens it");
  // The builder reloads with it: two pop-up cards. The reload remounts the builder (its panel goes back to Add), so
  // open the Pop-ups panel again whenever it isn't open.
  const popupsTab = page.getByRole("navigation", { name: "Builder panels" }).getByRole("button", { name: "Pop-ups" });
  await expect(async () => {
    if ((await popupsTab.getAttribute("aria-pressed")) !== "true") await popupsTab.click();
    await expect(page.locator("[data-popup-card]")).toHaveCount(2, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
});

test("page builder: a section of the builder's own parts made global stays the same on every page", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderGlobal");
  const root: Node[] = [
    { id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "h1", type: "heading", props: { text: "Shared banner", level: 2, style: { fontSize: 40 } } }] }] }] },
  ];
  const pageA = await newPage(page, subAccountId, "Page A", "page-a", []);
  await db`update pages set content = content || ${db.json({ version: 2, root, sections: [] } as never)}::jsonb where id = ${pageA}`;
  const pageB = await newPage(page, subAccountId, "Page B", "page-b", []);

  // Make the section global on page A.
  await page.goto(`/s/${subAccountId}/pages/${pageA}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await expect(canvas.getByRole("heading", { name: "Shared banner" })).toBeVisible();
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  await page.locator('[data-layer-id="s1"]').click();
  await page.getByRole("tab", { name: "advanced" }).click();
  await page.locator('[id$="-saved-name"]').fill("Banner");
  await page.getByRole("button", { name: "Make global" }).click();
  await expect(page.getByText("This is a global section")).toBeVisible();
  let globalId = "";
  await eventually(async () => {
    const [g] = await db<{ id: string }[]>`select id from global_sections where sub_account_id = ${subAccountId} and name = 'Banner' and kind = 'global'`;
    globalId = g?.id ?? "";
    return !!g && ((await storedRoot(pageA)).root?.[0] as Node & { globalId?: string }).globalId === g.id;
  }, "the section linked to its new global section");
  // Its parts say so, and can't be made global on their own.
  await canvas.getByRole("heading", { name: "Shared banner" }).click();
  await page.getByRole("tab", { name: "advanced" }).click();
  await expect(page.getByText("This is part of the global section “Banner”")).toBeVisible();
  await expect(page.getByRole("button", { name: "Make global" })).toBeHidden();

  // Added to page B from Saved, then changed there: page A's draft follows.
  await page.goto(`/s/${subAccountId}/pages/${pageB}?builder=new`);
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await page.getByRole("button", { name: "Saved", exact: true }).click();
  await page.getByRole("button", { name: /^Banner/ }).click();
  const canvasB = page.frameLocator('iframe[title="Page canvas"]');
  await expect(canvasB.getByRole("heading", { name: "Shared banner" })).toBeVisible();
  await eventually(async () => ((await storedRoot(pageB)).root?.[0] as (Node & { globalId?: string }) | undefined)?.globalId === globalId, "a linked copy added to page B");
  await canvasB.getByRole("heading", { name: "Shared banner" }).click();
  await page.getByRole("tab", { name: "style" }).click();
  await page.locator('[id^="s-"][id$="-fontSize"]').fill("52");
  await eventually(async () => {
    const h = find((await storedRoot(pageA)).root!, (n) => n.type === "heading");
    return h?.id === "h1" && (h.props.style as { fontSize?: number }).fontSize === 52;
  }, "page A's copy changed too, keeping its ids");

  // Deleting the global section leaves each page its own copy (the Saved panel is still open).
  await page.getByRole("button", { name: "Delete Banner" }).click();
  await page.getByRole("group", { name: "Delete Banner?" }).getByRole("button", { name: "Delete" }).click();
  await eventually(async () => {
    const a = (await storedRoot(pageA)).root?.[0] as (Node & { globalId?: string }) | undefined;
    const b = (await storedRoot(pageB)).root?.[0] as (Node & { globalId?: string }) | undefined;
    return !!a && !!b && !a.globalId && !b.globalId && b.type === "section";
  }, "both copies unlinked");
});

test("page builder: a page changed elsewhere isn't overwritten without asking", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderConflict");
  const root: Node[] = [
    { id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "h1", type: "heading", props: { text: "Original", level: 2, style: { fontSize: 40 } } }] }] }] },
  ];
  const pageId = await newPage(page, subAccountId, "Busy page", "busy-page", []);
  await db`update pages set content = content || ${db.json({ version: 2, root, sections: [] } as never)}::jsonb where id = ${pageId}`;
  const elsewhere = (text: string) => db`update pages set content = jsonb_set(content, '{root,0,children,0,children,0,children,0,props,text}', ${db.json(text as never)}::jsonb) where id = ${pageId}`;
  const heading = async () => find((await storedRoot(pageId)).root!, (n) => n.id === "h1")!;

  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await expect(canvas.getByRole("heading", { name: "Original" })).toBeVisible();
  // Another tab changes the headline; a change here then isn't saved over it.
  await elsewhere("From another tab");
  await canvas.getByRole("heading", { name: "Original" }).click();
  await page.getByRole("tab", { name: "style" }).click();
  await page.locator('[id^="s-"][id$="-fontSize"]').fill("48");
  const banner = page.getByRole("alert").filter({ hasText: "changed somewhere else" });
  await expect(banner).toBeVisible();
  expect((await heading()).props.text).toBe("From another tab");
  // Keep my version: this tab's page is saved over it.
  await banner.getByRole("button", { name: "Keep my version" }).click();
  await expect(banner).toBeHidden();
  await eventually(async () => {
    const h = await heading();
    return h.props.text === "Original" && (h.props.style as { fontSize?: number }).fontSize === 48;
  }, "this tab's version saved");
  // Changed elsewhere again; Load the latest shows it, dropping the change made here.
  await elsewhere("The latest");
  await page.locator('[id^="s-"][id$="-fontSize"]').fill("30");
  await expect(banner).toBeVisible();
  await banner.getByRole("button", { name: "Load the latest" }).click();
  await expect(canvas.getByRole("heading", { name: "The latest" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  expect((await heading()).props.style).toEqual({ fontSize: 48 });
  // Changes after that save as usual.
  await canvas.getByRole("heading", { name: "The latest" }).click();
  await page.getByRole("tab", { name: "style" }).click();
  await page.locator('[id^="s-"][id$="-fontSize"]').fill("36");
  await eventually(async () => ((await heading()).props.style as { fontSize?: number }).fontSize === 36, "saved after loading the latest");
  await expect(banner).toBeHidden();
});

test("page builder: the breadcrumb, step switcher and Pages panel start from the page's funnel", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderPlace");
  const optin = await newPage(page, subAccountId, "Opt-in page", "optin-page", []);
  const thanks = await newPage(page, subAccountId, "Thanks page", "thanks-page", []);
  const other = await newPage(page, subAccountId, "Other page", "other-page", []);
  const [account] = await db<{ agency_id: string }[]>`select agency_id from sub_accounts where id = ${subAccountId}`;
  const [funnel] = await db<{ id: string }[]>`
    insert into funnels (agency_id, sub_account_id, name, type) values (${account!.agency_id}, ${subAccountId}, 'Free guide', 'blank') returning id`;
  await db`
    insert into funnel_steps (agency_id, sub_account_id, funnel_id, position, key, name, kind, page_id) values
      (${account!.agency_id}, ${subAccountId}, ${funnel!.id}, 1, 'optin', 'Opt-in', 'page', ${optin}),
      (${account!.agency_id}, ${subAccountId}, ${funnel!.id}, 2, 'thank_you', 'Thank you', 'page', ${thanks})`;

  await page.goto(`/s/${subAccountId}/pages/${thanks}?builder=new`);
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(crumbs.getByRole("link", { name: "Funnels" })).toHaveAttribute("href", `/s/${subAccountId}/funnels`);
  await expect(crumbs.getByRole("link", { name: "Free guide" })).toHaveAttribute("href", `/s/${subAccountId}/funnels/${funnel!.id}`);
  await expect(page.getByRole("link", { name: "Back to Free guide" })).toBeVisible();
  // The switcher lists the funnel's steps in order, the current one ticked.
  await crumbs.getByRole("button", { name: "Switch step" }).click();
  const items = page.getByRole("menuitem");
  await expect(items.nth(0)).toHaveText(/Opt-in/);
  await expect(items.nth(1)).toHaveText(/Thank you/);
  await expect(page.getByRole("menuitem", { name: "All pages" })).toBeVisible();
  await page.keyboard.press("Escape");
  // The Pages panel: the funnel's steps first, then the account's other pages.
  await page.getByRole("button", { name: "Pages", exact: true }).click();
  const steps = page.getByRole("region", { name: "Steps of this funnel" });
  await expect(steps.getByRole("link", { name: /Thank you/ })).toHaveAttribute("aria-current", "page");
  await expect(steps.getByRole("link", { name: /Other page/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Other page/ })).toHaveAttribute("href", `/s/${subAccountId}/pages/${other}`);
  await steps.getByRole("link", { name: /Opt-in/ }).click();
  await page.waitForURL(`**/pages/${optin}`);
  await page.goto(`/s/${subAccountId}/pages/${optin}?builder=new`);
  await expect(page.getByRole("button", { name: "Switch step" })).toHaveText(/Opt-in/);

  // A page in no funnel or website: Pages / its title, as before.
  await page.goto(`/s/${subAccountId}/pages/${other}?builder=new`);
  await expect(page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Pages" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Switch page" })).toHaveText(/Other page/);
});

test("page builder: Theme sets the page's colours and corners, shown on the canvas and cleared again", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderLook");
  const pageId = await newPage(page, subAccountId, "Look page", "look-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Look page", description: "" },
    root: [{ id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "b1", type: "button", props: { label: "Join now", href: "#", variant: "primary" } }] }] }] }],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await expect(canvas.locator(".asr-btn-primary")).toBeVisible();
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  const look = page.getByRole("region", { name: "Colours and corners" });
  await look.getByLabel("Background").fill("#fafaf9");
  await look.getByLabel("Button corners").fill("0");
  const theme = async () => (await db<{ theme: { tokens?: Record<string, unknown> } }[]>`select content -> 'theme' as theme from pages where id = ${pageId}`)[0]!.theme;
  await eventually(async () => (await theme()).tokens?.buttonRadius === 0 && (await theme()).tokens?.background === "#fafaf9", "colours and corners saved");
  // The canvas shows them: square button corners.
  await expect(canvas.locator(".asr-btn-primary")).toHaveCSS("border-radius", "0px");
  // Clear goes back to the page's own look.
  await look.getByRole("button", { name: "Clear background" }).click();
  await look.getByRole("button", { name: "Clear button corners" }).click();
  await eventually(async () => (await theme()).tokens === undefined, "tokens cleared");
  await expect(canvas.locator(".asr-btn-primary")).not.toHaveCSS("border-radius", "0px");
});

test("page builder: Tabs hold any element, switch on the canvas and on the live page without script", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderTabs");
  const pageId = await newPage(page, subAccountId, "Tabs page", "tabs-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Tabs page", description: "" },
    root: [{ id: "s1", type: "section", props: { style: { padding: [64, 0, 64, 0] } }, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [] }] }] }],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  const node = (type: string) => canvas.locator(`[data-node-type="${type}"]`);
  await expect(node("column")).toHaveCount(1);

  // Tabs from the library into the column: three tabs, the first one open.
  await dragTo(page, page.locator('[data-element="tabs"]'), node("column").first());
  await expect(node("tab")).toHaveCount(3);
  await expect(node("tab").nth(0)).toBeVisible();
  await expect(node("tab").nth(1)).toBeHidden();

  // A tab's name opens it and selects it (the selected Tabs' toolbar sits in the strip above, not over the names); a
  // button goes into its panel.
  await canvas.locator(".asr-tab-l").nth(1).click();
  await expect(node("tab").nth(1)).toBeVisible();
  await expect(node("tab").nth(0)).toBeHidden();
  await expect(page.getByRole("tab", { name: "content" })).toBeVisible();
  await page.locator('[id^="f-"][id$="-label"]').fill("Pricing");
  await expect(canvas.locator(".asr-tab-l").nth(1)).toHaveText("Pricing");
  await dragTo(page, page.locator('[data-element="button"]'), node("tab").nth(1));
  await expect(node("tab").nth(1).locator('[data-node-type="button"]')).toHaveCount(1);

  // Add tab on the Tabs' panel.
  await page.getByRole("navigation", { name: "Selected part" }).getByRole("button", { name: "Tabs" }).click();
  await page.getByRole("button", { name: "Add tab" }).click();
  await expect(node("tab")).toHaveCount(4);
  await expect(node("tab").nth(3)).toBeVisible();
  await eventually(async () => {
    const group = find((await storedRoot(pageId)).root!, (n) => n.type === "tab_group");
    return group?.children?.map((t) => t.props.label).join() === "First tab,Pricing,Third tab,Tab 4" && !!group.children[1]?.children?.some((n) => n.type === "button");
  }, "the tabs saved");

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  // The live page: the first tab open; a name opens its panel (radio buttons and CSS, no script needed).
  const live = await browser.newPage({ javaScriptEnabled: false });
  await live.goto(`/p/${subAccountId}/tabs-page`);
  const panels = live.locator(".asr-tab");
  await expect(panels).toHaveCount(4);
  await expect(panels.nth(0)).toBeVisible();
  await expect(live.getByRole("link", { name: "Get started" })).toBeHidden();
  await live.locator(".asr-tab-l", { hasText: "Pricing" }).click();
  await expect(panels.nth(1)).toBeVisible();
  await expect(panels.nth(0)).toBeHidden();
  await expect(live.getByRole("link", { name: "Get started" })).toBeVisible();
  await live.close();
});

test("page builder: an Accordion's items hold any element and open on the canvas and the live page without script", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderAccordion");
  const pageId = await newPage(page, subAccountId, "Accordion page", "accordion-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Accordion page", description: "" },
    root: [{ id: "s1", type: "section", props: { style: { padding: [64, 0, 64, 0] } }, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [] }] }] }],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  const node = (type: string) => canvas.locator(`[data-node-type="${type}"]`);
  const body = (i: number) => node("accordion_item").nth(i).locator(".asr-acc-b");
  await expect(node("column")).toHaveCount(1);

  // Accordion from the library: three items, the first one open.
  await dragTo(page, page.locator('[data-element="accordion"]'), node("column").first());
  await expect(node("accordion_item")).toHaveCount(3);
  await expect(body(0)).toBeVisible();
  await expect(body(2)).toBeHidden();

  // Clicking an item's title selects and opens it; one open at a time closes the first.
  await node("accordion_item").nth(2).locator(".asr-acc-s").click();
  await expect(body(2)).toBeVisible();
  await expect(body(0)).toBeHidden();
  await page.locator('[id^="f-"][id$="-title"]').fill("How do I book?");
  await expect(node("accordion_item").nth(2).locator(".asr-acc-s")).toHaveText("How do I book?");
  await dragTo(page, page.locator('[data-element="button"]'), body(2));
  await expect(body(2).locator('[data-node-type="button"]')).toHaveCount(1);

  // Add item on the Accordion's panel.
  await page.getByRole("navigation", { name: "Selected part" }).getByRole("button", { name: "Accordion" }).click();
  await page.getByRole("button", { name: "Add item" }).click();
  await expect(node("accordion_item")).toHaveCount(4);
  await eventually(async () => {
    const acc = find((await storedRoot(pageId)).root!, (n) => n.type === "accordion");
    return acc?.children?.map((t) => t.props.title).join() === "First question,Second question,How do I book?,Item 4" && !!acc.children[2]?.children?.some((n) => n.type === "button");
  }, "the accordion saved");

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  // The live page: <details>, the first item open; a title opens its item and closes the other.
  const live = await browser.newPage({ javaScriptEnabled: false });
  await live.goto(`/p/${subAccountId}/accordion-page`);
  const items = live.locator("details.asr-acc-i");
  await expect(items).toHaveCount(4);
  await expect(items.nth(0)).toHaveAttribute("open", "");
  await expect(live.getByRole("link", { name: "Get started" })).toBeHidden();
  await live.getByText("How do I book?").click();
  await expect(live.getByRole("link", { name: "Get started" })).toBeVisible();
  await expect(items.nth(0)).not.toHaveAttribute("open", "");
  await live.close();
});

test("page builder: an entrance animation plays when its part scrolls into view, nothing stays hidden without script, a button hover effect and a background video", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderAnimation");
  const pageId = await newPage(page, subAccountId, "Animation page", "animation-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Animation page", description: "" },
    root: [
      {
        id: "s1",
        type: "section",
        props: {},
        children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "top", type: "heading", props: { text: "At the top", level: 1 } }, { id: "btn", type: "button", props: { label: "Hover me", href: "https://example.com/" } }, { id: "gap", type: "spacer", props: { height: 1000 } }, { id: "gap2", type: "spacer", props: { height: 1000 } }, { id: "low", type: "heading", props: { text: "Further down", level: 2 } }] }] }],
      },
    ],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await canvas.getByText("Further down").click();
  await page.getByRole("tab", { name: "advanced" }).click();
  await page.locator('[id$="-in"][id^="an-"]').selectOption("fade-up");
  await page.locator('[id$="-dur"][id^="an-"]').fill("0.4");
  await page.locator('[id$="-loop"][id^="an-"]').selectOption("pulse");
  await expect(canvas.locator('[data-node-id="low"]')).toHaveClass(/asr-anim/);
  await eventually(async () => {
    const low = find((await storedRoot(pageId)).root!, (n) => n.id === "low");
    const a = low?.props.animation as Record<string, unknown> | undefined;
    return a?.entrance === "fade-up" && a.duration === 0.4 && a.loop === "pulse" && Object.keys(a).length === 3;
  }, "the animation saved");
  // A background video on the section, under Style.
  await page.getByRole("navigation", { name: "Selected part" }).getByRole("button", { name: "Section" }).click();
  await page.getByRole("tab", { name: "style" }).click();
  await page.locator('[id$="-bgVideo"]').fill("https://cdn.example.com/loop.mp4");
  await expect(canvas.locator('[data-node-id="s1"]>.asr-bgv video')).toHaveCount(1);

  // A button's hover effect.
  await canvas.getByText("Hover me").click();
  await page.getByRole("tab", { name: "advanced" }).click();
  await page.locator('[id^="hv-"][id$="-effect"]').selectOption("grow");
  await page.locator('[id^="hv-"][id$="-dur"]').fill("0.1");
  await eventually(async () => {
    const h = find((await storedRoot(pageId)).root!, (n) => n.id === "btn")?.props.hover as Record<string, unknown> | undefined;
    return h?.effect === "grow" && h.duration === 0.1;
  }, "the hover effect saved");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  // With script: held at its first frame until it's on screen, then played.
  const live = await browser.newPage();
  await live.goto(`/p/${subAccountId}/animation-page`);
  const low = live.locator(".n-low");
  await expect(low).toHaveClass(/asr-anim/);
  await expect(live.getByText("At the top")).toBeVisible();
  await expect(low).not.toHaveClass(/asr-on/);
  expect(await low.evaluate((el) => getComputedStyle(el).opacity)).toBe("0");
  await low.scrollIntoViewIfNeeded();
  await expect(low).toHaveClass(/asr-on/);
  await expect.poll(() => low.evaluate((el) => el.getAnimations().find((a) => (a as CSSAnimation).animationName === "asr-in-fade-up")?.playState ?? "finished")).toBe("finished");
  expect(await low.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
  const video = live.locator(".n-s1>.asr-bgv video");
  await expect(video).toHaveAttribute("src", "https://cdn.example.com/loop.mp4");
  expect(await video.evaluate((v: HTMLVideoElement) => [v.muted, v.autoplay, v.loop, v.playsInline].join())).toBe("true,true,true,true");
  const btn = live.locator(".n-btn>.asr-btn");
  await btn.scrollIntoViewIfNeeded();
  await btn.hover();
  await expect.poll(() => btn.evaluate((el) => getComputedStyle(el).transform)).toBe("matrix(1.08, 0, 0, 1.08, 0, 0)");
  await live.close();

  // Without script the animation just plays on load.
  const plain = await browser.newPage({ javaScriptEnabled: false });
  await plain.goto(`/p/${subAccountId}/animation-page`);
  await plain.waitForTimeout(800);
  expect(await plain.locator(".n-low").evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
  await plain.close();
});

test("page builder: a button shows a hidden part and hides another on click", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderToggle");
  const pageId = await newPage(page, subAccountId, "Toggle page", "toggle-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Toggle page", description: "" },
    root: [
      {
        id: "s1",
        type: "section",
        props: {},
        children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "intro", type: "heading", props: { text: "Read the intro", level: 2 } }, { id: "more", type: "paragraph", props: { html: "<p>The full story</p>" }, hidden: { desktop: true, tablet: true, mobile: true } }, { id: "btn", type: "button", props: { label: "Read more", href: "https://example.com/" } }] }] }],
      },
    ],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await canvas.getByText("Read more").click();
  await page.getByRole("button", { name: "Show or hide parts on click…" }).click();
  await page.locator('[id$="-hide"][id^="tg-"]').selectOption({ label: "Headline: Read the intro" });
  await page.locator('[id$="-show"][id^="tg-"]').selectOption({ label: "Paragraph: The full story" });
  await eventually(async () => {
    const t = find((await storedRoot(pageId)).root!, (n) => n.id === "btn")?.props.toggle as { show?: string[]; hide?: string[] } | undefined;
    return t?.show?.join() === "more" && t.hide?.join() === "intro";
  }, "the button's show and hide saved");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const live = await browser.newPage();
  await live.goto(`/p/${subAccountId}/toggle-page`);
  await expect(live.getByText("Read the intro")).toBeVisible();
  await expect(live.getByText("The full story")).toBeHidden();
  await live.getByRole("button", { name: "Read more" }).click();
  await expect(live.getByText("The full story")).toBeVisible();
  await expect(live.getByText("Read the intro")).toBeHidden();
  expect(live.url()).toContain("/p/");
  await live.close();
});

test("page builder: the page's custom CSS shows on the canvas and the live page, and CSS that loads files isn't saved", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderCss");
  const pageId = await newPage(page, subAccountId, "Css page", "css-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Css page", description: "" },
    root: [{ id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "b1", type: "button", props: { label: "Join now", href: "#", variant: "primary" } }] }] }] }],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await expect(canvas.locator(".n-b1")).toBeVisible();
  await page.getByRole("button", { name: "Theme", exact: true }).click();
  const field = page.getByLabel("Custom CSS");
  const stored = async () => (await db<{ css: string | null }[]>`select content ->> 'customCss' as css from pages where id = ${pageId}`)[0]!.css;
  await field.fill(".n-b1{opacity:.5}");
  await eventually(async () => (await stored()) === ".n-b1{opacity:.5}", "the custom CSS saved");
  await expect(canvas.locator(".n-b1")).toHaveCSS("opacity", "0.5");
  // CSS that loads a file: the field says why, and the page keeps the last CSS that could be used.
  await field.fill(".n-b1{opacity:.5;background:url(https://example.com/a.png)}");
  await expect(page.getByText("Custom CSS can't load files")).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await stored()).toBe(".n-b1{opacity:.5}");
  await field.fill(".n-b1{opacity:.5}");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const live = await browser.newPage();
  await live.goto(`/p/${subAccountId}/css-page`);
  await expect(live.getByText("Join now")).toBeVisible();
  await expect(live.locator(".n-b1")).toHaveCSS("opacity", "0.5");
  await live.close();
});

test("page builder: a text shadow, a rotation and a slant show on the canvas and the live page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderShadow");
  const pageId = await newPage(page, subAccountId, "Shadow page", "shadow-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Shadow page", description: "" },
    root: [{ id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "h1", type: "heading", props: { text: "Tilted title", level: 2 } }] }] }] }],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await canvas.getByText("Tilted title").click();
  await page.getByRole("tab", { name: "style" }).click();
  await page.locator('[id^="s-"][id$="-textShadow"]').selectOption("strong");
  await page.locator('[id^="s-"][id$="-rotate"]').fill("-3");
  await page.locator('[id^="s-"][id$="-skewX"]').fill("-10");
  await eventually(async () => {
    const s = find((await storedRoot(pageId)).root!, (n) => n.id === "h1")?.props.style as { textShadow?: string; rotate?: number; skewX?: number } | undefined;
    return s?.textShadow === "strong" && s.rotate === -3 && s.skewX === -10;
  }, "the text shadow, rotation and slant saved");
  await expect(canvas.locator(".n-h1")).toHaveCSS("rotate", "-3deg");
  await expect(canvas.locator(".n-h1")).not.toHaveCSS("transform", "none");
  await expect(canvas.locator(".n-h1 .asr-h")).not.toHaveCSS("text-shadow", "none");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();
  const live = await browser.newPage();
  await live.goto(`/p/${subAccountId}/shadow-page`);
  await expect(live.locator(".n-h1")).toHaveCSS("rotate", "-3deg");
  // skew(-10deg, 0): matrix(1, 0, tan(-10deg), 1, 0, 0).
  await expect(live.locator(".n-h1")).toHaveCSS("transform", /^matrix\(1, 0, -0\.176/);
  await expect(live.locator(".n-h1 .asr-h")).not.toHaveCSS("text-shadow", "none");
  await live.close();
});

test("page builder: video options: a cover until play, autoplay and loop on the player, and a sticky player when scrolled past", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderVideo");
  const pageId = await newPage(page, subAccountId, "Video page", "video-page", []);
  const col = (id: string, children: unknown[]) => ({ id: `r-${id}`, type: "row", props: {}, children: [{ id: `c-${id}`, type: "column", props: {}, children }] });
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Video page", description: "" },
    root: [
      {
        id: "s1",
        type: "section",
        props: {},
        children: [
          col("a", [{ id: "v1", type: "video_embed", props: { url: "https://youtu.be/dQw4w9WgXcQ" } }]),
          col("b", [{ id: "v2", type: "video_embed", props: { url: "https://youtu.be/dQw4w9WgXcQ", sticky: true } }]),
          col("c", [{ id: "gap", type: "spacer", props: { height: 1000 } }, { id: "gap2", type: "spacer", props: { height: 1000 } }]),
        ],
      },
    ],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await canvas.locator(".n-v1").click();
  await page.getByLabel("Autoplay (muted)").check();
  await page.getByLabel("Loop").check();
  await eventually(async () => {
    const p = find((await storedRoot(pageId)).root!, (n) => n.id === "v1")?.props as { autoplay?: boolean; loop?: boolean } | undefined;
    return p?.autoplay === true && p.loop === true;
  }, "autoplay and loop saved");
  await expect(canvas.locator(".n-v1 iframe")).toHaveAttribute("src", /autoplay=1.*mute=1|mute=1.*autoplay=1/);
  // A cover instead: autoplay off, then an image.
  await page.getByLabel("Autoplay (muted)").uncheck();
  await page.locator('[id$="-cover"]').fill("https://cdn.example.com/cover.jpg");
  await expect(canvas.locator(".n-v1 .asr-vid-cover img")).toHaveAttribute("src", "https://cdn.example.com/cover.jpg");
  await expect(canvas.locator(".n-v1 iframe")).toHaveCount(0);
  await eventually(async () => (find((await storedRoot(pageId)).root!, (n) => n.id === "v1")?.props as { cover?: string }).cover === "https://cdn.example.com/cover.jpg", "the cover saved");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const live = await browser.newPage();
  await live.goto(`/p/${subAccountId}/video-page`);
  await expect(live.locator(".n-v1 iframe")).toHaveCount(0);
  await live.getByRole("button", { name: "Play the video" }).click();
  await expect(live.locator(".n-v1 iframe")).toHaveAttribute("src", /autoplay=1/);
  await expect(live.locator(".n-v1 iframe")).toHaveAttribute("src", /loop=1/);
  // Scrolled past the sticky one: it keeps playing in a corner, until closed.
  await expect(live.locator(".n-v2 .asr-vid-pin")).toHaveCount(0);
  await live.locator(".n-v2").scrollIntoViewIfNeeded();
  await live.mouse.wheel(0, 1500);
  await expect(live.locator(".n-v2 .asr-vid-pin")).toBeVisible();
  await live.getByRole("button", { name: "Close the small player" }).click();
  await expect(live.locator(".n-v2 .asr-vid-pin")).toHaveCount(0);
  await live.close();
});

test("page builder: an icon from the larger set, picked by search, shows on the canvas and the live page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderIcons");
  const pageId = await newPage(page, subAccountId, "Icon page", "icon-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Icon page", description: "" },
    root: [{ id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "i1", type: "icon", props: { icon: "star" } }, { id: "l1", type: "list", props: { items: ["Fast delivery"] } }] }] }] }],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await canvas.locator(".n-i1").click();
  await page.locator('[id$="-icon"]').click();
  await page.getByLabel("Search icons").fill("gift");
  await page.getByRole("option", { name: "gift", exact: true }).click();
  await eventually(async () => find((await storedRoot(pageId)).root!, (n) => n.id === "i1")?.props.icon === "gift", "the icon saved");
  await expect(canvas.locator(".n-i1 .asr-i-gift")).toBeVisible();
  await expect(canvas.locator(".n-i1 .asr-i-gift")).toHaveCSS("mask-image", /data:image\/svg\+xml/);
  // A list marker from the set too.
  await canvas.getByText("Fast delivery").click();
  await page.locator('[id$="-marker"]').click();
  await page.getByLabel("Search icons").fill("truck");
  await page.getByRole("option", { name: "truck", exact: true }).click();
  await eventually(async () => find((await storedRoot(pageId)).root!, (n) => n.id === "l1")?.props.marker === "truck", "the marker saved");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const live = await browser.newPage();
  await live.goto(`/p/${subAccountId}/icon-page`);
  await expect(live.locator(".n-i1 .asr-i-gift")).toBeVisible();
  await expect(live.locator(".n-i1 .asr-i-gift")).toHaveCSS("mask-image", /data:image\/svg\+xml/);
  await expect(live.locator(".n-l1 .asr-i-truck")).toHaveCSS("mask-image", /data:image\/svg\+xml/);
  await live.close();
});

test("page builder: a fixed (parallax) background and an image that opens full screen on click", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderZoom");
  const pageId = await newPage(page, subAccountId, "Zoom page", "zoom-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Zoom page", description: "" },
    root: [
      {
        id: "s1",
        type: "section",
        props: { style: { backgroundImage: "https://cdn.example.com/bg.jpg", minHeight: 400 } },
        children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "pic", type: "picture", props: { src: "https://cdn.example.com/a.jpg", alt: "A team photo", aspect: "16/9" } }] }] }],
      },
    ],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await canvas.locator(".n-pic").click();
  await page.getByLabel("Click to enlarge (full screen)").check();
  await eventually(async () => (find((await storedRoot(pageId)).root!, (n) => n.id === "pic")?.props as { zoom?: boolean }).zoom === true, "zoom saved");
  // No enlarging while editing: a click selects.
  await expect(canvas.locator(".n-pic .asr-zoom")).toHaveCount(0);
  await page.getByRole("navigation", { name: "Selected part" }).getByRole("button", { name: "Section" }).click();
  await page.getByRole("tab", { name: "style" }).click();
  await page.getByLabel("Fixed while scrolling (parallax)").check();
  await expect.poll(() => canvas.locator('[data-node-id="s1"]').evaluate((el) => getComputedStyle(el).backgroundAttachment)).toBe("fixed");
  await eventually(async () => (find((await storedRoot(pageId)).root!, (n) => n.id === "s1")?.props.style as { backgroundFixed?: boolean }).backgroundFixed === true, "fixed saved");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const live = await browser.newPage();
  await live.goto(`/p/${subAccountId}/zoom-page`);
  await expect.poll(() => live.locator(".n-s1").evaluate((el) => getComputedStyle(el).backgroundAttachment)).toBe("fixed");
  await live.getByRole("button", { name: "Enlarge: A team photo" }).click();
  const box = live.getByRole("dialog", { name: "A team photo" });
  await expect(box.locator("img")).toHaveAttribute("src", "https://cdn.example.com/a.jpg");
  await live.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await live.getByRole("button", { name: "Enlarge: A team photo" }).click();
  await live.getByRole("button", { name: "Close" }).click();
  await expect(box).toHaveCount(0);
  await live.close();
  // A phone (touch) scrolls the background normally.
  const phone = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const p2 = await phone.newPage();
  await p2.goto(`/p/${subAccountId}/zoom-page`);
  expect(await p2.locator(".n-s1").evaluate((el) => getComputedStyle(el).backgroundAttachment)).toBe("scroll");
  await phone.close();
});

test("page builder: a paragraph's words get a colour and a highlight that show on the live page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderWordColour");
  const pageId = await newPage(page, subAccountId, "Colour page", "colour-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Colour page", description: "" },
    root: [{ id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "p1", type: "paragraph", props: { html: "<p>Get results fast</p>" } }] }] }] }],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await canvas.locator(".n-p1").click();
  const box = page.getByLabel("Paragraph text");
  await expect(box).toContainText("Get results fast");
  // "fast" in red.
  await box.press("End");
  for (let i = 0; i < 4; i++) await box.press("Shift+ArrowLeft");
  await page.getByRole("button", { name: "Text colour", exact: true }).click();
  await page.getByRole("button", { name: "Colour #ef4444" }).click();
  // "Get" highlighted.
  await box.press("Home");
  for (let i = 0; i < 3; i++) await box.press("Shift+ArrowRight");
  await page.getByRole("button", { name: "Highlight", exact: true }).click();
  await page.getByRole("button", { name: "Highlight #fef08a" }).click();
  await expect(canvas.locator(".n-p1 span")).toHaveCSS("color", "rgb(239, 68, 68)");
  await eventually(async () => {
    const html = String(find((await storedRoot(pageId)).root!, (n) => n.id === "p1")?.props.html ?? "");
    return html.includes('<span style="color:#ef4444">fast</span>') && html.includes('<mark style="background-color:#fef08a">Get</mark>');
  }, "the colour and highlight saved");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const live = await browser.newPage();
  await live.goto(`/p/${subAccountId}/colour-page`);
  await expect(live.locator(".n-p1 span")).toHaveText("fast");
  await expect(live.locator(".n-p1 span")).toHaveCSS("color", "rgb(239, 68, 68)");
  await expect(live.locator(".n-p1 mark")).toHaveCSS("background-color", "rgb(254, 240, 138)");
  await live.close();
});

test("page builder: a headline's word gets a colour; the page keeps its plain words for search", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderHeadColour");
  const pageId = await newPage(page, subAccountId, "Headline page", "headline-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Headline page", description: "" },
    root: [{ id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "hd", type: "heading", props: { text: "Get paid clients", level: 1 } }] }] }] }],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await canvas.locator(".n-hd").click();
  const box = page.getByLabel("Headline text");
  await expect(box).toContainText("Get paid clients");
  await box.press("Home");
  for (let i = 0; i < 4; i++) await box.press("ArrowRight");
  for (let i = 0; i < 4; i++) await box.press("Shift+ArrowRight");
  await page.getByRole("button", { name: "Text colour", exact: true }).click();
  await page.getByRole("button", { name: "Colour #ef4444" }).click();
  await expect(canvas.locator(".n-hd h1 span")).toHaveCSS("color", "rgb(239, 68, 68)");
  await eventually(async () => {
    const p = find((await storedRoot(pageId)).root!, (n) => n.id === "hd")?.props as { html?: string; text?: string };
    return p.html === 'Get <span style="color:#ef4444">paid</span> clients' && p.text === "Get paid clients";
  }, "the formatted headline saved with its plain words");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const live = await browser.newPage();
  await live.goto(`/p/${subAccountId}/headline-page`);
  await expect(live.getByRole("heading", { level: 1, name: "Get paid clients" })).toBeVisible();
  await expect(live.locator(".n-hd h1 span")).toHaveCSS("color", "rgb(239, 68, 68)");
  await live.close();
});

test("page builder: a paragraph and a formatted headline are edited in place on the canvas, with a floating toolbar", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderInPlace");
  const pageId = await newPage(page, subAccountId, "In place page", "in-place-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "In place page", description: "" },
    root: [
      {
        id: "s1",
        type: "section",
        props: {},
        children: [
          {
            id: "r1",
            type: "row",
            props: {},
            children: [
              {
                id: "c1",
                type: "column",
                props: {},
                children: [
                  { id: "hd", type: "heading", props: { text: "Get paid clients", html: 'Get <span style="color:#ef4444">paid</span> clients', level: 1 } },
                  { id: "pg", type: "paragraph", props: { html: "<p>Start today</p>" } },
                ],
              },
            ],
          },
        ],
      },
    ],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');

  // A click selects the paragraph; a second click edits it where it is.
  await canvas.locator(".n-pg").click();
  await expect(page.getByLabel("Paragraph text")).toContainText("Start today");
  await canvas.locator(".n-pg").click();
  const para = canvas.getByLabel("Paragraph text");
  await expect(para).toBeFocused();
  await para.press("End");
  await para.pressSequentially(" now");
  for (let i = 0; i < 3; i++) await para.press("Shift+ArrowLeft");
  await canvas.getByRole("toolbar", { name: "Text formatting" }).getByRole("button", { name: "Bold" }).click();
  await expect(canvas.locator(".n-pg strong")).toHaveText("now");
  await para.press("Escape");
  await expect(canvas.getByLabel("Paragraph text")).toHaveCount(0);
  await expect(canvas.locator(".n-pg")).toContainText("Start today now");
  await eventually(async () => (find((await storedRoot(pageId)).root!, (n) => n.id === "pg")?.props as { html?: string }).html === "<p>Start today <strong>now</strong></p>", "the paragraph edited on the canvas saved");

  // A formatted headline: a double click edits it in place, keeping its word colour.
  // Near its right edge: the selected paragraph's toolbar sits over the headline's left side.
  const hb = (await canvas.locator(".n-hd").boundingBox())!;
  await canvas.locator(".n-hd").dblclick({ position: { x: hb.width - 12, y: hb.height / 2 } });
  const head = canvas.getByLabel("Headline text");
  await expect(head).toBeFocused();
  await expect(head.locator("span")).toHaveCSS("color", "rgb(239, 68, 68)");
  await head.press("End");
  await head.pressSequentially(" fast");
  await canvas.locator(".n-pg").click();
  await expect(canvas.getByLabel("Headline text")).toHaveCount(0);
  await expect(canvas.locator(".n-hd h1")).toHaveText("Get paid clients fast");
  await eventually(async () => {
    const p = find((await storedRoot(pageId)).root!, (n) => n.id === "hd")?.props as { html?: string; text?: string };
    return p.html === 'Get <span style="color:#ef4444">paid</span> clients fast' && p.text === "Get paid clients fast";
  }, "the headline edited on the canvas saved with its plain words");
});

test("page builder: a plain headline gets a word colour on the canvas; the cursor goes where it was clicked", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderHeadCanvas");
  const pageId = await newPage(page, subAccountId, "Head canvas page", "head-canvas-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Head canvas page", description: "" },
    root: [{ id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "hd", type: "heading", props: { text: "Get paid clients", level: 1 } }] }] }] }],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');

  // The first click selects it and types plain words; a click again (here at its start) opens the rich text box there,
  // keeping what was typed.
  await canvas.locator(".n-hd h1").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" now");
  await canvas.locator(".n-hd h1").click({ position: { x: 2, y: 12 } });
  const head = canvas.getByLabel("Headline text");
  await expect(head).toBeFocused();
  await expect(head).toHaveText("Get paid clients now");
  await head.pressSequentially("Go ");
  await expect(head).toHaveText("Go Get paid clients now");
  // The cursor is after "Go ": select "Go".
  await head.press("ArrowLeft");
  for (let i = 0; i < 2; i++) await head.press("Shift+ArrowLeft");
  await canvas.getByRole("toolbar", { name: "Text formatting" }).getByRole("button", { name: "Text colour", exact: true }).click();
  await canvas.getByRole("button", { name: "Colour #ef4444" }).click();
  await head.press("Escape");
  await expect(canvas.getByLabel("Headline text")).toHaveCount(0);
  await expect(canvas.locator(".n-hd h1 span")).toHaveCSS("color", "rgb(239, 68, 68)");
  await eventually(async () => {
    const p = find((await storedRoot(pageId)).root!, (n) => n.id === "hd")?.props as { html?: string; text?: string };
    return p.html === '<span style="color:#ef4444">Go</span> Get paid clients now' && p.text === "Go Get paid clients now";
  }, "the headline coloured on the canvas saved with its plain words");
});

test("page builder: the right-click menu copies one part's style to others; Enter and the toolbar's Edit text edit in place", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderMenu");
  const pageId = await newPage(page, subAccountId, "Menu page", "menu-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Menu page", description: "" },
    root: [
      {
        id: "s1",
        type: "section",
        props: {},
        children: [
          {
            id: "r1",
            type: "row",
            props: {},
            children: [
              {
                id: "c1",
                type: "column",
                props: {},
                children: [
                  { id: "hd", type: "heading", props: { text: "Get paid clients", level: 2, style: { color: "#ef4444", fontSize: 48 } }, responsive: { mobile: { style: { fontSize: 30 } } } },
                  { id: "pg", type: "paragraph", props: { html: "<p>First words</p>", anchor: "first" } },
                  { id: "pg2", type: "paragraph", props: { html: "<p>Second words</p>" } },
                ],
              },
            ],
          },
        ],
      },
    ],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  const menu = canvas.getByRole("menu", { name: "Part actions" });

  // Nothing copied yet: Paste style is off. Escape closes the menu.
  await canvas.locator(".n-hd").click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Paste style" })).toBeDisabled();
  await expect(menu.getByRole("menuitem", { name: "Edit text" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // Copy the headline's style; paste it on a paragraph from the menu, and on another with Ctrl+Alt+V.
  await canvas.locator(".n-hd").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Copy style" }).click();
  await expect(menu).toHaveCount(0);
  await canvas.locator(".n-pg").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Paste style" }).click();
  await expect(canvas.locator(".n-pg")).toHaveCSS("color", "rgb(239, 68, 68)");
  await canvas.locator(".n-pg2").click();
  await page.keyboard.press("Control+Alt+V");
  await expect(canvas.locator(".n-pg2")).toHaveCSS("font-size", "48px");
  await eventually(async () => {
    const root = (await storedRoot(pageId)).root!;
    const pg = find(root, (n) => n.id === "pg")!;
    const pg2 = find(root, (n) => n.id === "pg2")!;
    return (
      JSON.stringify(pg.props.style) === JSON.stringify({ color: "#ef4444", fontSize: 48 }) &&
      pg.props.anchor === "first" &&
      (pg.responsive?.mobile?.style as { fontSize?: number } | undefined)?.fontSize === 30 &&
      (pg2.props.style as { fontSize?: number } | undefined)?.fontSize === 48
    );
  }, "the copied style saved on both paragraphs, their own settings kept");

  // Enter edits the selected paragraph in place; the toolbar's Edit text edits the headline.
  await page.keyboard.press("Enter");
  await expect(canvas.getByLabel("Paragraph text")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(canvas.getByLabel("Paragraph text")).toHaveCount(0);
  await canvas.locator(".n-hd").click({ button: "right" });
  await page.keyboard.press("Escape");
  await canvas.getByRole("toolbar", { name: /tools$/ }).getByRole("button", { name: "Edit text" }).click();
  await expect(canvas.getByLabel("Headline text")).toBeFocused();
});

test("page builder: Alt+arrow keys and the right-click menu move a part up and down among its neighbours", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderMoveBy");
  const pageId = await newPage(page, subAccountId, "Move page", "move-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Move page", description: "" },
    root: [
      {
        id: "s1",
        type: "section",
        props: {},
        children: [
          {
            id: "r1",
            type: "row",
            props: {},
            children: [
              {
                id: "c1",
                type: "column",
                props: {},
                children: [
                  { id: "hd", type: "heading", props: { text: "Headline", level: 2 } },
                  { id: "pa", type: "paragraph", props: { html: "<p>Paragraph A</p>" } },
                  { id: "pb", type: "paragraph", props: { html: "<p>Paragraph B</p>" } },
                ],
              },
            ],
          },
        ],
      },
    ],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  const order = () => canvas.locator(".n-c1 [data-node-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-node-id")));
  const stored = async () => (find((await storedRoot(pageId)).root!, (n) => n.id === "c1")!.children ?? []).map((n) => n.id).join(",");

  await canvas.locator(".n-pb").click();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(order).toEqual(["hd", "pb", "pa"]);

  const menu = canvas.getByRole("menu", { name: "Part actions" });
  // Near its right edge: the selected paragraph's toolbar sits over the headline's left side.
  const hb = (await canvas.locator(".n-hd").boundingBox())!;
  await canvas.locator(".n-hd").click({ button: "right", position: { x: hb.width - 12, y: hb.height / 2 } });
  await expect(menu.getByRole("menuitem", { name: "Move up" })).toBeDisabled();
  await menu.getByRole("menuitem", { name: "Move down" }).click();
  await expect.poll(order).toEqual(["pb", "hd", "pa"]);
  await eventually(async () => (await stored()) === "pb,hd,pa", "the new order saved");

  // Undo puts it back.
  await page.keyboard.press("Control+z");
  await expect.poll(order).toEqual(["hd", "pb", "pa"]);

  // The same menu on a part in Layers: it selects the part, and Move down moves it.
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  await page.locator('[data-layer-id="hd"]').click({ button: "right" });
  const layersMenu = page.getByRole("menu", { name: "Part actions" });
  await expect(layersMenu.getByRole("menuitem", { name: "Edit text" })).toBeFocused();
  await expect(page.locator('[data-layer-id="hd"]')).toHaveAttribute("aria-selected", "true");
  await layersMenu.getByRole("menuitem", { name: "Move down" }).click();
  await expect(layersMenu).toBeHidden();
  await expect.poll(order).toEqual(["pb", "hd", "pa"]);
  // Escape and a press elsewhere close it.
  await page.locator('[data-layer-id="pa"]').click({ button: "right" });
  await page.keyboard.press("Escape");
  await expect(layersMenu).toBeHidden();
  await page.locator('[data-layer-id="pa"]').click({ button: "right" });
  await page.getByRole("tree", { name: "Layers" }).locator("xpath=..").locator("p").first().click();
  await expect(layersMenu).toBeHidden();
});

test("page builder: Shift+click selects several parts; delete, duplicate and undo act on all of them", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderMulti");
  const pageId = await newPage(page, subAccountId, "Multi page", "multi-page", []);
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Multi page", description: "" },
    root: [
      {
        id: "s1",
        type: "section",
        props: {},
        children: [
          {
            id: "r1",
            type: "row",
            props: {},
            children: [
              {
                id: "c1",
                type: "column",
                props: {},
                children: [
                  { id: "hd", type: "heading", props: { text: "Headline", level: 2 } },
                  { id: "pa", type: "paragraph", props: { html: "<p>Paragraph A</p>" } },
                  { id: "pb", type: "paragraph", props: { html: "<p>Paragraph B</p>" } },
                ],
              },
            ],
          },
        ],
      },
    ],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  const order = () => canvas.locator(".n-c1 [data-node-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-node-id")));
  const stored = async () => (find((await storedRoot(pageId)).root!, (n) => n.id === "c1")!.children ?? []).map((n) => n.id).join(",");
  const bar = page.locator("[data-multi-select]");

  // On the canvas: click one, Shift+click another.
  await canvas.locator(".n-pa").click();
  await canvas.locator(".n-pb").click({ modifiers: ["Shift"] });
  await expect(bar).toContainText("2 parts selected");
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  await expect(page.locator('[data-layer-id="pa"]')).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-layer-id="pb"]')).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-layer-id="hd"]')).toHaveAttribute("aria-selected", "false");

  // Delete removes both in one step; one undo brings both back.
  await canvas.locator(".n-pb").press("Delete");
  await expect.poll(order).toEqual(["hd"]);
  await eventually(async () => (await stored()) === "hd", "both paragraphs removed");
  await page.keyboard.press("Control+z");
  await expect.poll(order).toEqual(["hd", "pa", "pb"]);

  // In Layers: click, Shift+click, then the right-click menu acts on both.
  await page.locator('[data-layer-id="hd"]').click();
  await page.locator('[data-layer-id="pa"]').click({ modifiers: ["Shift"] });
  await expect(bar).toContainText("2 parts selected");
  await page.locator('[data-layer-id="pa"]').click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Part actions" });
  await expect(menu.getByRole("menuitem", { name: "Move up" })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "Duplicate 2 parts" }).click();
  await expect.poll(async () => (await order()).length).toBe(5);
  const after = await order();
  expect([after[0], after[2], after[4]]).toEqual(["hd", "pa", "pb"]);
  // The copies are the new selection; Shift+click takes one out, Esc clears the selection.
  await expect(bar).toContainText("2 parts selected");
  await page.locator(`[data-layer-id="${after[1]}"]`).click({ modifiers: ["Shift"] });
  await expect(bar).toBeHidden();
  await page.locator('[data-layer-id="hd"]').click({ modifiers: ["Shift"] });
  await expect(bar).toContainText("2 parts selected");
  await page.keyboard.press("Escape");
  await expect(bar).toBeHidden();
  await expect(page.locator('[data-layer-id][aria-selected="true"]')).toHaveCount(0);
  await eventually(async () => (await stored()).split(",").length === 5, "the copies saved");
});

test("page builder: with several parts selected, Style changes, the toolbar and dragging act on all of them", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderMultiStyle");
  const pageId = await newPage(page, subAccountId, "Multi style", "multi-style", []);
  const el = (id: string, type: string, props: Record<string, unknown>) => ({ id, type, props });
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Multi style", description: "" },
    root: [
      {
        id: "s1",
        type: "section",
        props: {},
        children: [
          {
            id: "r1",
            type: "row",
            props: {},
            children: [
              {
                id: "c1",
                type: "column",
                props: {},
                children: [el("hd", "heading", { text: "Headline", level: 2 }), el("pa", "paragraph", { html: "<p>Paragraph A</p>" }), el("pb", "paragraph", { html: "<p>Paragraph B</p>" }), el("bt", "button", { label: "Go", href: "" })],
              },
            ],
          },
        ],
      },
    ],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  const order = () => canvas.locator(".n-c1 [data-node-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-node-id")));
  const stored = async (id: string) => find((await storedRoot(pageId)).root!, (n) => n.id === id)!;

  // Headline + paragraph A: Align = Centre in Style goes to both.
  await canvas.locator(".n-hd").click();
  await canvas.locator(".n-pa").click({ modifiers: ["Shift"] });
  await expect(page.locator("[data-multi-select]")).toContainText("Style changes apply to all 2");
  await page.getByRole("tab", { name: "style" }).click();
  await page.getByRole("radiogroup", { name: "Align" }).getByRole("radio", { name: "Centre" }).click();
  await expect(canvas.locator(".n-hd")).toHaveCSS("text-align", "center");
  await expect(canvas.locator(".n-pa")).toHaveCSS("text-align", "center");
  await expect(canvas.locator(".n-pb")).not.toHaveCSS("text-align", "center");
  const align = async (id: string) => ((await stored(id)).props.style as Record<string, unknown> | undefined)?.textAlign;
  await eventually(async () => (await align("hd")) === "center" && (await align("pa")) === "center" && (await align("pb")) === undefined, "both centred");
  // One undo takes it off both.
  await page.keyboard.press("Control+z");
  await expect(canvas.locator(".n-hd")).not.toHaveCSS("text-align", "center");
  await expect(canvas.locator(".n-pa")).not.toHaveCSS("text-align", "center");
  // Weight, size and colour (a select, a number and a colour field) go to both as well.
  await page.locator('[id^="s-"][id$="-fontWeight"]').selectOption("700");
  await page.locator('[id^="s-"][id$="-fontSize"]').fill("31");
  await page.locator('[id^="s-"][id$="-color"]').fill("#16a34a");
  // (A headline's text styles land on its <h2> inside the part.)
  for (const text of [".n-hd .asr-h", ".n-pa"]) {
    await expect(canvas.locator(text)).toHaveCSS("font-weight", "700");
    await expect(canvas.locator(text)).toHaveCSS("font-size", "31px");
    await expect(canvas.locator(text)).toHaveCSS("color", "rgb(22, 163, 74)");
  }
  await expect(canvas.locator(".n-pb")).not.toHaveCSS("font-size", "31px");
  const style = async (id: string) => (await stored(id)).props.style as Record<string, unknown> | undefined;
  await eventually(async () => {
    const [h, p] = [await style("hd"), await style("pa")];
    return [h, p].every((st) => st?.fontWeight === 700 && st?.fontSize === 31 && st?.color === "#16a34a");
  }, "weight, size and colour saved on both");

  // The canvas toolbar speaks for the selection, and its Move drags both, in their order, below the button.
  const toolbar = canvas.getByRole("toolbar", { name: "2 parts tools" });
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "Delete 2 parts" })).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "Ask AI" })).toHaveCount(0);
  await dragTo(page, toolbar.getByRole("button", { name: "Move 2 parts" }), canvas.locator(".n-bt"), "bottom");
  await expect.poll(order).toEqual(["pb", "bt", "hd", "pa"]);
  await expect(page.locator("[data-multi-select]")).toContainText("2 parts selected");
  await eventually(async () => ((await stored("c1")).children ?? []).map((n) => n.id).join() === "pb,bt,hd,pa", "the move saved");
  // Dragging one of them in Layers moves both too: back above paragraph B.
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  await dragTo(page, page.locator('[data-layer-id="pa"]'), page.locator('[data-layer-id="pb"]'), "top");
  await expect.poll(order).toEqual(["hd", "pa", "pb", "bt"]);
  await eventually(async () => ((await stored("c1")).children ?? []).map((n) => n.id).join() === "hd,pa,pb,bt", "the Layers move saved");
  // Toolbar Duplicate copies both.
  await canvas.getByRole("toolbar", { name: "2 parts tools" }).getByRole("button", { name: "Duplicate 2 parts" }).click();
  await expect.poll(async () => (await order()).length).toBe(6);
  // Esc clears the selection.
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-multi-select]")).toBeHidden();
  await expect(page.locator('[data-layer-id][aria-selected="true"]')).toHaveCount(0);
});

test("page builder: with two ready-made sections selected, Style's background preset goes to both", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderMultiTone");
  const pageId = await newPage(page, subAccountId, "Multi tone", "multi-tone", [
    { id: "t1", type: "text", heading: "Welcome in", body: "Hello there." },
    { id: "c1", type: "cta", heading: "Book now", subheading: null, ctaLabel: "Call us", ctaHref: "tel:+919833778712" },
  ]);
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  await page.locator('[data-layer-id="t1"]').click();
  await page.locator('[data-layer-id="c1"]').click({ modifiers: ["Shift"] });
  await expect(page.locator("[data-multi-select]")).toContainText("Style changes apply to all 2");
  await page.getByRole("tab", { name: "style" }).click();
  await page.locator("#f-c1-tone").selectOption("soft");
  const tone = async (id: string) => find((await storedRoot(pageId)).root ?? [], (n) => n.id === id)?.props.tone;
  await eventually(async () => (await tone("t1")) === "soft" && (await tone("c1")) === "soft", "the preset saved on both sections");
  // One undo takes it off both.
  await page.keyboard.press("Control+z");
  await eventually(async () => (await tone("t1")) == null && (await tone("c1")) == null, "undone on both");
});

test("page builder: arrow keys select the next part, Shift+arrows select more, Alt+arrows move the selection", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderKeys");
  const pageId = await newPage(page, subAccountId, "Keys page", "keys-page", []);
  const el = (id: string, type: string, props: Record<string, unknown>) => ({ id, type, props });
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Keys page", description: "" },
    root: [
      {
        id: "s1",
        type: "section",
        props: {},
        children: [
          {
            id: "r1",
            type: "row",
            props: {},
            children: [{ id: "c1", type: "column", props: {}, children: [el("hd", "heading", { text: "Headline", level: 2 }), el("pa", "paragraph", { html: "<p>Paragraph A</p>" }), el("pb", "paragraph", { html: "<p>Paragraph B</p>" }), el("bt", "button", { label: "Go", href: "" })] }],
          },
        ],
      },
    ],
    sections: [],
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  const order = () => canvas.locator(".n-c1 [data-node-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-node-id")));
  const stored = async () => (find((await storedRoot(pageId)).root!, (n) => n.id === "c1")!.children ?? []).map((n) => n.id).join(",");
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  const selected = () => page.locator('[data-layer-id][aria-selected="true"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-layer-id")));

  // ↑ / ↓ go to the neighbours, ← to the part around, → to the first part inside.
  await canvas.locator(".n-pa").click();
  await expect.poll(selected).toEqual(["pa"]);
  await page.keyboard.press("ArrowDown");
  await expect.poll(selected).toEqual(["pb"]);
  await page.keyboard.press("ArrowUp");
  await expect.poll(selected).toEqual(["pa"]);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(selected).toEqual(["c1"]);
  await page.keyboard.press("ArrowRight");
  await expect.poll(selected).toEqual(["hd"]);

  // Shift+↓ selects more; Alt+↑ / ↓ move them together.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(page.locator("[data-multi-select]")).toContainText("2 parts selected");
  await expect.poll(async () => (await selected()).sort()).toEqual(["pa", "pb"]);
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(order).toEqual(["pa", "pb", "hd", "bt"]);
  // Already first: nothing moves.
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("Alt+ArrowDown");
  await page.keyboard.press("Alt+ArrowDown");
  await expect.poll(order).toEqual(["hd", "bt", "pa", "pb"]);
  await expect(page.locator("[data-multi-select]")).toContainText("2 parts selected");
  await eventually(async () => (await stored()) === "hd,bt,pa,pb", "the moves saved");
  // The right-click menu says so too: they're last, so they can't go down.
  await canvas.locator(".n-pb").click({ button: "right" });
  const menu = canvas.getByRole("menu", { name: "Part actions" });
  await expect(menu.getByRole("menuitem", { name: "Move 2 parts down" })).toBeDisabled();
  await menu.getByRole("menuitem", { name: "Move 2 parts up" }).click();
  await expect.poll(order).toEqual(["hd", "pa", "pb", "bt"]);
  // One undo per move.
  await page.keyboard.press("Control+z");
  await expect.poll(order).toEqual(["hd", "bt", "pa", "pb"]);
});

test("page builder: a page with today's effects doesn't scroll sideways on a 390 px phone", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BuilderPhone");
  const pageId = await newPage(page, subAccountId, "Phone page", "phone-page", []);
  const col = (id: string, children: unknown[]) => ({ id: `r-${id}`, type: "row", props: {}, children: [{ id: `c-${id}`, type: "column", props: {}, children }] });
  await db`update pages set content = ${db.json({
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Phone page", description: "" },
    root: [
      {
        id: "s1",
        type: "section",
        props: { backgroundVideo: "https://cdn.example.com/bg.mp4" },
        children: [
          col("a", [
            { id: "h1", type: "heading", props: { text: "A long headline that fills the whole width of a phone screen", level: 1, style: { rotate: -6, skewX: -12, textShadow: "glow" }, animation: { entrance: "fade-up", loop: "rock" } } },
            { id: "b1", type: "button", props: { label: "Join now", href: "#", fullWidth: true, hover: { effect: "grow" }, style: { rotate: 8 } } },
            { id: "i1", type: "icon", props: { icon: "gift", size: 120, animation: { entrance: "zoom-in" } } },
          ]),
          col("b", [{ id: "v1", type: "video_embed", props: { url: "https://youtu.be/dQw4w9WgXcQ", sticky: true, cover: "https://cdn.example.com/c.jpg" } }]),
        ],
      },
    ],
    sections: [],
    customCss: ".n-h1{letter-spacing:.02em}",
  } as never)} where id = ${pageId}`;
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto(`/p/${subAccountId}/phone-page`);
  await expect(phone.getByText("Join now")).toBeVisible();
  await phone.mouse.wheel(0, 600);
  await phone.waitForTimeout(1500);
  const wide = await phone.evaluate(() => ({ doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, x: (window.scrollTo(400, window.scrollY), window.scrollX) }));
  expect(wide.x, `scrollWidth ${wide.doc}/${wide.body}`).toBe(0);
  await phone.close();
});
