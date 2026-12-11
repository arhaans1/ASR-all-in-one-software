import { createHash, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// A CAM funnel built only through the MCP connector (signed in with OAuth, as Claude would be): Razorpay connected,
// the ₹699 course with an order bump, upsell and downsell, a coupon, a Meta dataset with a write-only token on the
// funnel, the funnel's product set and published. Then a buyer uses the live checkout with the bump and the coupon.
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const TOKEN = `EAAB${randomBytes(24).toString("hex")}`;

async function connect(page: Page, request: APIRequestContext) {
  const { client_id } = await (await request.post("/api/oauth/register", { data: { client_name: "Claude", redirect_uris: [REDIRECT] } })).json();
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest().toString("base64url");
  let hit: URL | null = null;
  await page.route(`${REDIRECT}**`, (route) => ((hit = new URL(route.request().url())), route.fulfill({ status: 200, body: "ok" })));
  await page.goto(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s", resource: "http://localhost/api/mcp" })}`);
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => hit?.searchParams.get("code") ?? "").not.toBe("");
  const res = await request.post("/api/oauth/token", { form: { grant_type: "authorization_code", code: hit!.searchParams.get("code")!, redirect_uri: REDIRECT, client_id, code_verifier: verifier } });
  const { access_token } = await res.json();
  let id = 0;
  /** Calls one tool; returns its JSON reply, or throws with the tool's error message. */
  return async <T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T> => {
    const r = await request.post("/api/mcp", {
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: `Bearer ${access_token}` },
      data: { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } },
    });
    const text = await r.text();
    const body = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))!.slice(6));
    const result = body.result as { content: { text: string }[]; isError?: boolean };
    if (result.isError) throw new Error(`${name}: ${result.content[0]!.text}`);
    return JSON.parse(result.content[0]!.text) as T;
  };
}

test("MCP: a CAM funnel with bump, upsell, downsell, coupon and Meta tracking, built and published with no clicks in the app", async ({ page, request, browser }) => {
  const { subAccountId: sub } = await newWorkspace(page, "Mcpcam");
  const mcp = await connect(page, request);

  expect(await mcp("connect_payment_gateway", { sub_account_id: sub, provider: "razorpay", key_id: "rzp_test_mcp123", key_secret: "e2e_test_secret", webhook_secret: "e2e_webhook_secret" })).toMatchObject({ connected: true });
  const product = (name: string, price: number) => mcp<{ id: string; checkoutUrl: string }>("create_product", { sub_account_id: sub, name, price });
  const workbook = await product("Calm Kids workbook", 199);
  const programme = await product("Calm Kids programme", 4999);
  const starter = await product("Calm Kids starter calls", 1999);
  const course = await product("Calm Kids course", 699);
  const offers = await mcp("update_product", {
    sub_account_id: sub,
    product_id: course.id,
    order_bump: { product_id: workbook.id, headline: "Yes, add the workbook for ₹199" },
    upsell: { product_id: programme.id, headline: "Join the full programme" },
    downsell: { product_id: starter.id, headline: "Just the starter calls" },
  });
  expect(offers).toMatchObject({ orderBump: { productId: workbook.id }, upsell: { productId: programme.id }, downsell: { productId: starter.id } });
  // The database's own check comes back as a message.
  await expect(mcp("update_product", { sub_account_id: sub, product_id: course.id, order_bump: { product_id: course.id } })).rejects.toThrow("A product can't be its own order bump.");

  expect(await mcp("create_coupon", { sub_account_id: sub, code: "launch20", kind: "percent", value: 20, product_ids: [course.id] })).toMatchObject({ created: true, code: "LAUNCH20", discount: "20% off" });
  expect(await mcp("create_coupon", { sub_account_id: sub, code: "LAUNCH20", kind: "fixed", value: 50 })).toMatchObject({ created: false, kind: "percent" });

  const dataset = await mcp<{ id: string; has_token: boolean }>("save_meta_dataset", { sub_account_id: sub, pixel_id: "123456789012345", name: "Calm Kids pixel", conversions_api_token: TOKEN });
  expect(dataset).toMatchObject({ created: true, has_token: true });
  expect(JSON.stringify(dataset)).not.toContain(TOKEN);
  const [stored] = await db<{ encrypted_token: string; token_hint: string }[]>`select encrypted_token, token_hint from meta_datasets where id = ${dataset.id}`;
  expect(stored!.encrypted_token).not.toContain(TOKEN);
  expect(stored!.token_hint).toBe(TOKEN.slice(-4));

  const funnel = await mcp<{ id: string }>("create_funnel_from_template", { sub_account_id: sub, type: "cam", name: unique("Calm Kids") });
  await mcp("update_funnel", { sub_account_id: sub, funnel_id: funnel.id, settings: { offerProductId: course.id } });
  const tracking = await mcp("set_tracking", { sub_account_id: sub, funnel_id: funnel.id, meta_dataset_id: dataset.id, auto_events: { view_content: true } });
  expect(tracking).toMatchObject({ funnel: { meta_dataset: { id: dataset.id, pixel_id: "123456789012345" }, uses_site_dataset: false, auto_events: { viewContent: true } } });
  await expect(mcp("publish_funnel", { sub_account_id: sub, funnel_id: funnel.id })).rejects.toThrow(/Placeholder text is still in this funnel: Page “/);
  const live = await mcp<{ status: string; steps: { liveUrl: string | null }[] }>("publish_funnel", { sub_account_id: sub, funnel_id: funnel.id, allow_placeholders: true });
  expect(live.status).toBe("published");
  const [state] = await db<{ status: string; product: string }[]>`select status, settings->>'offerProductId' as product from funnels where id = ${funnel.id}`;
  expect(state).toEqual({ status: "published", product: course.id });
  const firstPage = live.steps.find((s) => s.liveUrl)!.liveUrl!;
  expect((await request.get(new URL(firstPage).pathname)).status()).toBe(200);

  // A buyer on the checkout: bump ticked and the coupon, which is for the course only (docs/PAYMENTS.md) → 699 − 20% + 199 = ₹758.20.
  const buyer = await browser.newPage();
  await buyer.goto(new URL(course.checkoutUrl).pathname);
  await buyer.getByLabel("Your name").fill("Meera Iyer");
  await buyer.getByLabel("Email").fill(`${unique("meera")}@gmail.com`);
  await buyer.getByLabel("Phone").fill("98450 44444");
  await buyer.getByRole("checkbox", { name: /Yes, add the workbook/ }).check();
  await buyer.getByRole("button", { name: "Have a coupon code?" }).click();
  await buyer.getByLabel("Coupon code").fill("launch20");
  await buyer.getByRole("button", { name: "Apply" }).click();
  await expect(buyer.getByText(/LAUNCH20: ₹139\.80 off/)).toBeVisible();
  await expect(buyer.getByRole("button", { name: /Pay ₹758\.20/ })).toBeVisible();

  // Every change was made as the person (audit log).
  const audited = await db<{ entity_type: string }[]>`select distinct entity_type from audit_log where sub_account_id = ${sub} and actor_user_id is not null and entity_type in ('products', 'coupons', 'meta_datasets', 'funnels')`;
  expect(audited.map((r) => r.entity_type).sort()).toEqual(["coupons", "funnels", "meta_datasets", "products"]);
});
