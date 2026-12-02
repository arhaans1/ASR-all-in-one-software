import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_EMAIL_FROM, invitationEmail, sendPlatformEmail } from "../src";

describe("platform email (Resend)", () => {
  afterEach(() => {
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
  });

  it("does nothing without an API key", async () => {
    const f = (async () => {
      throw new Error("should not be called");
    }) as unknown as typeof fetch;
    expect(await sendPlatformEmail({ to: "a@example.com", subject: "Hi", text: "Hi" }, f)).toBeNull();
  });

  it("sends from ASR Media Pro and reports Resend's errors", async () => {
    process.env.RESEND_API_KEY = "re_test_key";
    const calls: { url: string; auth: string | null; body: Record<string, unknown> }[] = [];
    const ok = (async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
      return Response.json({ id: "email_1" });
    }) as unknown as typeof fetch;
    const mail = invitationEmail({ to: "riya@example.com", link: "https://crm.asrmediapro.com/invite/tok<en>", teamName: "Smile & Co", invitedBy: "Arjun", validDays: 7 });
    expect(await sendPlatformEmail(mail, ok)).toBe("email_1");
    expect(calls[0]).toMatchObject({ url: "https://api.resend.com/emails", auth: "Bearer re_test_key", body: { from: DEFAULT_EMAIL_FROM, to: ["riya@example.com"], subject: "Arjun has invited you to Smile & Co on ASR All-in-One" } });
    expect(String(calls[0]!.body.text)).toContain("https://crm.asrmediapro.com/invite/tok<en>");
    expect(String(calls[0]!.body.html)).toContain("Smile &amp; Co");
    expect(String(calls[0]!.body.html)).toContain("tok&lt;en&gt;"); // escaped in HTML

    process.env.EMAIL_FROM = "ASR <hello@asrmediapro.com>";
    await sendPlatformEmail({ to: "x@example.com", subject: "s", text: "t" }, ok);
    expect(calls[1]!.body.from).toBe("ASR <hello@asrmediapro.com>");

    const bad = (async () => Response.json({ message: "The asrmediapro.com domain is not verified." }, { status: 403 })) as unknown as typeof fetch;
    await expect(sendPlatformEmail({ to: "x@example.com", subject: "s", text: "t" }, bad)).rejects.toThrow("not verified");
  });
});
