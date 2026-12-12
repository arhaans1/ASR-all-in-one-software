import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

// Machine-to-machine endpoints (webhooks, jobs, Meta's callbacks) check their own caller, so signed-out requests must
// reach them instead of being sent to /login (Meta's webhook check is a plain GET with no session).
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims: async () => ({ data: null }) } }) }));
vi.mock("@asr/db", () => ({ getDatabase: () => ({}), withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}), withUser: () => false }));
vi.mock("@asr/core/two-factor", () => ({ mfaRequired: async () => false }));
vi.mock("@asr/core/domains", () => ({ resolveDomain: async () => null, publishedPageKind: async () => null, pageSlugRedirect: async () => null }));
vi.mock("@/lib/supabase/env", () => ({ supabaseEnv: () => ({ url: "https://x.supabase.co", key: "k" }) }));

const { proxy } = await import("../src/proxy");
const req = (path: string, method = "GET") => proxy(new NextRequest(`https://crm.example.test${path}`, { method, headers: { host: "crm.example.test" } }));

describe("proxy: machine-to-machine routes and public pages skip the sign-in", () => {
  it.each([
    ["GET", "/api/social/meta/webhook?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1"],
    ["POST", "/api/social/meta/webhook"],
    ["POST", "/api/social/meta/data-deletion"],
    ["POST", "/api/social/meta/deauthorize"],
    ["POST", "/api/email/inbound"],
    ["POST", "/api/email/ses-events"],
    ["POST", "/api/auth/send-email"],
    ["POST", "/api/payments/webhook/razorpay/00000000-0000-4000-8000-000000000000"],
    ["POST", "/api/billing/webhook/razorpay"],
    ["GET", "/api/channels/whatsapp?hub.mode=subscribe"],
    ["POST", "/api/channels/whatsapp/00000000-0000-4000-8000-000000000000"],
    ["GET", "/api/jobs/tick"],
    ["POST", "/api/ai/jobs/run"],
    ["GET", "/data-deletion"],
    ["GET", "/api/app-icon?p=branding%2Fa%2Flogo-1.png&k=192&c=2563eb"],
    ["GET", "/app.webmanifest?n=Acme&p=branding%2Fa%2Flogo-1.png&c=ff6600"],
    ["GET", "/data-deletion?code=abc"],
    ["GET", "/privacy"],
    ["GET", "/terms"],
  ])("%s %s", async (method, path) => {
    const res = await req(path, method);
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("connecting accounts still needs the session", async () => {
    for (const path of ["/api/social/meta/start?sub=x", "/api/social/meta/callback?code=x", "/api/youtube-oauth/start", "/api/calendar-oauth/google/callback"]) {
      expect((await req(path)).headers.get("location")).toMatch(/^https:\/\/crm\.example\.test\/login\?next=/);
    }
  });
});
