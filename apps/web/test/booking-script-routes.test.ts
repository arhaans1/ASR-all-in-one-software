import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BOOKING_SCRIPT } from "@asr/core";
import { describe, expect, it } from "vitest";

// booking.js runs on outside pages, so a wrong address only shows up live (it once asked /api/contact-link, which
// isn't a route). Every /api address it calls must be a route of this app.
const APP = join(__dirname, "../src/app");

/** True when the address matches a route folder (a [param] folder matches any one part). */
function isRoute(path: string): boolean {
  let dir = APP;
  for (const part of path.split("/").filter(Boolean)) {
    if (existsSync(join(dir, part))) dir = join(dir, part);
    else {
      const param = readdirSync(dir).find((d) => /^\[[^.\]]+\]$/.test(d));
      if (!param) return false;
      dir = join(dir, param);
    }
  }
  return existsSync(join(dir, "route.ts"));
}

describe("booking.js", () => {
  it("calls only addresses that are routes of the app", () => {
    // Each '/api/…' literal up to its query; one ending in "/" is followed by an id ('/api/book/'+id).
    const calls = [...new Set([...BOOKING_SCRIPT.matchAll(/'(\/api\/[^'?]*)/g)].map((m) => (m[1]!.endsWith("/") ? `${m[1]}x` : m[1]!)))];
    expect(calls).toContain("/api/forms/contact-link");
    expect(calls).toContain("/api/book/x");
    for (const c of calls) expect(isRoute(c), c).toBe(true);
    expect(isRoute("/api/contact-link")).toBe(false);
  });
});
