import { existsSync } from "node:fs";
import { chmod, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Cookie, type Page } from "playwright-core";

const CHROME = "/usr/bin/google-chrome-stable";

/**
 * The browser as people have it: Google Chrome itself where it's installed (the server's image), on a screen, with its own name
 * and version. Playwright's Chromium is what's left when Chrome doesn't start.
 */
export async function launchBrowser(o: { path?: string; env?: Record<string, string>; args?: string[]; log?: (m: string) => void }): Promise<Browser> {
  const options = {
    headless: false,
    env: { ...process.env, ...o.env } as Record<string, string>,
    // Playwright mutes pages by itself only when headless; these have to be heard. Meet turns away browsers marked as automated.
    ignoreDefaultArgs: ["--mute-audio", "--enable-automation"],
    args: ["--lang=en-US", "--disable-blink-features=AutomationControlled", ...(o.args ?? [])],
  };
  if (o.path) return chromium.launch({ ...options, executablePath: o.path });
  if (existsSync(CHROME)) {
    try {
      return await chromium.launch({ ...options, executablePath: CHROME });
    } catch (error) {
      (o.log ?? (() => undefined))(`Chrome didn't start, using Chromium (${error instanceof Error ? error.message.split("\n")[0] : "error"})`);
    }
  }
  return chromium.launch(options);
}

/** Google's sign-in cookies: without them the rest of a session is worth nothing. */
export const signedInCookies = (cookies: Pick<Cookie, "name" | "domain">[]) => cookies.some((c) => /(^|\.)google\.com$/.test(c.domain) && /^(SID|__Secure-[13]PSID)$/.test(c.name));

/** "Google Account: ASR Team (team@gmail.com)", the label of the round picture on Google's own pages. */
export function readAccount(label: string | null): { name: string; email: string } | null {
  const m = /^Google Account:\s*([\s\S]+?)\s*\(([^()\s]+@[^()\s]+)\)/i.exec(label ?? "");
  return m ? { name: m[1]!.replace(/\s+/g, " ").trim(), email: m[2]!.toLowerCase() } : null;
}

export type GoogleAccount = {
  /** The session to open a browser with, or null to join as a guest. */
  state: () => Promise<{ path: string; from: number } | null>;
  names: () => string[];
  /** Keeps the session as Google left it after a visit: Google renews its cookies all the time, and old ones stop working. */
  keep: (context: BrowserContext, from: number) => Promise<void>;
  /** A page asked it for a name though it has a session. */
  ended: () => void;
  check: () => Promise<void>;
};

/**
 * The notetaker's own Google sign-in (docs/NOTETAKER.md "Its own Google account"). `file` is what the login command made
 * (read-only on the server); the renewed session lives next to the recordings and is used until a newer file is put there.
 */
export function googleAccount(o: { file: string | null; dataDir: string; name: string | null; path?: string; log: (m: string) => void }): GoogleAccount {
  const kept = join(o.dataDir, "google-state.json");
  const changed = (f: string) => stat(f).then((s) => s.mtimeMs, () => 0);
  let account: { name: string; email: string } | null = null;
  let said = "";
  const say = (m: string) => {
    if (m !== said) o.log(m);
    said = m;
  };
  const over = () => say("the Google sign-in has ended: joining as a guest, which Google often blocks. Make a new one (deploy/meeting-bot/README.md)");

  const self: GoogleAccount = {
    state: async () => {
      if (!o.file) return null;
      const from = await changed(o.file);
      if (!from) return null;
      return { path: (await changed(kept)) > from ? kept : o.file, from };
    },
    names: () => [...new Set([o.name, account?.name].filter((n): n is string => !!n))],
    keep: async (context, from) => {
      // A new file was put there since: this session is the old one.
      if (!o.file || (await changed(o.file)) !== from) return;
      const state = await context.storageState();
      if (!signedInCookies(state.cookies)) return;
      const next = `${kept}.${process.pid}.${Math.random().toString(36).slice(2)}`;
      await writeFile(next, JSON.stringify(state), { mode: 0o600 });
      await chmod(next, 0o600);
      await rename(next, kept);
    },
    ended: over,
    check: async () => {
      const s = await self.state();
      if (!s) return say(o.file ? "MEETING_BOT_GOOGLE_STATE isn't there: joining as a guest, which Google often blocks" : "no Google sign-in set up: joining as a guest, which Google often blocks (deploy/meeting-bot/README.md)");
      let browser: Browser | null = null;
      try {
        browser = await launchBrowser({ path: o.path, log: o.log });
        const context = await browser.newContext({ locale: "en-US", viewport: null, storageState: s.path });
        const page = await context.newPage();
        const found = await whoIs(page);
        if (found === "nobody") return over();
        if (found) account = found;
        await self.keep(context, s.from);
        say(found ? `signed in to Google as ${found.name} (${found.email})` : "has a Google sign-in, but couldn't read whose: set MEETING_BOT_GOOGLE_NAME to the account's name");
      } catch (error) {
        o.log(`couldn't check the Google sign-in (${error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : "error"})`);
      } finally {
        await browser?.close().catch(() => undefined);
      }
    },
  };
  return self;
}

/** Whose session it is, by Google's own account page. "nobody": signed out; null: can't tell. */
export async function whoIs(page: Page): Promise<{ name: string; email: string } | "nobody" | null> {
  await page.goto("https://myaccount.google.com/?hl=en", { waitUntil: "domcontentloaded", timeout: 60_000 });
  const label = await page.locator('[aria-label^="Google Account:"]').first().getAttribute("aria-label", { timeout: 15_000 }).catch(() => null);
  const found = readAccount(label);
  if (found) return found;
  const u = new URL(page.url());
  return u.hostname === "accounts.google.com" || !signedInCookies(await page.context().cookies("https://myaccount.google.com")) ? "nobody" : null;
}
