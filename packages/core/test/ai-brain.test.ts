import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addBrainDocument, brainPrompt, documentText, getBrain, listVoiceKeys, loadBrain, loggableArgs, removeBrainDocument, saveBrain, saveVoiceKey, searchBrain } from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);

beforeAll(async () => {
  process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  t = await createTestDb();
  owner = await t.createUser("brain-owner@example.com");
  agencyId = (await as((tx) => tx.execute<{ v: string }>(sql`select app.create_agency('Brain Agency', 'brain-agency') as v`)))[0]!.v;
  await t.admin.execute(sql`insert into ai_agent_agency_access (agency_id, voice, assistant) values (${agencyId}, true, true)`);
});
afterAll(() => t?.cleanup());

describe("the brain", () => {
  it("saves only what was given, keeps documents, and loads the same for the server", async () => {
    const who = { agencyId, subAccountId: null };
    await as((tx) => saveBrain(tx, who, owner, { personaName: "Asha", language: "english", dos: "Confirm the date", faqs: [{ q: "Refunds?", a: "Within 7 days." }, { q: "", a: "dropped" }] }));
    await as((tx) => saveBrain(tx, who, owner, { offers: "Meta ads management" }));
    const doc = await as((tx) => addBrainDocument(tx, who, owner, { title: "Onboarding", content: "Kickoff call happens within 48 hours of payment.\n\n\n\nWe need ad account access." }));
    const b = await as((tx) => getBrain(tx, who));
    expect(b.settings).toMatchObject({ personaName: "Asha", language: "english", offers: "Meta ads management", faqs: [{ q: "Refunds?", a: "Within 7 days." }], maxCallMinutes: 20 });
    expect(b.documents).toMatchObject([{ id: doc, title: "Onboarding", fromLibrary: false }]);
    const loaded = await withService(t.admin, (tx) => loadBrain(tx, who));
    expect(loaded.settings).toEqual(b.settings);
    const prompt = brainPrompt(loaded);
    expect(prompt).toContain("Confirm the date");
    expect(prompt).toContain("- Onboarding");
    expect(prompt).not.toContain("48 hours");
    expect(searchBrain(loaded, "when is the kickoff call?")[0]).toMatchObject({ title: "Onboarding" });
    expect(searchBrain(loaded, "refunds")[0]).toEqual({ title: "Refunds?", text: "Within 7 days." });
    expect(searchBrain(loaded, "zzz")).toEqual([]);
    await as((tx) => removeBrainDocument(tx, who, doc));
    expect((await as((tx) => getBrain(tx, who))).documents).toEqual([]);
  });

  it("seals voice keys and shows only the hint", async () => {
    const who = { agencyId, subAccountId: null };
    await as((tx) => saveVoiceKey(tx, who, { provider: "openai", apiKey: "sk-test-0123456789abcdefWXYZ", model: "gpt-realtime-2.1", voice: "marin" }));
    await as((tx) => saveVoiceKey(tx, who, { provider: "openai", model: "gpt-realtime-2.1-mini", voice: "cedar" }));
    expect(await as((tx) => listVoiceKeys(tx, who))).toEqual([{ provider: "openai", keyHint: "WXYZ", model: "gpt-realtime-2.1-mini", voice: "cedar", mind: "", mindModel: "", savedKey: false, inUse: true }]);
    const [raw] = await t.admin.execute<{ encrypted_key: string }>(sql`select encrypted_key from ai_voice_keys`);
    expect(raw!.encrypted_key).toMatch(/^v1\./);
  });

  it("reads text files and PDFs, and refuses others", async () => {
    expect(await documentText({ name: "a.txt", mime: "text/plain" }, new TextEncoder().encode("नमस्ते"))).toBe("नमस्ते");
    const pdf = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 41>>stream\nBT /F1 18 Tf 20 200 Td (Hello brain) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>";
    expect(await documentText({ name: "a.pdf", mime: "application/pdf" }, new TextEncoder().encode(pdf))).toContain("Hello brain");
    await expect(documentText({ name: "a.png", mime: "image/png" }, new Uint8Array([1]))).rejects.toThrow(/PDF, Word/);
    await expect(documentText({ name: "a.pdf", mime: "application/pdf" }, new Uint8Array([1, 2]))).rejects.toThrow(/damaged/);
  });

  it("keeps secrets and long text out of the log", () => {
    expect(loggableArgs({ api_key: "x", body: "a".repeat(600), nested: { password: "p", n: 1 } })).toEqual({ api_key: "(hidden)", body: `${"a".repeat(500)}…`, nested: { password: "(hidden)", n: 1 } });
  });
});
