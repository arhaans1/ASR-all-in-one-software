/**
 * Saves a Google sign-in for the bot (docs/NOTETAKER.md "Its own Google account"). Run on a computer with a screen and Chrome:
 *   pnpm --filter @asr/meeting-bot run login -- google-state.json
 * A second word is a proxy to sign in through (the server's own address, by ssh -D): socks5://127.0.0.1:1080
 * The file is as good as the account's password: copy it to the server and delete it from the computer.
 */
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { chromium } from "playwright-core";
import { signedInCookies, whoIs } from "./google";

const [file = "google-state.json", proxy] = process.argv.slice(2).filter((a) => a !== "--");
const profile = await mkdtemp(join(tmpdir(), "notetaker-"));
try {
  // A profile of its own, as Chrome makes for a new person. Google refuses to sign in to a window marked as automated.
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    channel: "chrome",
    viewport: null,
    ignoreDefaultArgs: ["--enable-automation"],
    args: ["--disable-blink-features=AutomationControlled"],
    ...(proxy ? { proxy: { server: proxy } } : {}),
  });
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto("https://accounts.google.com/");
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  await ask.question("Sign in as the notetaker's own Google account in the window, then press Enter here. ");
  ask.close();
  const who = await whoIs(page).catch(() => null);
  const state = await context.storageState();
  await context.close();
  if (who === "nobody" || !signedInCookies(state.cookies)) {
    console.error("Nobody is signed in in that window. Nothing was saved; run this again.");
    process.exitCode = 1;
  } else {
    await writeFile(file, JSON.stringify(state), { mode: 0o600 });
    await chmod(file, 0o600);
    console.log(`Saved ${file}${who ? ` for ${who.name} (${who.email})` : ""}`);
  }
} finally {
  await rm(profile, { recursive: true, force: true });
}
