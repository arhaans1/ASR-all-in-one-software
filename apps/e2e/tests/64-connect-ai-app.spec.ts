import { createHash, randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { newWorkspace } from "./helpers";

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const b64url = (b: Buffer) => b.toString("base64url");

/** Waits for the browser to be sent back to the AI app, answers it, and returns the query it carried. */
async function callback(page: Page, click: () => Promise<void>) {
  let hit: URL | null = null;
  await page.route(`${REDIRECT}**`, (route) => {
    hit = new URL(route.request().url());
    return route.fulfill({ status: 200, contentType: "text/html", body: "<p>Back in the AI app</p>" });
  });
  await click();
  await expect.poll(() => hit?.toString() ?? "").toContain(REDIRECT);
  await page.unroute(`${REDIRECT}**`);
  return hit!.searchParams;
}

test("Connect an AI app: signed out → sign in → consent (deny, then allow), tokens work on the MCP endpoint, the app is listed and disconnecting cuts it off", async ({ page, request, browser }) => {
  const { email } = await newWorkspace(page, "Connect");

  // The AI app registers itself (dynamic client registration); a non-https redirect is refused.
  const bad = await request.post("/api/oauth/register", { data: { client_name: "Sneaky", redirect_uris: ["http://evil.example/cb"] } });
  expect(bad.status()).toBe(400);
  const reg = await request.post("/api/oauth/register", { data: { client_name: "Claude", redirect_uris: [REDIRECT] } });
  expect(reg.status()).toBe(201);
  const { client_id } = await reg.json();

  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const authorize = `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s-123", resource: "http://localhost/api/mcp" })}`;

  // A request with another return address isn't valid.
  await page.goto(authorize.replace(encodeURIComponent(REDIRECT), encodeURIComponent("https://evil.example/cb")));
  await expect(page.getByText("This connection request isn't valid")).toBeVisible();

  // Signed out: sign in first, then land back on the consent screen with the request intact.
  const ctx = await browser.newContext();
  const fresh = await ctx.newPage();
  await fresh.goto(authorize);
  await expect(fresh).toHaveURL(/\/login\?next=/);
  await fresh.getByRole("link", { name: "Use your password instead" }).click();
  await fresh.getByLabel("Password").waitFor();
  await fresh.getByLabel("Email").fill(email);
  await fresh.getByLabel("Password").fill("e2e-password-1");
  await fresh.getByRole("button", { name: "Sign in" }).click();
  await expect(fresh.getByText("Claude wants to connect")).toBeVisible();
  await expect(fresh.getByText(`to ASR All-in-One as ${email}`)).toBeVisible();
  await expect(fresh.getByText(/1 agency and their client accounts/)).toBeVisible();

  // Deny: the app is told so, with its state.
  const denied = await callback(fresh, () => fresh.getByRole("button", { name: "Deny" }).click());
  expect(denied.get("error")).toBe("access_denied");
  expect(denied.get("state")).toBe("s-123");

  // Allow: a code comes back, and the app swaps it (with the PKCE verifier) for tokens.
  await fresh.goto(authorize);
  const allowed = await callback(fresh, () => fresh.getByRole("button", { name: "Allow" }).click());
  expect(allowed.get("state")).toBe("s-123");
  const code = allowed.get("code")!;
  expect(code).toBeTruthy();
  const tokenRes = await request.post("/api/oauth/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id, code_verifier: verifier } });
  expect(tokenRes.status()).toBe(200);
  const tokens = await tokenRes.json();
  expect(tokens).toMatchObject({ token_type: "Bearer", scope: "mcp" });
  // A code works once.
  expect((await request.post("/api/oauth/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id, code_verifier: verifier } })).status()).toBe(400);

  // The MCP endpoint: without a token it asks for sign-in; with one it answers as the person.
  const mcp = (token?: string) =>
    request.post("/api/mcp", {
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      data: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    });
  const anon = await mcp();
  expect(anon.status()).toBe(401);
  expect(anon.headers()["www-authenticate"]).toContain("resource_metadata=");
  const listed = await mcp(tokens.access_token);
  expect(listed.status()).toBe(200);
  expect(await listed.text()).toContain('"tools"');

  // The person sees the app under Connected AI apps, and disconnecting stops its token.
  await fresh.goto("/account/apps");
  // When it was connected, in India time (the server runs in UTC).
  const ist = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
  const connected = (await fresh.getByText(/^Connected \d/).textContent())!;
  expect([-1, 0, 1].map((m) => `Connected ${ist.format(new Date(Date.now() + m * 60_000))}`)).toContain(connected.split(" · ")[0]);
  await fresh.getByRole("button", { name: "Disconnect Claude" }).click();
  await expect(fresh.getByText("No AI apps connected")).toBeVisible();
  expect((await mcp(tokens.access_token)).status()).toBe(401);
  expect((await request.post("/api/oauth/token", { form: { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id } })).status()).toBe(400);
  await ctx.close();
});
