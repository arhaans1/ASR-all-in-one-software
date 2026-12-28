import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// /login's codes and sign-in link (docs/ARCHITECTURE.md "Sign-in codes"), the server actions with the database, request
// and sending replaced: an address or number with no account gets a clear error and nothing is sent, the limits answer
// first, and an account's own address or number goes on as before.
vi.mock("server-only", () => ({}));
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const USER = "33333333-2222-4333-8444-555555555555";
const NO_EMAIL = "No account found for that email. Double-check for typos or ask your admin for an invite.";
const NO_PHONE = "No account is linked to this WhatsApp number. Sign in with your email first, then add your number in My profile → Sign-in & security.";
const INVITE = { kind: "team", token: "t".repeat(32), email: "new@example.com", place: null, next: `/invite/${"t".repeat(32)}` };

type Issued = { status: string; user_id: string | null; wait_seconds: number };
const later: (() => Promise<void>)[] = [];
const emails: { user: { email: string }; email_data: { token: string } }[] = [];
const whatsapps: { to: string; code: string }[] = [];
let issued: Issued;
let issues = 0;
let invite: typeof INVITE | null;
const signInWithOtp = vi.fn();

vi.mock("next/navigation", () => ({ redirect: () => undefined, unstable_rethrow: () => undefined, notFound: () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/server", async (real) => ({ ...(await real<typeof import("next/server")>()), after: (fn: () => Promise<void>) => void later.push(fn) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "app.test", "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.7" }) }));
vi.mock("@/lib/session", () => ({ agencySignupAllowed: () => false }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: { signInWithOtp } }) }));
vi.mock("@/lib/auth-email-delivery", () => ({ deliverAuthEmails: async (p: (typeof emails)[number]) => (emails.push(p), { ok: true }) }));
vi.mock("@/lib/whatsapp-otp", () => ({ appWhatsAppCodes: async () => ({ on: true }), otpService: {}, requestAgency: async () => null }));
vi.mock("@asr/db", async (real) => ({
  ...(await real<typeof import("@asr/db")>()),
  getDatabase: () => ({}),
  // Two statements are left: the look for an open invitation (none here) and app.login_otp_issue, which counts the request.
  withService: async (_db: unknown, fn: (tx: unknown) => unknown) =>
    fn({ execute: async (q: unknown) => (JSON.stringify(q).includes("app.open_invitation_email") ? [{ e: null }] : (issues++, [{ otp_id: "o1", ...issued }])) }),
}));
vi.mock("@asr/core", async (real) => ({
  ...(await real<typeof import("@asr/core")>()),
  loginInvitation: async () => invite,
  sendRoutedOtp: async (_run: unknown, _route: unknown, to: string, code: string) => void whatsapps.push({ to, code }),
}));

const { sendLoginCodeAction } = await import("../src/app/login/code-actions");
const { sendSignInLinkAction } = await import("../src/app/login/actions");
const askLink = (email: string) => {
  const form = new FormData();
  form.set("email", email);
  return sendSignInLinkAction(undefined, form);
};

beforeEach(() => {
  for (const list of [later, emails, whatsapps]) list.length = 0;
  issues = 0;
  issued = { status: "sent", user_id: USER, wait_seconds: 0 };
  invite = null;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.com";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "pk_test";
  signInWithOtp.mockReset().mockResolvedValue({ error: null });
});

describe("sendLoginCodeAction", () => {
  it("refuses an email with no account, counting the request, and sends nothing", async () => {
    issued.user_id = null;
    expect(await sendLoginCodeAction({ channel: "email", value: "punith@typo.test" })).toEqual({ error: NO_EMAIL });
    expect(issues).toBe(1);
    expect(later).toEqual([]);
  });

  it("refuses a WhatsApp number nobody saved, counting the request, and sends nothing", async () => {
    issued.user_id = null;
    expect(await sendLoginCodeAction({ channel: "whatsapp", value: "98765 43210", country: "IN" })).toEqual({ error: NO_PHONE });
    expect(issues).toBe(1);
    expect(later).toEqual([]);
  });

  it("sends the code after the reply to an account's email or saved number", async () => {
    expect(await sendLoginCodeAction({ channel: "email", value: " Asha@Example.com " })).toEqual({ ok: true, data: { identifier: "asha@example.com" } });
    expect(await sendLoginCodeAction({ channel: "whatsapp", value: "98765 43210", country: "IN" })).toEqual({ ok: true, data: { identifier: "+919876543210" } });
    expect([...emails, ...whatsapps]).toEqual([]);
    for (const fn of later) await fn();
    expect(emails).toMatchObject([{ user: { email: "asha@example.com" }, email_data: { token: expect.stringMatching(/^\d{6}$/) } }]);
    expect(whatsapps).toEqual([{ to: "+919876543210", code: expect.stringMatching(/^\d{6}$/) }]);
  });

  it("lets the limits answer first, without saying whether there is an account", async () => {
    issued = { status: "rate_limited", user_id: null, wait_seconds: 600 };
    const limited = { error: "Too many codes asked for. Try again in 10 minutes, or sign in another way." };
    expect(await sendLoginCodeAction({ channel: "email", value: "punith@typo.test" })).toEqual(limited);
    expect(await sendLoginCodeAction({ channel: "whatsapp", value: "98765 43210" })).toEqual(limited);
  });

  it("still sends an invitation's code to an email with no account yet", async () => {
    issued.user_id = null;
    invite = INVITE;
    expect(await sendLoginCodeAction({ channel: "email", value: INVITE.email, next: INVITE.next })).toEqual({ ok: true, data: { identifier: INVITE.email } });
    expect(later).toHaveLength(1);
  });

  it("goes on to the code step for the app reviewers' demo email, though nothing is sent", async () => {
    vi.stubEnv("APP_REVIEW_DEMO_EMAIL", "reviewer@example.com");
    vi.stubEnv("APP_REVIEW_DEMO_OTP", "424242");
    // The same stand-in row answers app.app_review_account_ok.
    Object.assign(issued, { ok: true });
    expect(await sendLoginCodeAction({ channel: "email", value: "reviewer@example.com" })).toEqual({ ok: true, data: { identifier: "reviewer@example.com" } });
    expect(later).toEqual([]);
    vi.unstubAllEnvs();
  });
});

describe("sendSignInLinkAction", () => {
  it("refuses an email with no account without asking Supabase", async () => {
    issued.user_id = null;
    expect(await askLink("punith@typo.test")).toMatchObject({ error: NO_EMAIL });
    expect(signInWithOtp).not.toHaveBeenCalled();
  });

  it("counts against the same limits as the codes", async () => {
    issued = { status: "cooldown", user_id: null, wait_seconds: 42 };
    expect(await askLink("asha@example.com")).toMatchObject({ error: expect.stringContaining("Please wait 42 seconds") });
    expect(signInWithOtp).not.toHaveBeenCalled();
  });

  it("sends an account its link, and no code", async () => {
    expect(await askLink(" Asha@Example.com ")).toMatchObject({ ok: true, message: "A sign-in link is on its way. Check your inbox (and spam)." });
    expect(signInWithOtp.mock.calls[0]![0]).toMatchObject({ email: "asha@example.com", options: { shouldCreateUser: false } });
    expect(later).toEqual([]);
  });

  it("says so when Supabase has no such account or couldn't send", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    signInWithOtp.mockResolvedValueOnce({ error: { status: 422, message: "Signups not allowed for otp" } });
    expect(await askLink("asha@example.com")).toMatchObject({ error: NO_EMAIL });
    signInWithOtp.mockResolvedValueOnce({ error: { status: 500, message: "Error sending magic link email" } });
    expect(await askLink("asha@example.com")).toMatchObject({ error: expect.stringContaining("couldn't be sent") });
  });
});
