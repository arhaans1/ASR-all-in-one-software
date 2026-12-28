import { describe, expect, it } from "vitest";
import {
  checkLoginCode,
  cleanOtpCode,
  clientIp,
  ensureInvitedAccount,
  generateOtp,
  hashIp,
  hashOtp,
  issueLoginCode,
  inviteFromNext,
  invitePath,
  readSignupPhoneToken,
  signupPhoneToken,
  isInvitedEmail,
  issueMessage,
  loginInvitation,
  magicLinkTokenHash,
  newOtpSalt,
  NO_LOGIN_ACCOUNT,
  normalizeEmail,
  otpSecret,
  otpWhatsAppConfig,
  OTP_WHATSAPP_DEFAULTS,
  sendWhatsAppOtp,
  verifyMessage,
  WHATSAPP_SIGN_IN_OFF,
  whatsAppOtpMessage,
  whatsAppSignInEnabled,
} from "../src/login-otp";
import { invitePhone, THEIR_PHONE_REQUIRED } from "../src/invite-phone";
import { normalizePhone } from "../src/phone";

// Sign-in codes (docs/ARCHITECTURE.md "Sign-in codes"): the codes and their hashes, the inputs, the WhatsApp template
// message and the Supabase session step (fetch replaced: no real Supabase or Meta). The limits, expiry, attempts and
// single use are enforced in SQL: packages/db/test/login-otp.test.ts.
const ENV = { APP_ENCRYPTION_KEY: "k".repeat(44), NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.test/", SUPABASE_SECRET_KEY: "test-key" };

describe("codes and hashes", () => {
  it("makes 6-digit codes, keeping leading zeros, from the whole range", () => {
    expect(generateOtp(() => 42)).toBe("000042");
    expect(generateOtp(() => 999_999)).toBe("999999");
    let max = 0;
    expect(generateOtp((m) => ((max = m), 0))).toBe("000000");
    expect(max).toBe(1_000_000);
    for (let i = 0; i < 200; i++) expect(generateOtp()).toMatch(/^\d{6}$/);
    expect(new Set(Array.from({ length: 50 }, () => generateOtp())).size).toBeGreaterThan(40);
  });

  it("salts are random 16-byte hex", () => {
    const a = newOtpSalt();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(newOtpSalt()).not.toBe(a);
  });

  it("hashes with the salt and the server secret, so neither alone gives the same hash", () => {
    const secret = otpSecret(ENV);
    const h = hashOtp("123456", "aa".repeat(16), secret);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain("123456");
    expect(hashOtp("123456", "aa".repeat(16), secret)).toBe(h);
    expect(hashOtp("123457", "aa".repeat(16), secret)).not.toBe(h);
    expect(hashOtp("123456", "bb".repeat(16), secret)).not.toBe(h);
    expect(hashOtp("123456", "aa".repeat(16), otpSecret({ APP_ENCRYPTION_KEY: "other-key" }))).not.toBe(h);
  });

  it("uses OTP_HASH_SECRET when set, else a secret derived from APP_ENCRYPTION_KEY, and refuses without either", () => {
    expect(otpSecret({ OTP_HASH_SECRET: "a-long-enough-secret" }).toString()).toBe("a-long-enough-secret");
    expect(otpSecret(ENV).equals(otpSecret(ENV))).toBe(true);
    expect(otpSecret(ENV).toString("hex")).not.toContain(Buffer.from(ENV.APP_ENCRYPTION_KEY).toString("hex"));
    expect(() => otpSecret({})).toThrow(/OTP_HASH_SECRET or APP_ENCRYPTION_KEY/);
  });

  it("keeps only an HMAC of the IP, and none for an unknown one", () => {
    const secret = otpSecret(ENV);
    expect(hashIp("1.2.3.4", secret)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashIp("1.2.3.4", secret)).not.toBe(hashIp("1.2.3.5", secret));
    expect(hashIp("", secret)).toBeNull();
    expect(hashIp("unknown", secret)).toBeNull();
    expect(hashIp(null, secret)).toBeNull();
    const h = (o: Record<string, string>) => ({ get: (n: string) => o[n] ?? null });
    expect(clientIp(h({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7");
    expect(clientIp(h({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientIp(h({}))).toBeNull();
  });

  it("reads a typed code: digits only, exactly 6", () => {
    expect(cleanOtpCode(" 123 456 ")).toBe("123456");
    expect(cleanOtpCode("123-456")).toBe("123456");
    expect(cleanOtpCode("12345")).toBeNull();
    expect(cleanOtpCode("1234567")).toBeNull();
    expect(cleanOtpCode("12a456")).toBeNull();
    expect(cleanOtpCode(undefined)).toBeNull();
  });
});

describe("email addresses and WhatsApp numbers", () => {
  it("normalizes email addresses", () => {
    expect(normalizeEmail("  Asha@Example.COM ")).toBe("asha@example.com");
    expect(normalizeEmail("nope")).toBeNull();
    expect(normalizeEmail("a b@example.com")).toBeNull();
    expect(normalizeEmail(`${"a".repeat(320)}@example.com`)).toBeNull();
  });

  it("matches the ways people type an Indian number to one E.164 number", () => {
    for (const typed of ["9812345678", "98123 45678", "098123 45678", "+91 98123 45678", "+91-98123-45678", "919812345678", "0091 98123 45678", "(+91) 98123-45678", " 98123.45678 "]) {
      expect(normalizePhone(typed, "IN"), typed).toEqual({ ok: true, e164: "+919812345678", country: "IN" });
    }
  });

  it("refuses numbers that aren't Indian mobiles or aren't numbers, and keeps other countries' numbers", () => {
    expect(normalizePhone("12345", "IN").ok).toBe(false);
    expect(normalizePhone("5812345678", "IN").ok).toBe(false);
    expect(normalizePhone("", "IN").ok).toBe(false);
    expect(normalizePhone("+1 202 456 1111", "IN")).toMatchObject({ ok: true, e164: "+12024561111" });
    expect(normalizePhone("07911 123456", "GB")).toMatchObject({ ok: true, e164: "+447911123456" });
    expect(normalizePhone("050 123 4567", "AE")).toMatchObject({ ok: true, e164: "+971501234567" });
  });
});

describe("WhatsApp", () => {
  it("is off unless OTP_WHATSAPP_CHANNEL_ID is set to a channel id: there is no default channel", () => {
    for (const env of [{}, { OTP_WHATSAPP_CHANNEL_ID: "" }, { OTP_WHATSAPP_CHANNEL_ID: "   " }, { OTP_WHATSAPP_CHANNEL_ID: "not-an-id" }, { OTP_WHATSAPP_CHANNEL_ID: "11111111-2222-3333-4444-55555555555" }]) {
      expect(otpWhatsAppConfig(env)).toBeNull();
      expect(whatsAppSignInEnabled(env)).toBe(false);
    }
    // Only the templates have defaults.
    expect(OTP_WHATSAPP_DEFAULTS).toEqual({ templateName: "asr_login_otp", templateLang: "en" });
  });

  it("uses the channel from env, with the template defaults, and every template part can be swapped by env", () => {
    const id = "e2d41e89-a355-4d9e-9a84-6966d4b0d08a";
    expect(otpWhatsAppConfig({ OTP_WHATSAPP_CHANNEL_ID: id })).toEqual({ channelId: id, templateName: "asr_login_otp", templateLang: "en", copyButton: true });
    expect(whatsAppSignInEnabled({ OTP_WHATSAPP_CHANNEL_ID: id.toUpperCase() })).toBe(true);
    expect(
      otpWhatsAppConfig({
        OTP_WHATSAPP_CHANNEL_ID: " 11111111-2222-3333-4444-555555555555 ",
        OTP_WHATSAPP_TEMPLATE_NAME: "login_code_in",
        OTP_WHATSAPP_TEMPLATE_LANG: "en_US",
        OTP_WHATSAPP_COPY_BUTTON: "false",
      }),
    ).toEqual({ channelId: "11111111-2222-3333-4444-555555555555", templateName: "login_code_in", templateLang: "en_US", copyButton: false });
    // Malformed template values fall back to the defaults rather than breaking sends.
    expect(otpWhatsAppConfig({ OTP_WHATSAPP_CHANNEL_ID: id, OTP_WHATSAPP_TEMPLATE_NAME: "Bad Name!", OTP_WHATSAPP_TEMPLATE_LANG: "english" })).toEqual({
      channelId: id,
      ...OTP_WHATSAPP_DEFAULTS,
      copyButton: true,
    });
  });

  it("refuses WhatsApp codes on the server while it's off, before touching the database or Meta", async () => {
    const tx = { execute: async () => { throw new Error("no database call expected"); } } as never;
    const noFetch = (async () => { throw new Error("no fetch expected"); }) as unknown as typeof fetch;
    await expect(issueLoginCode(tx, { channel: "whatsapp", purpose: "login", identifier: "+919812345678" }, { env: ENV })).rejects.toThrow(WHATSAPP_SIGN_IN_OFF);
    await expect(issueLoginCode(tx, { channel: "whatsapp", purpose: "verify_phone", identifier: "+919812345678", userId: "u1" }, { env: ENV })).rejects.toThrow(WHATSAPP_SIGN_IN_OFF);
    await expect(checkLoginCode(tx, { channel: "whatsapp", purpose: "login", identifier: "+919812345678", code: "123456" }, { env: ENV })).rejects.toThrow(WHATSAPP_SIGN_IN_OFF);
    await expect(sendWhatsAppOtp(tx, "+919812345678", "123456", { env: ENV, fetch: noFetch })).rejects.toThrow(/OTP_WHATSAPP_CHANNEL_ID/);
  });

  it("builds the Authentication template message: the code in the body and on the Copy code button", () => {
    expect(whatsAppOtpMessage("+919812345678", "042424", { templateName: "asr_login_otp", templateLang: "en", copyButton: true })).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "919812345678",
      type: "template",
      template: {
        name: "asr_login_otp",
        language: { code: "en" },
        components: [
          { type: "body", parameters: [{ type: "text", text: "042424" }] },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "042424" }] },
        ],
      },
    });
    const plain = whatsAppOtpMessage("+15558445681", "111222", { templateName: "otp", templateLang: "en_US", copyButton: false });
    expect(plain.template.components).toEqual([{ type: "body", parameters: [{ type: "text", text: "111222" }] }]);
    expect(plain.to).toBe("15558445681");
  });
});

describe("issuing and checking (database calls recorded)", () => {
  /** A stand-in transaction: records the SQL text and parameters, answers with `rows`. */
  const fakeTx = (answers: Record<string, unknown>[][]) => {
    const calls: { text: string; params: unknown[] }[] = [];
    const tx = {
      execute: async (q: { queryChunks: unknown[] }) => {
        const text: string[] = [];
        const params: unknown[] = [];
        for (const c of q.queryChunks) {
          if (c && typeof c === "object" && "value" in (c as object) && Array.isArray((c as { value: unknown }).value)) text.push(((c as { value: string[] }).value).join(""));
          else params.push(c);
        }
        calls.push({ text: text.join("?"), params });
        return answers.shift() ?? [];
      },
    };
    return { tx: tx as never, calls };
  };

  it("stores the code's hash and salt (never the code) and returns the code only when an account matched", async () => {
    const { tx, calls } = fakeTx([[{ status: "sent", otp_id: "o1", user_id: "u1", wait_seconds: 0 }]]);
    const r = await issueLoginCode(tx, { channel: "email", purpose: "login", identifier: "asha@example.com", ip: "1.2.3.4" }, { env: ENV, generate: () => "314159" });
    expect(r).toEqual({ status: "sent", waitSeconds: 0, matched: true, deliver: { userId: "u1", to: "asha@example.com", code: "314159" } });
    const [channel, purpose, identifier, ipHash, codeHash, salt, user] = calls[0]!.params;
    expect([channel, purpose, identifier, user]).toEqual(["email", "login", "asha@example.com", null]);
    expect(calls[0]!.text).toContain("app.login_otp_issue");
    expect(ipHash).toBe(hashIp("1.2.3.4", otpSecret(ENV)));
    expect(codeHash).toBe(hashOtp("314159", String(salt), otpSecret(ENV)));
    expect(JSON.stringify(calls)).not.toContain("314159");

    const none = fakeTx([[{ status: "sent", otp_id: "o2", user_id: null, wait_seconds: 0 }]]);
    expect(await issueLoginCode(none.tx, { channel: "email", purpose: "login", identifier: "nobody@example.com" }, { env: ENV })).toEqual({ status: "sent", waitSeconds: 0, matched: false, deliver: null });
    const wait = fakeTx([[{ status: "cooldown", otp_id: null, user_id: null, wait_seconds: 42 }]]);
    expect(await issueLoginCode(wait.tx, { channel: "whatsapp", purpose: "login", identifier: "+919812345678" }, { env: { ...ENV, OTP_WHATSAPP_CHANNEL_ID: "11111111-2222-3333-4444-555555555555" } })).toEqual({ status: "cooldown", waitSeconds: 42, matched: false, deliver: null });
  });

  it("hashes the typed code with the pending code's salt and passes the result to the check", async () => {
    const salt = "cd".repeat(16);
    const { tx, calls } = fakeTx([[{ otp_id: "o1", salt }], [{ status: "ok", user_id: "u1", email: "asha@example.com", attempts_left: 0 }]]);
    expect(await checkLoginCode(tx, { channel: "email", purpose: "login", identifier: "asha@example.com", code: "314159" }, { env: ENV })).toEqual({
      status: "ok",
      userId: "u1",
      email: "asha@example.com",
      attemptsLeft: 0,
    });
    expect(calls[1]!.text).toContain("app.login_otp_verify");
    expect(calls[1]!.params).toEqual(["o1", hashOtp("314159", salt, otpSecret(ENV)), null, null, null]);

    const nothing = fakeTx([[]]);
    expect(await checkLoginCode(nothing.tx, { channel: "email", purpose: "login", identifier: "x@example.com", code: "000000" }, { env: ENV })).toMatchObject({ status: "invalid" });
  });

  it("sends an invitation's code to its email even with no account yet, and passes the invitation link to the check", async () => {
    const token = "t".repeat(32);
    const invite = { kind: "team" as const, token };
    const { tx, calls } = fakeTx([[{ status: "sent", otp_id: "o3", user_id: null, wait_seconds: 0 }]]);
    expect(await issueLoginCode(tx, { channel: "email", purpose: "invite", identifier: "new@example.com", invite }, { env: ENV, generate: () => "271828" })).toEqual({
      status: "sent",
      waitSeconds: 0,
      matched: false,
      deliver: { userId: null, to: "new@example.com", code: "271828" },
    });
    expect(calls[0]!.params.slice(0, 3)).toEqual(["email", "invite", "new@example.com"]);
    expect(calls[0]!.params.slice(-2)).toEqual(["team", token]);

    const salt = "ef".repeat(16);
    const check = fakeTx([[{ otp_id: "o3", salt }], [{ status: "ok", user_id: null, email: "new@example.com", attempts_left: 0 }]]);
    expect(await checkLoginCode(check.tx, { channel: "email", purpose: "invite", identifier: "new@example.com", code: "271828", invite }, { env: ENV })).toEqual({
      status: "ok",
      userId: null,
      email: "new@example.com",
      attemptsLeft: 0,
    });
    expect(check.calls[1]!.params).toEqual(["o3", hashOtp("271828", salt, otpSecret(ENV)), null, "team", token]);
  });

  it("doesn't say whether an account exists when the limits refused, and has a clear answer for one that doesn't", () => {
    expect(NO_LOGIN_ACCOUNT.email).toBe("No account found for that email. Double-check for typos or ask your admin for an invite.");
    expect(NO_LOGIN_ACCOUNT.whatsapp).toBe("No account is linked to this WhatsApp number. Sign in with your email first, then add your number in My profile → Sign-in & security.");
    expect(issueMessage({ status: "sent", waitSeconds: 0 })).toBeNull();
    expect(issueMessage({ status: "cooldown", waitSeconds: 42 })).toBe("Please wait 42 seconds before asking for another code.");
    expect(issueMessage({ status: "cooldown", waitSeconds: 1 })).toBe("Please wait 1 second before asking for another code.");
    expect(issueMessage({ status: "rate_limited", waitSeconds: 610 })).toBe("Too many codes asked for. Try again in 11 minutes, or sign in another way.");
    expect(verifyMessage({ status: "wrong", attemptsLeft: 3 })).toBe("That code isn't right. 3 tries left.");
    expect(verifyMessage({ status: "wrong", attemptsLeft: 1 })).toBe("That code isn't right. 1 try left.");
    expect(verifyMessage({ status: "locked", attemptsLeft: 0 })).toMatch(/Too many wrong tries/);
    expect(verifyMessage({ status: "expired", attemptsLeft: 0 })).toMatch(/expired/);
    expect(verifyMessage({ status: "invalid", attemptsLeft: 0 })).toMatch(/isn't valid/);
  });
});

describe("phone numbers from signups and invitations", () => {
  it("reads the number as India's unless it has another country's code, and says what's missing", () => {
    const phone = invitePhone();
    expect(phone.parse(" 098765 43210 ")).toBe("+919876543210");
    expect(phone.parse("+971 50 123 4567")).toBe("+971501234567");
    for (const bad of ["", "   "]) expect(phone.safeParse(bad).error?.issues[0]?.message).toBe(THEIR_PHONE_REQUIRED);
    expect(phone.safeParse(undefined).error?.issues[0]?.message).toBe(THEIR_PHONE_REQUIRED);
    expect(phone.safeParse("12345").error?.issues[0]?.message).toMatch(/10-digit/);
    expect(invitePhone("Enter your phone number.").safeParse("").error?.issues[0]?.message).toBe("Enter your phone number.");
  });

  it("a signup's phone travels signed in its confirmation link: changed, foreign or old links give nothing", () => {
    const p = { email: "new@example.com", phone: "+919876543210" };
    const now = Date.now();
    const token = signupPhoneToken(p, ENV, now);
    expect(readSignupPhoneToken(token, ENV, now)).toEqual(p);
    expect(readSignupPhoneToken(token, ENV, now + 3 * 86_400_000)).toBeNull();
    expect(readSignupPhoneToken(token, { APP_ENCRYPTION_KEY: "x".repeat(44) }, now)).toBeNull();
    const forged = Buffer.from(JSON.stringify(["victim@example.com", p.phone, now + 1000])).toString("base64url");
    expect(readSignupPhoneToken(`${forged}.${token.split(".")[1]}`, ENV, now)).toBeNull();
    for (const bad of [null, "", "x", "a.b", `${token}.c`]) expect(readSignupPhoneToken(bad, ENV, now)).toBeNull();
  });
});

describe("the Supabase session", () => {
  it("asks Supabase for a magic-link token for the account with the server key, sending nothing", async () => {
    const seen: { url: string; body: unknown; auth: string | null }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get("authorization") });
      return new Response(JSON.stringify({ properties: { hashed_token: "hash-1" } }), { status: 200 });
    }) as typeof fetch;
    expect(await magicLinkTokenHash("asha@example.com", ENV, f)).toBe("hash-1");
    expect(seen).toEqual([{ url: "https://proj.supabase.test/auth/v1/admin/generate_link", body: { type: "magiclink", email: "asha@example.com" }, auth: "Bearer test-key" }]);
  });

  it("refuses without the server key, and says so plainly when Supabase refuses", async () => {
    const reply = (status: number, body: object) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    await expect(magicLinkTokenHash("a@x.test", {}, reply(200, {}))).rejects.toThrow(/isn't set up/);
    await expect(magicLinkTokenHash("a@x.test", ENV, reply(422, { msg: "User is banned" }))).rejects.toThrow(/Couldn't sign you in/);
  });
});

describe("invitations on /login", () => {
  const token = "AbC_12-xyz".repeat(3);

  it("reads only an invitation link's path from next", () => {
    expect(inviteFromNext(`/invite/${token}`)).toEqual({ kind: "team", token });
    expect(inviteFromNext(`/admin/join/${token}`)).toEqual({ kind: "super_admin", token });
    expect(inviteFromNext(`/invite/${token}/`)).toEqual({ kind: "team", token });
    expect(inviteFromNext(`/invite/${token}?x=1`)).toEqual({ kind: "team", token });
    for (const bad of [null, undefined, "", "/", "/invite/", "/invite/short", `/invite/${token}/more`, `https://evil.test/invite/${token}`, `//invite/${token}`, `/x/invite/${token}`, `/invite/${token}!`]) {
      expect(inviteFromNext(bad)).toBeNull();
    }
    expect(invitePath({ kind: "team", token })).toBe(`/invite/${token}`);
    expect(invitePath({ kind: "super_admin", token })).toBe(`/admin/join/${token}`);
  });

  it("looks the invitation up by its link and takes only its own email", async () => {
    const seen: unknown[][] = [];
    const tx = (rows: Record<string, unknown>[]) =>
      ({
        execute: async (q: { queryChunks: unknown[] }) => {
          seen.push(q.queryChunks.filter((c) => typeof c === "string"));
          return rows;
        },
      }) as never;
    const found = await loginInvitation(tx([{ kind: "team", email: "new@example.com", place: "Acme" }]), `/invite/${token}`);
    expect(found).toEqual({ kind: "team", token, email: "new@example.com", place: "Acme", next: `/invite/${token}` });
    expect(seen[0]).toEqual(["team", token]);
    expect(await loginInvitation(tx([]), `/invite/${token}`)).toBeNull();
    const before = seen.length;
    expect(await loginInvitation(tx([{ email: "x@example.com" }]), "/dashboard")).toBeNull();
    expect(seen.length).toBe(before);

    expect(isInvitedEmail(found!, " New@Example.com ")).toBe(true);
    expect(isInvitedEmail(found!, "other@example.com")).toBe(false);
    expect(isInvitedEmail(found!, "")).toBe(false);
  });

  it("makes the invited account confirmed with the server key, and is fine when it already exists", async () => {
    const seen: { url: string; body: unknown }[] = [];
    const reply = (status: number, body: object) =>
      (async (url: string, init: RequestInit) => {
        seen.push({ url, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify(body), { status });
      }) as typeof fetch;
    await ensureInvitedAccount("new@example.com", ENV, reply(200, { id: "u1" }));
    expect(seen).toEqual([{ url: "https://proj.supabase.test/auth/v1/admin/users", body: { email: "new@example.com", email_confirm: true } }]);
    await ensureInvitedAccount("new@example.com", ENV, reply(422, { error_code: "email_exists", msg: "A user with this email address has already been registered" }));
    await expect(ensureInvitedAccount("new@example.com", ENV, reply(500, { msg: "boom" }))).rejects.toThrow(/Couldn't sign you in/);
    await expect(ensureInvitedAccount("new@example.com", {}, reply(200, {}))).rejects.toThrow(/isn't set up/);
  });
});
