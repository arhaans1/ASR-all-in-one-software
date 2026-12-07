import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { countdownGif, countdownParts, countdownText, parseCountdownQuery } from "../src/email-countdown";
import { countdownEnds, countdownImageUrl, countdownLabel, emailDesignSchema, renderEmailHtml, renderEmailText, type BlockEmailDesign } from "../src/email-design";

const block = { id: "t1", type: "countdown" as const, endsAt: "2026-12-20T19:00", timeZone: "Asia/Kolkata", endedText: "Offer closed!" };

describe("email countdown timer", () => {
  const appUrl = process.env.APP_URL;
  afterEach(() => {
    process.env.APP_URL = appUrl;
  });

  it("counts down to a date and time in the block's time zone", () => {
    expect(countdownEnds(block)?.toISOString()).toBe("2026-12-20T13:30:00.000Z");
    expect(countdownEnds({ ...block, timeZone: "Europe/London" })?.toISOString()).toBe("2026-12-20T19:00:00.000Z");
    expect(countdownEnds({ ...block, timeZone: "Not/AZone" })?.toISOString()).toBe("2026-12-20T13:30:00.000Z");
    expect(countdownEnds({ ...block, endsAt: "" })).toBeNull();
    expect(countdownLabel(block)).toBe("Ends 20 Dec 2026, 7:00 pm");
  });

  it("is a block in designs: a picture from the app's address, and the end time in the plain text", () => {
    process.env.APP_URL = "https://crm.example.com/";
    const design = emailDesignSchema.parse({ brandColor: "#0F766E", blocks: [block] }) as BlockEmailDesign;
    expect(countdownImageUrl(block, "#0f766e")).toBe(`https://crm.example.com/api/email/countdown?to=${Date.UTC(2026, 11, 20, 13, 30) / 1000}&c=0f766e&x=Offer+closed%21`);
    const html = renderEmailHtml(design);
    expect(html).toContain(`src="https://crm.example.com/api/email/countdown?to=${Date.UTC(2026, 11, 20, 13, 30) / 1000}&amp;c=0F766E&amp;x=Offer+closed%21"`);
    expect(html).toContain('alt="Ends 20 Dec 2026, 7:00 pm"');
    expect(renderEmailText(design)).toBe("Ends 20 Dec 2026, 7:00 pm");
    // No date yet: nothing in the email. Bad dates and colours are refused.
    expect(renderEmailHtml({ ...design, blocks: [{ ...block, endsAt: "" }] })).not.toContain("countdown");
    expect(emailDesignSchema.safeParse({ blocks: [{ ...block, endsAt: "20/12/2026" }] }).success).toBe(false);
    expect(emailDesignSchema.safeParse({ blocks: [{ ...block, color: "red" }] }).success).toBe(false);
  });

  it("reads only safe values from the picture's link", () => {
    expect(parseCountdownQuery(new URLSearchParams("to=1800000000&c=0f766e&x=Closed <b>now</b> ₹"))).toEqual({ endsAt: 1800000000, color: "#0f766e", endedText: "CLOSED B NOW /B" });
    expect(parseCountdownQuery(new URLSearchParams("to=1800000000&c=javascript"))).toEqual({ endsAt: 1800000000, color: "#4f46e5", endedText: "THIS OFFER HAS ENDED" });
    expect(parseCountdownQuery(new URLSearchParams("to=abc"))).toBeNull();
    expect(parseCountdownQuery(new URLSearchParams("to=99999999999"))).toBeNull();
    expect(countdownText("x".repeat(60))).toHaveLength(40);
    expect(countdownParts(3 * 86400 + 5 * 3600 + 7 * 60 + 9)).toEqual({ days: 3, hours: 5, minutes: 7, seconds: 9 });
    expect(countdownParts(5000 * 86400).days).toBe(999);
    expect(countdownParts(-5)).toEqual({ days: 0, hours: 0, minutes: 0, seconds: 0 });
  });

  it("draws the next 60 seconds, played once, or the ended message", async () => {
    const now = Date.UTC(2026, 11, 1);
    const gif = await countdownGif({ endsAt: now / 1000 + 3600, color: "#4f46e5", endedText: "ENDED" }, now);
    const meta = await sharp(gif, { animated: true }).metadata();
    expect([meta.format, meta.width, meta.pageHeight, meta.pages, meta.loop]).toEqual(["gif", 480, 100, 60, 1]);
    expect(meta.delay?.every((d) => d === 1000)).toBe(true);
    // 10 seconds left: 11 frames, the last showing zero.
    expect((await sharp(await countdownGif({ endsAt: now / 1000 + 10, color: "#4f46e5", endedText: "ENDED" }, now), { animated: true }).metadata()).pages).toBe(11);
    const ended = await sharp(await countdownGif({ endsAt: now / 1000 - 1, color: "#4f46e5", endedText: "ENDED" }, now), { animated: true }).metadata();
    expect([ended.format, ended.pages ?? 1]).toEqual(["gif", 1]);
  });
});
