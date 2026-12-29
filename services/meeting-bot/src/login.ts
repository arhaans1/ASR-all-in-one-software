/**
 * Saves a Google sign-in for the bot (docs/NOTETAKER.md "Its own Google account"). Run on a computer with a screen:
 *   pnpm --filter @asr/meeting-bot run login -- google-state.json
 * The file is as good as the account's password: copy it to the server and delete it from the computer.
 */
import { chmod } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { chromium } from "playwright-core";

const file = process.argv.slice(2).find((a) => a !== "--") ?? "google-state.json";
const browser = await chromium.launch({ headless: false, channel: "chrome" });
const context = await browser.newContext();
await (await context.newPage()).goto("https://accounts.google.com/");
const ask = createInterface({ input: process.stdin, output: process.stdout });
await ask.question("Sign in as the notetaker's own Google account in the window, then press Enter here. ");
ask.close();
await context.storageState({ path: file });
await chmod(file, 0o600);
await browser.close();
console.log(`Saved ${file}`);
