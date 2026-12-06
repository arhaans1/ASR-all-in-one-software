import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Map([["host", "app.example.com"], ["x-forwarded-proto", "https"]]) }));
const signInWithOtp = vi.fn();
const createClient = vi.fn((..._args: unknown[]) => ({ auth: { signInWithOtp } }));
vi.mock("@supabase/supabase-js", () => ({ createClient: (...args: unknown[]) => createClient(...args) }));

const { sendSignInLink } = await import("@/lib/supabase/sign-in-link");

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.com";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "pk_test";
  signInWithOtp.mockReset();
  createClient.mockClear();
});

describe("sign-in links", () => {
  it("never creates an account, keeps no session, and comes back to /auth/confirm with a safe next", async () => {
    signInWithOtp.mockResolvedValue({ error: null });
    expect(await sendSignInLink("a@example.com", "/s/abc/onboarding/intake")).toBe("sent");
    expect(createClient.mock.calls[0]![2]).toMatchObject({ auth: { flowType: "implicit", persistSession: false } });
    expect(signInWithOtp).toHaveBeenCalledWith({
      email: "a@example.com",
      options: { shouldCreateUser: false, emailRedirectTo: "https://app.example.com/auth/confirm?next=%2Fs%2Fabc%2Fonboarding%2Fintake" },
    });
    // Another site is never a destination.
    await sendSignInLink("a@example.com", "https://evil.example");
    expect(signInWithOtp.mock.calls[1]![0].options.emailRedirectTo).toBe("https://app.example.com/auth/confirm?next=%2F");
  });

  it("tells apart a rate limit, a missing account and other failures", async () => {
    signInWithOtp.mockResolvedValueOnce({ error: { status: 429, message: "email rate limit exceeded" } });
    expect(await sendSignInLink("a@example.com", "/")).toBe("rate_limited");
    signInWithOtp.mockResolvedValueOnce({ error: { status: 422, message: "Signups not allowed for otp" } });
    expect(await sendSignInLink("a@example.com", "/")).toBe("no_account");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    signInWithOtp.mockResolvedValueOnce({ error: { status: 500, message: "Error sending magic link email" } });
    expect(await sendSignInLink("a@example.com", "/")).toBe("failed");
  });
});
