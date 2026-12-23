import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isBotProbe } from "../src/lib/bot-probe";

const ID = "9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9";

describe("isBotProbe", () => {
  it("knows what scanners ask for", () => {
    for (const p of ["/wp-login.php", "/xmlrpc.php", "//xmlrpc.php", "/blog/wp-admin/setup-config.php", "/wp-json/wp/v2/users", "/wp-includes/wlwmanifest.xml", "/.env", "/api/.env.local", "/.git/config", "/index.php/admin", "/shell.PHP7", "/cgi-bin/luci.cgi", "/default.aspx", "/.aws/credentials"])
      expect(isBotProbe(p), p).toBe(true);
    for (const p of ["/wp-content/plugins/x/readme.txt", "/wp-admin", "/wordpress", "/wordpress/index"]) {
      expect(isBotProbe(p, true), p).toBe(true);
      expect(isBotProbe(p), p).toBe(false); // a client's domain may redirect it
    }
  });

  it("leaves real addresses alone", () => {
    for (const p of ["/", "/login", `/s/${ID}/contacts`, `/p/${ID}/wordpress-course`, "/wp-course", "/.well-known/oauth-authorization-server", "/.well-known/acme-challenge/x.php", "/robots.txt", "/sitemap.xml", `/api/attachments/${ID}/notes.php`, "/api/mcp", "/_next/data/a.json", "/invite/abc.def", "/php-basics", "/cdn/site/a.example.com/_"])
      expect(isBotProbe(p, true), p).toBe(false);
  });

  it("no address of the app's own looks like one", () => {
    const root = join(import.meta.dirname, "../src/app");
    const routes = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && /^(?:page|route)\.tsx?$/.test(f.name))
      .map((f) => f.parentPath.slice(root.length).replace(/\/\([^)]+\)/g, "").replace(/\[\[?(?:\.\.\.)?[^\]]+\]\]?/g, "x") || "/");
    expect(routes.length).toBeGreaterThan(200);
    expect(routes.filter((r) => isBotProbe(r, true))).toEqual([]);
  });
});
