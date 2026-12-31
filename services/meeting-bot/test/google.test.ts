import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { googleAccount, readAccount, signedInCookies } from "../src/google";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "google-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const context = (name: string) => ({ storageState: async () => ({ cookies: [{ name, domain: ".google.com" }], origins: [] }) }) as unknown as BrowserContext;

describe("the notetaker's Google sign-in", () => {
  it("reads whose it is", () => {
    expect(readAccount("Google Account: ASR  Team Operations  \n(ASR.team@gmail.com)")).toEqual({ name: "ASR Team Operations", email: "asr.team@gmail.com" });
    expect(readAccount("Sign in")).toBeNull();
    expect(signedInCookies([{ name: "__Secure-1PSID", domain: ".google.com" }])).toBe(true);
    expect(signedInCookies([{ name: "NID", domain: ".google.com" }, { name: "SID", domain: ".notgoogle.com" }])).toBe(false);
  });

  it("goes on with the renewed session until a newer file is put there, and never keeps a signed-out one", async () => {
    const file = join(dir, "secret.json");
    const g = googleAccount({ file, dataDir: dir, name: "ASR Team", log: () => undefined });
    expect(await g.state()).toBeNull();
    writeFileSync(file, "{}");
    utimesSync(file, 1000, 1000);
    const first = (await g.state())!;
    expect(first.path).toBe(file);
    await g.keep(context("NID"), first.from);
    expect((await g.state())!.path).toBe(file);
    await g.keep(context("SID"), first.from);
    const kept = (await g.state())!.path;
    expect(kept).toBe(join(dir, "google-state.json"));
    expect(statSync(kept).mode & 0o777).toBe(0o600);
    utimesSync(file, 4e9, 4e9);
    expect((await g.state())!.path).toBe(file);
    await g.keep(context("SID"), first.from); // A meeting that began with the old one.
    expect((await g.state())!.path).toBe(file);
    expect(g.names()).toEqual(["ASR Team"]);
  });

  it("joins as a guest without one, and says so", async () => {
    const said: string[] = [];
    const g = googleAccount({ file: null, dataDir: dir, name: null, log: (m) => said.push(m) });
    await g.check();
    await g.check();
    expect(await g.state()).toBeNull();
    expect(said).toEqual([expect.stringContaining("joining as a guest")]);
  });
});
