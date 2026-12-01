import { withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, exchangeOpenRouterCode, getAiCredential, openRouterAuthUrl, saveAiCredential } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("OpenRouter one-click connect", () => {
  it("builds the approval link, exchanges the code with PKCE, and saves the key like a pasted one", async () => {
    const url = new URL(openRouterAuthUrl("https://app.example/api/openrouter/callback", "c".repeat(43)));
    expect(url.origin + url.pathname).toBe("https://openrouter.ai/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({ callback_url: "https://app.example/api/openrouter/callback", code_challenge: "c".repeat(43), code_challenge_method: "S256" });

    const sent: Record<string, unknown>[] = [];
    const fake = (async (u: string, init?: RequestInit) => {
      sent.push({ url: u, ...JSON.parse(String(init?.body)) });
      return Response.json({ key: "sk-or-v1-" + "k".repeat(40) });
    }) as unknown as typeof fetch;
    const key = await exchangeOpenRouterCode("the-code", "v".repeat(43), fake);
    expect(sent[0]).toEqual({ url: "https://openrouter.ai/api/v1/auth/keys", code: "the-code", code_verifier: "v".repeat(43), code_challenge_method: "S256" });
    await expect(exchangeOpenRouterCode("bad", "v".repeat(43), (async () => Response.json({ error: { message: "Invalid code" } }, { status: 400 })) as unknown as typeof fetch)).rejects.toThrow("Invalid code");

    await as((tx) => saveAiCredential(tx, { agencyId, subAccountId, userId: owner }, { provider: "openrouter", model: "openai/gpt-5", apiKey: key }));
    expect(await as((tx) => getAiCredential(tx, subAccountId, "openrouter"))).toEqual({ provider: "openrouter", model: "openai/gpt-5", apiKey: key });
  });
});
