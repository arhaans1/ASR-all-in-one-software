import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { R2_APP_URL, R2_URL } from "../servers/env";
import { db, eventually, newWorkspace } from "./helpers";

// The Library with Cloudflare R2 on (docs/R2.md), as in production: the second app server of servers/start.ts, whose
// files go straight from the browser to a stand-in R2 in parts.
const HEIC = fileURLToPath(new URL("../../../packages/core/test/fixtures/photo.heic", import.meta.url));
const MB = 1024 * 1024;

test("Library on R2: a whole folder with folders inside, any safe type, previews, and nothing risky opens in place", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "R2Library");
  const dir = await mkdtemp(join(tmpdir(), "asr-e2e-"));
  const shoot = join(dir, "Shoot");
  await mkdir(join(shoot, "Day 1", "Raw"), { recursive: true });
  await writeFile(join(shoot, "page.html"), "<script>document.title = 'ran'</script>");
  await writeFile(join(shoot, ".DS_Store"), "x");
  await writeFile(join(shoot, "Day 1", "assets.zip"), Buffer.concat([Buffer.from("PK\x05\x06", "latin1"), Buffer.alloc(18)]));
  await writeFile(join(shoot, "Day 1", "Raw", "scene.blend"), randomBytes(1000));

  await page.goto(`${R2_APP_URL}/s/${subAccountId}/media`);
  await expect(page.getByTestId("storage-used")).toHaveText("0 KB used (Library and contact files)");
  // The input takes folders once the page has loaded its script.
  await expect(page.getByLabel("Folder to upload")).toHaveAttribute("webkitdirectory");
  await page.getByLabel("Folder to upload").setInputFiles(shoot);
  const tray = page.getByTestId("upload-tray");
  await expect(tray.getByRole("status")).toHaveText("3 files uploaded");
  // The same folders are in the Library, and the system file was left out.
  const rows = await db`select a.name, a.bucket, a.storage, a.mime, f.name as folder, p.name as parent from media_assets a join media_folders f on f.id = a.folder_id left join media_folders p on p.id = f.parent_id
    where a.sub_account_id = ${subAccountId} order by a.name`;
  expect(rows.map((r) => ({ ...r }))).toEqual([
    { name: "assets.zip", bucket: "library", storage: "r2", mime: "application/zip", folder: "Day 1", parent: "Shoot" },
    { name: "page.html", bucket: "library", storage: "r2", mime: "text/html", folder: "Shoot", parent: null },
    { name: "scene.blend", bucket: "library", storage: "r2", mime: "application/octet-stream", folder: "Raw", parent: "Day 1" },
  ]);
  // The same folder again: nothing is added twice.
  // The input takes folders once the page has loaded its script.
  await expect(page.getByLabel("Folder to upload")).toHaveAttribute("webkitdirectory");
  await page.getByLabel("Folder to upload").setInputFiles(shoot);
  await expect.poll(async () => (await db`select count(*)::int as n from media_assets where sub_account_id = ${subAccountId}`)[0]!.n).toBe(3);

  // A web page only downloads: never drawn here, and its link answers as plain bytes to save.
  await page.goto(`${R2_APP_URL}/s/${subAccountId}/media`);
  await page.getByRole("navigation", { name: "Library folders" }).getByRole("link", { name: "Shoot" }).click();
  await page.getByRole("button", { name: "Preview page.html" }).click();
  const dialog = page.getByRole("dialog", { name: "page.html" });
  await expect(dialog.getByText(/open in their own app/)).toBeVisible();
  await expect(dialog.locator("iframe")).toHaveCount(0);
  const href = await dialog.getByRole("link", { name: "Download" }).getAttribute("href");
  expect(href!.startsWith(R2_URL)).toBe(true);
  const file = await fetch(href!);
  expect(file.headers.get("content-type")).toBe("application/octet-stream");
  expect(file.headers.get("content-disposition")).toMatch(/^attachment; filename="page\.html"/);
  // Without the signature there's nothing.
  expect((await fetch(href!.split("?")[0]!)).status).toBe(403);
  await page.keyboard.press("Escape");

  // An iPhone photo shows (a WebP made once), and downloads as it came.
  await page.getByLabel("Files to upload").setInputFiles(HEIC);
  await page.getByRole("button", { name: "Preview photo.heic" }).click();
  const photo = page.getByRole("dialog", { name: "photo.heic" });
  await expect.poll(() => photo.getByRole("img", { name: "photo.heic" }).evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(256);
  const original = await fetch((await photo.getByRole("link", { name: "Download" }).getAttribute("href"))!);
  expect(Buffer.from(await original.arrayBuffer()).subarray(4, 12).toString()).toBe("ftypheic");
  await page.keyboard.press("Escape");

  // A recording has a player; a program under another name is refused after its bytes are looked at.
  const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.from([36, 0, 0, 0]), Buffer.from("WAVEfmt "), Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x40, 0x1f, 0, 0, 1, 0, 8, 0]), Buffer.from("data"), Buffer.from([0, 0, 0, 0])]);
  await page.getByLabel("Files to upload").setInputFiles([
    { name: "voice.wav", mimeType: "audio/wav", buffer: wav },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.concat([Buffer.from([0x7f]), Buffer.from("ELF program")]) },
  ]);
  await expect(page.locator('[data-upload="notes.txt"]')).toContainText("Programs and installers can't be added");
  await page.getByRole("button", { name: "Preview voice.wav" }).click();
  await expect(page.getByRole("dialog", { name: "voice.wav" }).locator("audio")).toBeVisible();
  await page.keyboard.press("Escape");

  // The agency sees what each client stores, and can set a limit the next upload has to fit in.
  await page.goto(`${R2_APP_URL}/agency/${agencyId}/usage`);
  await expect(page.getByTestId("storage-total")).not.toHaveText("0 KB");
  const limit = page.getByLabel("Storage limit in GB for R2Library Clinic");
  await expect(limit).toHaveValue("");
  await limit.fill("0.1");
  await limit.press("Enter");
  await expect.poll(async () => Number((await db`select storage_limit_bytes from sub_accounts where id = ${subAccountId}`)[0]!.storage_limit_bytes)).toBe(Math.round(0.1 * 1024 ** 3));
  await page.goto(`${R2_APP_URL}/s/${subAccountId}/media`);
  await expect(page.getByTestId("storage-used")).toContainText("of 102 MB");
  const big = join(dir, "big.mov");
  await writeFile(big, Buffer.alloc(110 * MB));
  await page.getByLabel("Files to upload").setInputFiles(big);
  await expect(page.locator('[data-upload="big.mov"]')).toContainText("doesn't fit");
});

test("a big upload keeps going while moving around the CRM, and carries on from its last part after the page closed", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "R2Resume");
  const dir = await mkdtemp(join(tmpdir(), "asr-e2e-"));
  const path = join(dir, "webinar.mkv");
  const data = randomBytes(40 * MB);
  await writeFile(path, data);
  // Only the first two parts (16 MB each) get through for now.
  await fetch(`${R2_URL}/__hold?after=2`);
  try {
    await page.goto(`${R2_APP_URL}/s/${subAccountId}/media`);
    await page.getByLabel("Files to upload").setInputFiles(path);
    const row = page.locator('[data-upload="webinar.mkv"]');
    await expect(page.getByTestId("upload-total")).toContainText("of 40 MB");
    // Moving to another page of the CRM: the tray stays and the upload goes on.
    await page.getByRole("link", { name: "Contacts", exact: true }).first().click();
    await page.waitForURL(/\/contacts/);
    await expect(row).toHaveAttribute("data-status", "uploading");
    const parts = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith("asr-upload:")).map(([, v]) => (JSON.parse(v) as { parts: unknown[] }).parts.length));
    await expect.poll(parts).toEqual([2]);

    // The page closes (a reload) and opens again.
    page.on("dialog", (d) => void d.accept());
    await page.reload();
    await fetch(`${R2_URL}/__hold`);
    await expect(row).toHaveAttribute("data-status", "choose");
    await expect(row).toContainText("Stopped at 80%");
    const before = ((await (await fetch(`${R2_URL}/__calls`)).json()) as string[]).length;
    await page.getByLabel("Choose the files again").setInputFiles(path);
    await expect(row).toHaveAttribute("data-status", "done");
    const file = await eventually(async () => (await db`select path, size_bytes, bucket from media_assets where sub_account_id = ${subAccountId} and name = 'webinar.mkv'`)[0], "the file");
    expect(file).toMatchObject({ size_bytes: String(data.length), bucket: "library" });
    // Only the third part was sent again.
    const calls = ((await (await fetch(`${R2_URL}/__calls`)).json()) as string[]).slice(before).filter((c) => c.startsWith("PUT") && c.includes(file!.path as string));
    expect(calls).toEqual([`PUT /asr-private/${file!.path}?partNumber=3`]);
    expect(await parts()).toEqual([]);
  } finally {
    await fetch(`${R2_URL}/__hold`);
  }
});

test("contact files go to R2 with the same rules, and files from before stay as they are", async ({ page }) => {
  const { subAccountId, agencyId } = await newWorkspace(page, "R2Contact");
  const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name) values (${agencyId}, ${subAccountId}, 'Asha') returning id`;
  const [old] = await db`insert into contact_files (agency_id, sub_account_id, contact_id, name, path, mime_type, size_bytes) values (${agencyId}, ${subAccountId}, ${contact!.id}, 'old.pdf', ${`${subAccountId}/${contact!.id}/${crypto.randomUUID()}.pdf`}, 'application/pdf', 10) returning *`;
  await page.goto(`${R2_APP_URL}/s/${subAccountId}/contacts/${contact!.id}`);
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("files-card").getByRole("button", { name: "Upload", exact: true }).click();
  await (await chooser).setFiles({ name: "design.psd", mimeType: "", buffer: Buffer.concat([Buffer.from("8BPS"), Buffer.alloc(100)]) });
  await expect(page.getByText("design.psd").first()).toBeVisible();
  const row = await eventually(async () => (await db`select storage, path, mime_type from contact_files where contact_id = ${contact!.id} and name = 'design.psd'`)[0], "the contact file");
  expect(row).toMatchObject({ storage: "r2", mime_type: "image/vnd.adobe.photoshop" });
  expect((await db`select * from contact_files where id = ${old!.id}`)[0]).toEqual(old);
  expect(old!.storage).toBe("supabase");
});

test("an AI app uploads its own files over MCP: a ready command straight to storage, into folders made on the way", async ({ page, request }) => {
  const { subAccountId: sub } = await newWorkspace(page, "R2Mcp");
  const redirect = "https://claude.ai/api/mcp/auth_callback";
  const { client_id } = await (await request.post(`${R2_APP_URL}/api/oauth/register`, { data: { client_name: "Claude", redirect_uris: [redirect] } })).json();
  const verifier = randomBytes(32).toString("base64url");
  let code = "";
  await page.route(`${redirect}**`, (route) => ((code = new URL(route.request().url()).searchParams.get("code") ?? ""), route.fulfill({ status: 200, body: "ok" })));
  await page.goto(`${R2_APP_URL}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: redirect, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", resource: `${R2_APP_URL}/api/mcp` })}`);
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => code).not.toBe("");
  const { access_token } = await (await request.post(`${R2_APP_URL}/api/oauth/token`, { form: { grant_type: "authorization_code", code, redirect_uri: redirect, client_id, code_verifier: verifier } })).json();
  const mcp = async (name: string, args: Record<string, unknown>) => {
    const r = await request.post(`${R2_APP_URL}/api/mcp`, {
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: `Bearer ${access_token}` },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { sub_account_id: sub, ...args } } },
    });
    const text = await r.text();
    const { result } = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))!.slice(6)) as { result: { content: { text: string }[]; isError?: boolean } };
    if (result.isError) throw new Error(result.content[0]!.text);
    return JSON.parse(result.content[0]!.text) as Record<string, never>;
  };

  // Bigger than the 4.5 MB a request to the app may be, and a small one; a program in between is refused by itself.
  const dir = await mkdtemp(join(tmpdir(), "asr-mcp-"));
  const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), randomBytes(6 * MB), Buffer.from("\n%%EOF")]);
  await writeFile(join(dir, "Guide.pdf"), pdf);
  await writeFile(join(dir, "notes.md"), "# Notes");
  const started = (await mcp("start_file_upload", {
    folder_path: "Launch/Week 1/Docs",
    files: [{ name: "Guide.pdf", size_bytes: pdf.length }, { name: "setup.exe", size_bytes: 10 }, { name: "notes.md", size_bytes: 7 }],
  })) as unknown as { files: { ok: boolean; name: string; upload: string; command: string }[] };
  expect(started.files.map((f) => f.ok)).toEqual([true, false, true]);
  const sent = started.files.filter((f) => f.ok);
  // Nothing sent yet: nothing is added.
  expect(await mcp("finish_file_upload", { uploads: [sent[1]!.upload] })).toMatchObject({ files: [{ ok: false }] });
  for (const f of sent) execFileSync("bash", ["-c", f.command.replace("PATH_TO_FILE", join(dir, f.name))], { env: { ...process.env, NO_PROXY: "localhost", no_proxy: "localhost" } });
  const done = await mcp("finish_file_upload", { uploads: sent.map((f) => f.upload) });
  expect(done).toMatchObject({ files: [{ ok: true, file: { name: "Guide.pdf", sizeBytes: pdf.length } }, { ok: true, file: { name: "notes.md", sizeBytes: 7 } }] });
  // Finishing again gives the same files, not doubles.
  expect(await mcp("finish_file_upload", { uploads: sent.map((f) => f.upload) })).toEqual(done);

  const rows = await db`select a.name, a.storage, f.name as folder, p.name as parent, g.name as top from media_assets a join media_folders f on f.id = a.folder_id join media_folders p on p.id = f.parent_id join media_folders g on g.id = p.parent_id where a.sub_account_id = ${sub} order by a.name`;
  const where = { storage: "r2", folder: "Docs", parent: "Week 1", top: "Launch" };
  expect(rows.map((r) => ({ ...r }))).toEqual(expect.arrayContaining([{ name: "Guide.pdf", ...where }, { name: "notes.md", ...where }]));
  expect(rows).toHaveLength(2);
});
