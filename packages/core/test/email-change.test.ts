import { describe, expect, it } from "vitest";
import { cleanNewEmail, emailChangeErrorMessage, emailChangeLinks, emailChangeWait, EMAIL_TAKEN_MESSAGE, isSessionEnded, SESSION_ENDED_MESSAGE } from "../src/email-change";

// Changing your own sign-in email (docs/ARCHITECTURE.md "Changing your sign-in email"): the address check, the resend
// wait, Supabase's errors as plain messages, and the connector's admin generate_link calls (fetch replaced: no real
// Supabase project or key).
const ENV = { NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.test/", SUPABASE_SECRET_KEY: "test-key" };

describe("email change", () => {
  it("cleans the new address and refuses an invalid one or the current one", () => {
    expect(cleanNewEmail("  New.Person@Example.COM ", "old@example.com")).toBe("new.person@example.com");
    expect(() => cleanNewEmail("nope", "old@example.com")).toThrow(/valid email/);
    expect(() => cleanNewEmail("OLD@example.com", "old@example.com")).toThrow(/already your sign-in email/);
    expect(() => cleanNewEmail(`${"a".repeat(320)}@example.com`, "old@example.com")).toThrow(/too long/);
  });

  it("waits up to a minute between confirmation emails", () => {
    const now = Date.parse("2026-12-16T10:00:00Z");
    expect(emailChangeWait(null, now)).toBe(0);
    expect(emailChangeWait("2026-12-16T09:59:40Z", now)).toBe(40);
    expect(emailChangeWait("2026-12-16T09:58:00Z", now)).toBe(0);
  });

  it("turns Supabase's errors into plain messages", () => {
    expect(emailChangeErrorMessage({ code: "email_exists" })).toBe(EMAIL_TAKEN_MESSAGE);
    expect(emailChangeErrorMessage({ message: "A user with this email address has already been registered" })).toBe(EMAIL_TAKEN_MESSAGE);
    expect(emailChangeErrorMessage({ status: 429 })).toBe("Too many emails just now. Try again in a minute.");
    expect(emailChangeErrorMessage({ code: "over_email_send_rate_limit", message: "For security purposes, you can only request this after 42 seconds." })).toBe("Too many emails just now. Try again in 42 seconds.");
    expect(emailChangeErrorMessage({ status: 429, message: "For security purposes, you can only request this after 1 seconds." })).toBe("Too many emails just now. Try again in 1 second.");
    expect(emailChangeErrorMessage({ code: "unexpected_failure" })).toBe("Couldn't start the email change (unexpected_failure). Try again in a minute.");
    // Anything unknown says what Supabase said, so the cause can be seen.
    expect(emailChangeErrorMessage({ status: 500, code: "unexpected_failure", message: "Error sending email change email" })).toBe(
      "Couldn't start the email change (Error sending email change email, unexpected_failure). Try again in a minute.",
    );
    expect(emailChangeErrorMessage({})).toBe("Couldn't start the email change. Try again in a minute.");
  });

  it("asks Supabase for both confirmation tokens with the server key, current address first", async () => {
    const seen: { url: string; body: unknown; auth: string | null }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { type: string };
      seen.push({ url, body, auth: new Headers(init.headers).get("authorization") });
      return new Response(JSON.stringify({ properties: { hashed_token: `${body.type}-hash` } }), { status: 200 });
    }) as typeof fetch;
    const out = await emailChangeLinks({ currentEmail: "old@example.com", newEmail: "new@example.com" }, ENV, f);
    expect(out).toEqual({ currentTokenHash: "email_change_current-hash", newTokenHash: "email_change_new-hash" });
    expect(seen).toEqual([
      { url: "https://proj.supabase.test/auth/v1/admin/generate_link", body: { type: "email_change_current", email: "old@example.com", new_email: "new@example.com" }, auth: "Bearer test-key" },
      { url: "https://proj.supabase.test/auth/v1/admin/generate_link", body: { type: "email_change_new", email: "old@example.com", new_email: "new@example.com" }, auth: "Bearer test-key" },
    ]);
  });

  it("refuses without secure email change, a taken address, or no server key", async () => {
    const reply = (status: number, body: object) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    await expect(emailChangeLinks({ currentEmail: "a@x.test", newEmail: "b@x.test" }, ENV, reply(400, { msg: "Enable secure email change to generate link for current email" }))).rejects.toThrow(/Change your sign-in email in the app/);
    await expect(emailChangeLinks({ currentEmail: "a@x.test", newEmail: "b@x.test" }, ENV, reply(422, { error_code: "email_exists", msg: "A user with this email address has already been registered" }))).rejects.toThrow(EMAIL_TAKEN_MESSAGE);
    await expect(emailChangeLinks({ currentEmail: "a@x.test", newEmail: "b@x.test" }, {}, reply(200, {}))).rejects.toThrow(/isn't set up/);
  });

  it("knows a session that was signed out elsewhere (the prod failure: 403 session_not_found)", () => {
    expect(isSessionEnded({ status: 403, code: "session_not_found", message: "Session not found" })).toBe(true);
    expect(isSessionEnded({ message: "Auth session missing!" })).toBe(true);
    expect(isSessionEnded({ code: "refresh_token_not_found" })).toBe(true);
    expect(isSessionEnded({ status: 429, code: "over_email_send_rate_limit" })).toBe(false);
    expect(isSessionEnded(null)).toBe(false);
    expect(emailChangeErrorMessage({ status: 403, code: "session_not_found", message: "Session not found" })).toBe(SESSION_ENDED_MESSAGE);
  });
});
