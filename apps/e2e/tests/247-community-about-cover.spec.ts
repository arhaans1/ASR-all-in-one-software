import { createHash, randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// The main community's cover image on the portal's About card (docs/COURSES.md "Community cover image"): the brand
// gradient without one; the team sets one in Settings → Details → Cover image (Upload, Add from Library or a link)
// or through MCP (update_community cover_image_url), and members see it at 16:9, cropped to fit (object-cover).
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

/** A plain-colour PNG (no image library in this package). */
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

/** The MCP connector, signed in with OAuth as Claude would be (as in spec 227). */
async function connect(page: Page, request: APIRequestContext) {
  const { client_id } = await (await request.post("/api/oauth/register", { data: { client_name: "Claude", redirect_uris: [REDIRECT] } })).json();
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest().toString("base64url");
  let hit: URL | null = null;
  await page.route(`${REDIRECT}**`, (route) => ((hit = new URL(route.request().url())), route.fulfill({ status: 200, body: "ok" })));
  await page.goto(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s", resource: "http://localhost/api/mcp" })}`);
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => hit?.searchParams.get("code") ?? "").not.toBe("");
  const res = await request.post("/api/oauth/token", { form: { grant_type: "authorization_code", code: hit!.searchParams.get("code")!, redirect_uri: REDIRECT, client_id, code_verifier: verifier } });
  const { access_token } = await res.json();
  let id = 0;
  return async <T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T> => {
    const r = await request.post("/api/mcp", {
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: `Bearer ${access_token}` },
      data: { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } },
    });
    const text = await r.text();
    const body = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))!.slice(6));
    const result = body.result as { content: { text: string }[]; isError?: boolean };
    if (result.isError) throw new Error(`${name}: ${result.content[0]!.text}`);
    return JSON.parse(result.content[0]!.text) as T;
  };
}

test("the About card shows the community's cover image at 16:9, set in Settings or through MCP", async ({ page, browser, request }) => {
  const { subAccountId } = await newWorkspace(page, "CoverAbout");

  // A member with a course, so they're in the main community.
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Clay basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const email = `${unique("meera")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Meera Iyer");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();
  const [main] = await db<{ id: string }[]>`select id from communities where sub_account_id = ${subAccountId} and kind = 'general'`;

  // Without a cover: the brand gradient, as before.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  // The cover's host stands in for the Library's public address: a square image, so the 16:9 card has to crop it.
  await context.route("https://cdn.example.com/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: png(60, 60, [200, 90, 40]) }));
  const member = await context.newPage();
  await studentSignIn(member, subAccountId, email);
  await member.goto(`/learn/${subAccountId}`);
  const about = member.getByRole("region", { name: "About this community" });
  await expect(about.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(about.getByTestId("about-cover-fallback")).toBeVisible();
  await expect(about.getByTestId("about-cover")).toHaveCount(0);

  // The team: Settings → Details → Cover image, with Upload and Add from Library beside the link.
  await page.goto(`/s/${subAccountId}/learning/community/${main!.id}?tab=settings`);
  const field = page.getByLabel(/^Cover image/);
  await expect(field).toBeVisible();
  const details = page.locator("form").filter({ has: field });
  await expect(details.getByText(/Recommended 1600 × 900 \(16:9\)/)).toBeVisible();
  await expect(details.getByLabel("Upload an image").first()).toBeAttached();
  await expect(details.getByRole("button", { name: /Add from Library/ }).first()).toBeVisible();
  const uiCover = "https://cdn.example.com/clay-cover.png";
  await field.fill(uiCover);
  await details.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByRole("img", { name: "Current cover image" })).toBeVisible();
  await expect.poll(async () => (await db`select cover_image_url from communities where id = ${main!.id}`)[0]!.cover_image_url).toBe(uiCover);

  // The member sees it on the About card: a real 16:9 image, cropped to fit, not the 80px strip.
  await member.reload();
  const cover = about.getByRole("img", { name: /cover image$/ });
  await expect(cover).toBeVisible();
  await expect(cover).toHaveAttribute("src", uiCover);
  await expect(about.getByTestId("about-cover-fallback")).toHaveCount(0);
  await expect.poll(() => cover.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(60);
  expect(await cover.evaluate((el) => getComputedStyle(el).objectFit)).toBe("cover");
  const box = (await cover.boundingBox())!;
  expect(box.height).toBeGreaterThan(100);
  expect(box.width / box.height).toBeCloseTo(16 / 9, 1);

  // Through MCP: update_community sets another cover, and "" removes it (the gradient again).
  const call = await connect(page, request);
  const communities = await call<{ id: string; kind: string; coverImageUrl: string | null }[]>("list_communities", { sub_account_id: subAccountId });
  const general = communities.find((c) => c.kind === "general")!;
  expect(general.id).toBe(main!.id);
  expect(general.coverImageUrl).toBe(uiCover);
  const mcpCover = "https://cdn.example.com/from-claude.png";
  const updated = await call<{ coverImageUrl: string | null }>("update_community", { sub_account_id: subAccountId, community_id: main!.id, cover_image_url: mcpCover });
  expect(updated.coverImageUrl).toBe(mcpCover);
  await member.reload();
  await expect(about.getByRole("img", { name: /cover image$/ })).toHaveAttribute("src", mcpCover);
  await call("update_community", { sub_account_id: subAccountId, community_id: main!.id, cover_image_url: "" });
  await member.reload();
  await expect(about.getByTestId("about-cover-fallback")).toBeVisible();
  await expect(about.getByTestId("about-cover")).toHaveCount(0);

  // Phones: the card sits under the feed at the same 16:9, with no sideways scroll.
  await call("update_community", { sub_account_id: subAccountId, community_id: main!.id, cover_image_url: uiCover });
  await member.setViewportSize({ width: 390, height: 844 });
  await member.reload();
  const phoneCover = about.getByRole("img", { name: /cover image$/ });
  await phoneCover.scrollIntoViewIfNeeded();
  const phoneBox = (await phoneCover.boundingBox())!;
  expect(phoneBox.width / phoneBox.height).toBeCloseTo(16 / 9, 1);
  expect(await member.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await context.close();
});
