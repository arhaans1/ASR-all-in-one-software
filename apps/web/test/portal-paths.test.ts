import { isPortalPath } from "@asr/core/site-redirects";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A saved redirect on a portal's domain never takes over one of the portal's own pages (docs/FUNNELS.md "Sitemap,
// robots.txt and redirects"): the list in packages/core/src/portal-paths.ts covers every route of the portal.
const ID = "99999999-2222-4333-8444-555555555555";
const ROOT = join(__dirname, "../src/app/learn/[subAccountId]");
function routes(dir: string, path: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (!e.isDirectory()) return /^(page|route)\.tsx?$/.test(e.name) ? [path || "/"] : [];
    if (e.name.startsWith("[[...")) return [path, `${path}/${ID}`, `${path}/${ID}/c/${ID}`];
    return routes(join(dir, e.name), `${path}/${e.name.startsWith("[") ? ID : e.name}`);
  });
}

describe("isPortalPath", () => {
  it("knows every page and file of the portal", () => {
    const all = routes(ROOT, "");
    expect(all.length).toBeGreaterThan(30);
    for (const path of [...all, "/login", "/calendar/", `/C/${ID}`.toLowerCase(), "/access/a.signed.token", "/apps/habit-tracker", "/messages/new"]) expect(isPortalPath(path), path).toBe(true);
  });

  it("leaves other communities' addresses to the redirects", () => {
    for (const path of ["/communities/groups/private-unwind-learning/home", "/communities", "/courses/library-v2", "/groups/my-old-group", "/c/old-course", `/groups/${ID}/home`, "/community/old/p/post", "/calendar/may", "/homepage"]) expect(isPortalPath(path), path).toBe(false);
  });
});
