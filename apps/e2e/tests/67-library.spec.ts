import { deflateSync } from "node:zlib";
import { expect, test, type Locator } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

/** A real (solid colour) PNG of the given size, so the app can read its dimensions. */
function png(width: number, height: number) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x7f)]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const loaded = (img: Locator) => expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);

/** A DOCX-shaped ZIP (stored entries): [Content_Types].xml and word/document.xml. */
function docx() {
  const parts: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const n of ["[Content_Types].xml", "word/document.xml"]) {
    const name = Buffer.from(n);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    parts.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(2, 8);
  eocd.writeUInt16LE(2, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, eocd]);
}

// docs/ONBOARDING-REVAMP.md §4 (Library) and §9 (Client delivery: the Library folder template).
test("Library: the agency's folder template, tabs and folder tree, custom folders, uploads (images and documents), preview, rename, move, delete and restore", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Library");
  const tabs = page.getByRole("navigation", { name: "Library folders" });

  // A new agency has no folder template yet: the Library is one "Files" list.
  await page.goto(`/s/${subAccountId}/media`);
  await expect(page.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Files" })).toBeVisible();

  // Client delivery: copy the built-in starter, add a tab, save, and add the folders to the existing account.
  await page.goto(`/agency/${agencyId}/client-delivery`);
  await page.getByRole("button", { name: "Copy this starter" }).click();
  await expect(page.getByTestId("template-tab-ads")).toBeVisible();
  await page.getByRole("button", { name: "Add a tab" }).click();
  await page.getByLabel("Tab name").last().fill("10 Reports");
  await page.getByRole("button", { name: "Save folders" }).click();
  await expect(page.getByText("Library folders saved. New managed clients get them.")).toBeVisible();
  await page.getByRole("button", { name: "Apply to existing accounts" }).click();
  await expect(page.getByText("Missing folders added to 1 client account. Nothing was removed or renamed.")).toBeVisible();

  // The Library: the template's top tabs; the open tab's folder tree; fixed folders show a lock.
  await page.goto(`/s/${subAccountId}/media`);
  await expect(tabs.getByRole("link", { name: "01 Ads" })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "10 Reports" })).toBeVisible();
  await tabs.getByRole("link", { name: "02 Client Assets" }).click();
  const tree = page.getByRole("complementary", { name: "Folders in this tab" });
  await tree.getByRole("link", { name: "Logos" }).click();
  const path = page.getByRole("navigation", { name: "Folder path" });
  await expect(path.getByRole("link", { name: "Logos" })).toHaveAttribute("aria-current", "page");
  await expect(path.getByLabel("A fixed folder from the agency")).toBeVisible();
  const [logos] = await db`select id from media_folders where sub_account_id = ${subAccountId} and system_key = 'client_assets/logos'`;

  // Uploads: programs are refused with a reason; an image lands in this folder as a logo.
  const files = page.getByLabel("Files to upload");
  await files.setInputFiles({ name: "setup.exe", mimeType: "application/octet-stream", buffer: Buffer.from("hello") });
  await expect(page.locator('[data-upload="setup.exe"]')).toContainText("Programs and installers (.exe) can't be added");
  await files.setInputFiles({ name: "banner.png", mimeType: "image/png", buffer: png(120, 60) });
  await expect(page.getByRole("button", { name: "Preview banner.png" })).toBeVisible();
  await loaded(page.getByRole("button", { name: "Preview banner.png" }).locator("img"));
  // The image preview opens at once and shows the image without waiting for the server: hold every server action back
  // (the signed download link) and the full image still shows; the download link comes in behind it.
  let releaseActions = () => {};
  const actionsHeld = new Promise<void>((r) => (releaseActions = r));
  await page.route("**/*", async (route) => {
    if (route.request().method() === "POST" && route.request().headers()["next-action"]) await actionsHeld;
    await route.continue();
  });
  await page.getByRole("button", { name: "Preview banner.png" }).click();
  const imagePreview = page.getByRole("dialog", { name: "banner.png" });
  await expect(imagePreview).toBeVisible({ timeout: 1_000 });
  await loaded(imagePreview.getByRole("img", { name: "banner.png" }));
  await expect(imagePreview.getByTestId("preview-placeholder")).toHaveCount(0);
  await expect(imagePreview.getByRole("link", { name: "Download" })).toHaveCount(0);
  releaseActions();
  await expect(imagePreview.getByRole("link", { name: "Download" })).toBeVisible();
  await page.unroute("**/*");
  await page.keyboard.press("Escape");
  const [banner] = await db`select folder, folder_id, bucket, width from media_assets where sub_account_id = ${subAccountId} and name = 'banner.png'`;
  expect(banner).toMatchObject({ folder: "brand", folder_id: logos!.id, bucket: "media", width: 120 });

  // Copy link: a short link on the app's own address (/f/<8 characters>), the same one every time.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const origin = new URL(page.url()).origin;
  const copyLink = async (name: string) => {
    await page.getByRole("button", { name: `Actions for ${name}` }).click();
    await page.getByRole("menuitem", { name: "Copy link" }).click();
    await expect(page.getByText("Link copied", { exact: true }).last()).toBeVisible();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`^${origin}/f/[0-9a-z]{8}$`));
    const link = await page.evaluate(() => navigator.clipboard.readText());
    await page.evaluate(() => navigator.clipboard.writeText(""));
    return link;
  };

  // Signed out, an image's short link goes on to its public address.
  const bannerLink = await copyLink("banner.png");
  const opened = await fetch(bannerLink, { redirect: "manual" });
  expect(opened.status).toBe(302);
  expect(opened.headers.get("referrer-policy")).toBe("no-referrer");
  const image = await fetch(opened.headers.get("location")!);
  expect(image.ok).toBe(true);
  expect(Buffer.from(await image.arrayBuffer()).subarray(1, 4).toString()).toBe("PNG");

  // A custom folder inside the fixed one; documents go to the private bucket after their bytes are checked.
  await page.getByRole("button", { name: "New folder" }).click();
  await page.getByLabel("Folder name").fill("2025 shoot");
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("region", { name: "Folders" }).getByRole("link", { name: "2025 shoot" }).click();
  await expect(path.getByRole("link", { name: "2025 shoot" })).toHaveAttribute("aria-current", "page");
  await files.setInputFiles({ name: "fake.pdf", mimeType: "application/pdf", buffer: Buffer.from("not a pdf") });
  await expect(page.locator('[data-upload="fake.pdf"]')).toContainText("That file isn't a readable PDF.");
  await files.setInputFiles([
    { name: "brief.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7\nbrief") },
    { name: "Plan.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docx() },
  ]);
  for (const name of ["brief.pdf", "Plan.docx"]) await expect(page.locator(`[data-upload="${name}"]`)).toHaveAttribute("data-status", "done");
  // A file that was refused keeps the tray open; close it.
  await page.getByTestId("upload-tray").getByRole("button", { name: "Close" }).click();
  const docs = await db`select name, bucket, path, folder from media_assets where sub_account_id = ${subAccountId} and bucket = 'library' order by name collate "C"`;
  expect(docs.map((d) => d.name)).toEqual(["Plan.docx", "brief.pdf"]);
  expect(docs[1]!.path).toMatch(new RegExp(`^${subAccountId}/docs/.+\\.pdf$`));

  // Several files dropped at once.
  const dropped = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(["%PDF-1.4 a"], "a.pdf", { type: "application/pdf" }));
    d.items.add(new File(["%PDF-1.4 b"], "b.pdf", { type: "application/pdf" }));
    return d;
  });
  await page.getByTestId("library-drop").dispatchEvent("drop", { dataTransfer: dropped });
  await expect(page.getByRole("button", { name: "Preview b.pdf" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview a.pdf" })).toBeVisible();

  // Grid / list, and the preview with a download link (a PDF shows in a frame).
  await page.getByRole("button", { name: "List" }).click();
  await expect(page.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Preview brief.pdf" }).click();
  const preview = page.getByRole("dialog", { name: "brief.pdf" });
  await expect(preview.locator('iframe[title="brief.pdf"]')).toBeVisible();
  await expect(preview.getByRole("link", { name: "Download" })).toBeVisible();
  await page.keyboard.press("Escape");

  // A document has a public link instead, off until it's turned on (329-library-public-links.spec.ts opens it).
  const publicLink = async (name: string) => {
    await page.getByRole("button", { name: `Actions for ${name}` }).click();
    await page.getByRole("menuitem", { name: "Public link" }).click();
    const dialog = page.getByRole("dialog", { name: "Public link" });
    const toggle = dialog.getByRole("switch", { name: "Public link" });
    await expect(toggle).toBeEnabled();
    if (!(await toggle.isChecked())) await toggle.click();
    await expect(toggle).toBeChecked();
    const link = await dialog.getByLabel("Link to the file").inputValue();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    return link;
  };
  const briefLink = await publicLink("brief.pdf");
  expect(briefLink).toMatch(new RegExp(`^${origin}/files/[0-9a-f]{32}$`));
  expect(await publicLink("brief.pdf")).toBe(briefLink);
  const aLink = await publicLink("a.pdf");
  expect(aLink).not.toBe(briefLink);
  // Signed out, a code that never was: the friendly page, 404, nothing cached.
  const missing = await fetch(`${origin}/f/zzzzzzzz`, { redirect: "manual" });
  expect(missing.status).toBe(404);
  expect(missing.headers.get("cache-control")).toContain("no-store");
  expect(await missing.text()).toContain("This file is no longer available");

  // Rename and move a file.
  await page.getByRole("button", { name: "Actions for brief.pdf" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByLabel("File name").fill("Brief v2");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Preview Brief v2" })).toBeVisible();
  await page.getByRole("button", { name: "Actions for Brief v2" }).click();
  await page.getByRole("menuitem", { name: "Move" }).click();
  await page.getByLabel("Move to folder").selectOption({ label: "02 Client Assets › Case Studies" });
  await page.getByRole("dialog").getByRole("button", { name: "Move" }).click();
  await expect(page.getByText("File moved")).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview Brief v2" })).toHaveCount(0);
  const [moved] = await db`select f.system_key from media_assets a join media_folders f on f.id = a.folder_id where a.sub_account_id = ${subAccountId} and a.name = 'Brief v2'`;
  expect(moved!.system_key).toBe("client_assets/case_studies");

  // Delete (archive) the rest; a folder with live files can't go, an empty one can; Archived brings files back.
  await path.getByRole("link", { name: "Logos" }).click();
  await page.getByRole("button", { name: "Actions for folder 2025 shoot" }).click();
  await page.getByRole("menuitem", { name: "Delete folder" }).click();
  await expect(page.getByText(/^Empty the folder first/)).toBeVisible();
  await page.getByRole("region", { name: "Folders" }).getByRole("link", { name: "2025 shoot" }).click();
  for (const name of ["Plan.docx", "a.pdf", "b.pdf"]) {
    await page.getByRole("button", { name: `Actions for ${name}` }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(page.getByRole("button", { name: `Preview ${name}` })).toHaveCount(0);
  }
  // A deleted (archived) file's short link: the friendly page with a 404.
  const deleted = await fetch(aLink, { redirect: "manual" });
  expect(deleted.status).toBe(404);
  expect(await deleted.text()).toContain("This file is no longer available");
  await path.getByRole("link", { name: "Logos" }).click();
  await page.getByRole("button", { name: "Actions for folder 2025 shoot" }).click();
  await page.getByRole("menuitem", { name: "Delete folder" }).click();
  await expect(page.getByText("Folder deleted")).toBeVisible();
  await page.getByRole("link", { name: "Archived", exact: true }).click();
  await page.getByRole("button", { name: "Actions for Plan.docx" }).click();
  await page.getByRole("menuitem", { name: "Restore" }).click();
  await expect(page.getByText("File restored")).toBeVisible();
  // It comes back Unfiled (its folder is gone).
  await page.goto(`/s/${subAccountId}/media`);
  await tabs.getByRole("link", { name: "Unfiled (1)" }).click();
  await expect(page.getByRole("button", { name: "Preview Plan.docx" })).toBeVisible();

  // Fixed folders: no delete or move; the agency can rename them.
  await tabs.getByRole("link", { name: "02 Client Assets" }).click();
  await page.getByRole("button", { name: "Actions for folder Logos" }).click();
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Hide from the client" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Delete folder" })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Move" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // One Library: the old Dashboard tab and Space addresses open /media (keeping the folder).
  await page.goto(`/s/${subAccountId}/dashboard/space`);
  await page.waitForURL(new RegExp(`/s/${subAccountId}/media$`));
  await page.goto(`/s/${subAccountId}/dashboard/library?f=unfiled`);
  await page.waitForURL(new RegExp(`/s/${subAccountId}/media\\?f=unfiled$`));
  await page.goto(`/s/${subAccountId}/media`);
  await expect(tabs.getByRole("link", { name: "10 Reports" })).toBeVisible();
});

// The Library switches tabs and folders in the browser (no page request), keeps what it loaded, and shows files 100 at a time.
test("Library: tabs switch without a page request, back and forward work, and long folders load more", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "LibFast");
  const tabs = page.getByRole("navigation", { name: "Library folders" });
  await page.goto(`/agency/${agencyId}/client-delivery`);
  await page.getByRole("button", { name: "Copy this starter" }).click();
  await expect(page.getByTestId("template-tab-ads")).toBeVisible();
  await page.getByRole("button", { name: "Apply to existing accounts" }).click();
  await expect(page.getByText(/Missing folders added to 1 client account/)).toBeVisible();
  const [ads] = await db`select id from media_folders where sub_account_id = ${subAccountId} and system_key = 'ads'`;
  const [assets] = await db`select id from media_folders where sub_account_id = ${subAccountId} and system_key = 'client_assets'`;
  const [owner] = await db`select user_id from agency_members where agency_id = ${agencyId} limit 1`;
  const [logos] = await db`select id from media_folders where sub_account_id = ${subAccountId} and system_key = 'client_assets/logos'`;
  // Which folders' files the browser asks for (first pages only; "Load more" is a `before=` page of the open folder).
  const folderLoads: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname === `/api/library/${subAccountId}/files` && !url.searchParams.has("before")) folderLoads.push(url.searchParams.get("f") ?? "");
  });
  await db`insert into media_assets (agency_id, sub_account_id, folder, folder_id, bucket, name, path, mime, size_bytes, created_by, created_at)
    select ${agencyId}, ${subAccountId}, 'other', ${ads!.id}, 'library', 'Ad brief ' || g || '.pdf', ${subAccountId} || '/docs/' || gen_random_uuid() || '.pdf', 'application/pdf', 1000, ${owner!.user_id},
      now() - (g || ' seconds')::interval
    from generate_series(1, 105) g`;

  // The first tab: the newest 100 files, then "Load more files" for the rest.
  await page.goto(`/s/${subAccountId}/media`);
  const files = page.getByRole("region", { name: "Files" });
  await expect(files.getByRole("button", { name: /^Preview Ad brief/ })).toHaveCount(100);
  await expect(files.getByRole("button", { name: "Preview Ad brief 1.pdf" })).toBeVisible();
  await expect(files.getByRole("button", { name: "Preview Ad brief 105.pdf" })).toHaveCount(0);
  // The list is drawn on the server first; a click before the page is ready does nothing, so click again until it loads.
  await expect(async () => {
    const more = page.getByRole("button", { name: "Load more files" });
    if ((await more.count()) && (await more.isEnabled())) await more.click({ timeout: 1_000 }).catch(() => {});
    await expect(files.getByRole("button", { name: /^Preview Ad brief/ })).toHaveCount(105, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Load more files" })).toHaveCount(0);

  // Switching tabs and folders: the address changes, but no request for the Library page goes to the server.
  const pageRequests: string[] = [];
  page.on("request", (r) => {
    // The Library page itself (the menu prefetches other pages, which is fine).
    if ((r.headers()["rsc"] || r.resourceType() === "document") && new URL(r.url()).pathname.endsWith("/media")) pageRequests.push(r.url());
  });
  await tabs.getByRole("link", { name: "02 Client Assets" }).click();
  await expect(page).toHaveURL(new RegExp(`/media\\?f=${assets!.id}$`));
  await expect(page.getByRole("region", { name: "02 Client Assets", exact: true })).toBeVisible();
  await page.getByRole("complementary", { name: "Folders in this tab" }).getByRole("link", { name: "Logos" }).click();
  await expect(page.getByRole("navigation", { name: "Folder path" }).getByRole("link", { name: "Logos" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("library-loading")).toHaveCount(0);
  await page.goBack();
  await expect(tabs.getByRole("link", { name: "02 Client Assets" })).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(tabs.getByRole("link", { name: "01 Ads" })).toHaveAttribute("aria-current", "page");
  // Back on the first tab, its files (all 105 loaded before) show straight from the browser's cache.
  await expect(files.getByRole("button", { name: /^Preview Ad brief/ })).toHaveCount(105);
  await page.goForward();
  await expect(tabs.getByRole("link", { name: "02 Client Assets" })).toHaveAttribute("aria-current", "page");
  expect(pageRequests).toEqual([]);
  // Only the folders that were opened were read: the other tabs don't load in the background.
  await page.waitForTimeout(1_500);
  expect([...new Set(folderLoads)].sort()).toEqual([assets!.id, logos!.id].sort());

  // The address still opens the folder directly (a new tab, a reload).
  await page.reload();
  await expect(tabs.getByRole("link", { name: "02 Client Assets" })).toHaveAttribute("aria-current", "page");
  // The files address refuses a malformed folder.
  const res = await page.request.get(`/api/library/${subAccountId}/files?f=nonsense`);
  expect(res.status()).toBe(400);
});

test("the agency logo: a bad file is refused; a PNG uploads, shows, and can be removed", async ({ page }) => {
  const { agencyId } = await newWorkspace(page, "Logo");
  await page.goto(`/agency/${agencyId}/settings`);
  const logoForm = page.locator("form").filter({ has: page.getByLabel("Logo file") });
  await page.getByLabel("Logo file").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from("nope") });
  await logoForm.getByRole("button", { name: /Upload/ }).click();
  await expect(page.getByText("That file doesn't look like a valid image.")).toBeVisible();
  await page.getByLabel("Logo file").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: png(200, 80) });
  await logoForm.getByRole("button", { name: /Upload/ }).click();
  const logo = page.getByRole("img", { name: /logo$/ }).first();
  await expect(logo).toBeVisible();
  await loaded(logo);
  expect((await db`select branding from agencies where id = ${agencyId}`)[0]!.branding.logoUrl).toContain("/storage/v1/object/public/");
  await page.getByRole("button", { name: "Remove logo" }).click();
  await expect.poll(async () => (await db`select branding from agencies where id = ${agencyId}`)[0]!.branding.logoUrl ?? null).toBeNull();

  // The optional dark-mode logo for emails: its own upload and removal.
  const darkForm = page.locator("form").filter({ has: page.getByLabel("Dark-mode logo image") });
  await darkForm.getByLabel("Dark-mode logo image").setInputFiles({ name: "logo-dark.png", mimeType: "image/png", buffer: png(200, 80) });
  await darkForm.getByRole("button", { name: "Upload dark-mode logo" }).click();
  await expect(page.getByRole("img", { name: /dark-mode logo$/ })).toBeVisible();
  expect((await db`select branding from agencies where id = ${agencyId}`)[0]!.branding.logoUrlDark).toContain("/logo-dark-");
  await page.getByRole("button", { name: "Remove dark-mode logo" }).click();
  await expect.poll(async () => (await db`select branding from agencies where id = ${agencyId}`)[0]!.branding.logoUrlDark ?? null).toBeNull();
});
