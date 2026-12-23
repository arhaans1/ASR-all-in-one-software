import { expect, test } from "@playwright/test";
import { APP_URL, CRON_SECRET } from "../servers/env";
import { newWorkspace } from "./helpers";

// What keeps the app up on a busy day (docs/ARCHITECTURE.md "The sign-in page and the database", "The tick's schedule").

test("the sign-in page opens, and the app's own address leads to it", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByLabel("Email").first()).toBeVisible();
  const res = await page.request.get("/", { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers().location).toContain("/login");
  const health = await page.request.get("/api/health");
  expect(health.status()).toBe(200);
  expect(health.headers()["cache-control"]).toContain("no-store");
});

test("scanners get a 404 at once, not the sign-in page; signed-in pages still open", async ({ page }) => {
  for (const path of ["/wp-login.php", "/xmlrpc.php", "/.env", "/wp-admin/setup-config.php", "/.git/config"]) {
    const res = await page.request.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(404);
  }
  // The same on a client's domain.
  const client = await page.request.get("/wp-login.php", { headers: { host: "shop.example.com" }, maxRedirects: 0 });
  expect(client.status()).toBe(404);
  const { subAccountId } = await newWorkspace(page, "Busy");
  await page.goto(`/s/${subAccountId}/contacts`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("the jobs tick answers with and without every job, only with its secret", async ({ request }) => {
  const tick = (query: string, secret = CRON_SECRET) => request.post(`${APP_URL}/api/jobs/tick${query}`, { headers: { authorization: `Bearer ${secret}` } });
  expect((await tick("", "wrong")).status()).toBe(401);
  for (const query of ["", "?all=1"]) {
    const res = await tick(query);
    expect(res.status(), query).toBe(200);
  }
});
