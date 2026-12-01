import { withService, withUser, type UserTx } from "@asr/db";
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { authorizeInput, clientForAuthorize, createAuthorizationCode, listMyOAuthApps, OAuthError, registerClient, resolveOAuthToken, revokeMyOAuthApp, revokeOAuthToken, tokenGrant } from "../src";

let t: TestDb;
let person: string;
let other: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

beforeAll(async () => {
  t = await createTestDb();
  person = await t.createUser("person@example.com");
  other = await t.createUser("other@example.com");
});
afterAll(async () => {
  await t?.cleanup();
});

describe("OAuth for the MCP connector", () => {
  it("register → approve → code with PKCE → tokens → resolve → refresh (rotating) → revoke", async () => {
    await expect(server((tx) => registerClient(tx, { client_name: "Evil", redirect_uris: ["http://evil.example/cb"] }))).rejects.toMatchObject({ code: "invalid_redirect_uri" });
    const reg = await server((tx) => registerClient(tx, { client_name: "Claude", redirect_uris: [REDIRECT] }));
    expect(reg).toMatchObject({ client_name: "Claude", token_endpoint_auth_method: "none" });
    expect(reg).not.toHaveProperty("client_secret");

    const req = authorizeInput.parse({ response_type: "code", client_id: reg.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "xyz" });
    expect(authorizeInput.safeParse({ ...req, code_challenge_method: "plain" }).success).toBe(false);
    expect(await as(person, (tx) => clientForAuthorize(tx, req))).toEqual({ name: "Claude" });
    expect(await as(person, (tx) => clientForAuthorize(tx, { ...req, redirect_uri: "https://evil.example/cb" }))).toBeNull();
    await expect(as(person, (tx) => createAuthorizationCode(tx, { ...req, redirect_uri: "https://evil.example/cb" }))).rejects.toThrow();
    const code = await as(person, (tx) => createAuthorizationCode(tx, req));

    // Wrong verifier fails and burns the code; a fresh code with the right verifier works once.
    await expect(server((tx) => tokenGrant(tx, { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: reg.client_id, code_verifier: "x".repeat(43) }, null))).rejects.toMatchObject({ code: "invalid_grant" });
    const code2 = await as(person, (tx) => createAuthorizationCode(tx, req));
    const tokens = await server((tx) => tokenGrant(tx, { grant_type: "authorization_code", code: code2, redirect_uri: REDIRECT, client_id: reg.client_id, code_verifier: verifier }, null));
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "mcp" });
    await expect(server((tx) => tokenGrant(tx, { grant_type: "authorization_code", code: code2, redirect_uri: REDIRECT, client_id: reg.client_id, code_verifier: verifier }, null))).rejects.toMatchObject({ code: "invalid_grant" });

    expect(await server((tx) => resolveOAuthToken(tx, tokens.access_token))).toMatchObject({ userId: person, clientId: reg.client_id });
    expect(await server((tx) => resolveOAuthToken(tx, "asr_at_nope"))).toBeNull();

    // Refresh rotates: the old refresh and access tokens stop working.
    const next = await server((tx) => tokenGrant(tx, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: reg.client_id }, null));
    expect(await server((tx) => resolveOAuthToken(tx, tokens.access_token))).toBeNull();
    expect(await server((tx) => resolveOAuthToken(tx, next.access_token))).toMatchObject({ userId: person });
    await expect(server((tx) => tokenGrant(tx, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: reg.client_id }, null))).rejects.toMatchObject({ code: "invalid_grant" });

    // The person sees and revokes the app; others don't see it.
    const apps = await as(person, (tx) => listMyOAuthApps(tx));
    expect(apps.map((a) => a.client_name)).toEqual(["Claude"]);
    expect(await as(other, (tx) => listMyOAuthApps(tx))).toEqual([]);
    await expect(as(other, (tx) => revokeMyOAuthApp(tx, other, apps[0]!.id))).rejects.toThrow("isn't connected");
    await as(person, (tx) => revokeMyOAuthApp(tx, person, apps[0]!.id));
    expect(await server((tx) => resolveOAuthToken(tx, next.access_token))).toBeNull();
  });

  it("confidential clients must authenticate; revocation endpoint works", async () => {
    const reg = await server((tx) => registerClient(tx, { client_name: "ChatGPT", redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"], token_endpoint_auth_method: "client_secret_post" }));
    expect(reg.client_secret).toMatch(/^asr_cs_/);
    const req = authorizeInput.parse({ response_type: "code", client_id: reg.client_id, redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect", code_challenge: challenge, code_challenge_method: "S256" });
    const code = await as(person, (tx) => createAuthorizationCode(tx, req));
    const body = { grant_type: "authorization_code", code, redirect_uri: req.redirect_uri, client_id: reg.client_id, code_verifier: verifier };
    await expect(server((tx) => tokenGrant(tx, body, null))).rejects.toMatchObject({ code: "invalid_client", status: 401 });
    const tokens = await server((tx) => tokenGrant(tx, body, { clientId: reg.client_id, secret: reg.client_secret! }));
    await server((tx) => revokeOAuthToken(tx, tokens.refresh_token, reg.client_id, reg.client_secret!));
    expect(await server((tx) => resolveOAuthToken(tx, tokens.access_token))).toBeNull();
    expect(new OAuthError("invalid_grant", "x").toJSON()).toEqual({ error: "invalid_grant", error_description: "x" });
  });
});
