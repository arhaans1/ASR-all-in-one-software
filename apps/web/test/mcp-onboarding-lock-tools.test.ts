import { beforeEach, describe, expect, it, vi } from "vitest";

// Onboarding lock through the connector (docs/ONBOARDING-REVAMP.md "Onboarding lock"), with the core functions
// replaced: the account is checked first, the database decides who may change it, and the state comes back.
vi.mock("server-only", () => ({}));
const SUB = "55555555-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
let lock: "open" | "locked" = "open";
const AGENCY = "66666666-2222-4333-8444-555555555555";
let video: string | null = null;
let poster: string | null = null;
let alertEmails: string[] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getOnboardingLock: async (_tx: unknown, sub: string) => (sub === SUB ? { lock, completedAt: null, lockable: true } : null),
    setOnboardingLock: async (_tx: unknown, sub: string, to: "open" | "locked") => (calls.push(["set", sub, to]), void (lock = to)),
    getAgencyAccess: async (_tx: unknown, _u: string, agency: string) => (agency === AGENCY ? { agency: { id: AGENCY } } : null),
    getAgencyOnboardingVideo: async () => ({ started: true, url: video, posterUrl: poster }),
    // The real address check, then the stored value.
    attachIntakeQuestionFile: async (_tx: unknown, scope: { subAccountId: string }, input: { fileId: string; section: string; field: string }) => {
      calls.push(["attach", scope.subAccountId, input.fileId, input.section, input.field]);
      if (input.field !== "f_brand_guide") throw new real.UserFacingError("That question doesn't take files.");
      return { file: { id: input.fileId, section: input.section, field: input.field, name: "Guide.pdf", url: null, mime: "application/pdf", sizeBytes: 1, createdAt: "" }, ticked: ["fill_worksheet"], completion: 100 };
    },
    getAgencyAlertEmails: async () => ({ emails: alertEmails, supportEmail: null }),
    // The real cleaning, then the stored value.
    setAgencyAlertEmails: async (_tx: unknown, agency: string, list: string[]) => ((alertEmails = real.cleanAlertEmails(list)), calls.push(["alerts", agency]), alertEmails),
    completeOnboarding: async (_tx: unknown, sub: string) => (calls.push(["complete", sub]), { complete: true, unlocked: false }),
    setAgencyOnboardingVideo: async (_tx: unknown, agency: string, url: string | null, posterUrl?: string | null) => {
      calls.push(["video", agency, url]);
      video = real.onboardingVideoUrl.parse(url ?? "");
      if (posterUrl !== undefined) poster = real.onboardingVideoPosterUrl.parse(posterUrl ?? "");
      return video;
    },
  };
});

const { onboardingLockTools } = await import("../src/lib/mcp/tools-onboarding-lock");

function setup(account: (sub?: string) => Promise<unknown> = async (sub) => ({ scope: { subAccountId: sub ?? SUB }, level: "admin", modules: ["onboarding"], features: [] })) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: "u", origin: "https://crm.example.test", as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}), account };
  onboardingLockTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

beforeEach(() => {
  calls.length = 0;
  lock = "open";
  video = null;
  poster = null;
});

describe("MCP onboarding lock", () => {
  it("reads the setting", async () => {
    expect(await setup()("get_onboarding_lock")({ sub_account_id: SUB })).toEqual({
      lock: "open",
      lockable: true,
      lockedForClient: false,
      onboardingCompletedAt: null,
      url: `https://crm.example.test/s/${SUB}/dashboard/onboarding`,
    });
  });

  it("locks and unlocks, in the account the person can open", async () => {
    expect(await setup()("set_onboarding_lock")({ sub_account_id: SUB, lock: "locked" })).toMatchObject({ lock: "locked", lockedForClient: true });
    expect(await setup()("set_onboarding_lock")({ sub_account_id: SUB, lock: "open" })).toMatchObject({ lock: "open", lockedForClient: false });
    expect(calls).toEqual([["set", SUB, "locked"], ["set", SUB, "open"]]);
    const refused = setup(async () => {
      throw new Error("You don't have access to that client account.");
    });
    await expect(refused("set_onboarding_lock")({ sub_account_id: SUB, lock: "locked" })).rejects.toThrow(/don't have access/);
    expect(calls).toHaveLength(2);
  });

  it("sets, reads and clears the agency's onboarding video", async () => {
    const t = setup();
    expect(await t("get_onboarding_video")({ agency_id: AGENCY })).toEqual({ clientDeliverySetUp: true, videoUrl: null, posterUrl: null, posterShown: false, settingsUrl: `https://crm.example.test/agency/${AGENCY}/client-delivery` });
    expect(await t("set_onboarding_video")({ agency_id: AGENCY, video_url: "https://youtu.be/abcdefgh" })).toMatchObject({ videoUrl: "https://youtu.be/abcdefgh" });
    await expect(t("set_onboarding_video")({ agency_id: AGENCY, video_url: "https://example.com/page" })).rejects.toThrow(/isn't a video we can play/);
    expect(await t("set_onboarding_video")({ agency_id: AGENCY, video_url: null })).toMatchObject({ videoUrl: null });
    await expect(t("set_onboarding_video")({ agency_id: SUB, video_url: null })).rejects.toThrow(/aren't in that agency/);
    expect(calls.filter((c) => c[0] === "video")).toHaveLength(3);
    // A poster for a video file; leaving it out keeps it, null removes it.
    expect(await t("set_onboarding_video")({ agency_id: AGENCY, video_url: "https://files.example.com/a/welcome.mp4", poster_url: "https://files.example.com/a/poster.jpg" })).toMatchObject({ posterUrl: "https://files.example.com/a/poster.jpg", posterShown: true });
    expect(await t("set_onboarding_video")({ agency_id: AGENCY, video_url: "https://youtu.be/abcdefgh" })).toMatchObject({ posterUrl: "https://files.example.com/a/poster.jpg", posterShown: false });
    await expect(t("set_onboarding_video")({ agency_id: AGENCY, video_url: "https://youtu.be/abcdefgh", poster_url: "http://x.com/a.jpg" })).rejects.toThrow(/starts with https/);
    expect(await t("set_onboarding_video")({ agency_id: AGENCY, video_url: "https://youtu.be/abcdefgh", poster_url: null })).toMatchObject({ posterUrl: null });
  });

  it("puts a Library file on an onboarding form's file question", async () => {
    const FILE = "77777777-2222-4333-8444-555555555555";
    expect(await setup()("attach_onboarding_file")({ sub_account_id: SUB, file_id: FILE, section_key: "sec_brand", question_key: "f_brand_guide" })).toEqual({
      file: { id: FILE, section_key: "sec_brand", question_key: "f_brand_guide", name: "Guide.pdf", mime: "application/pdf" },
      completion: 100,
      stepsTicked: ["fill_worksheet"],
      url: `https://crm.example.test/s/${SUB}/dashboard/onboarding`,
    });
    expect(calls).toEqual([["attach", SUB, FILE, "sec_brand", "f_brand_guide"], ["complete", SUB]]);
    await expect(setup()("attach_onboarding_file")({ sub_account_id: SUB, file_id: FILE, section_key: "sec_brand", question_key: "f_other" })).rejects.toThrow("That question doesn't take files.");
  });

  it("reads and changes the agency's alert emails", async () => {
    calls.length = 0;
    const t = setup();
    expect(await t("get_agency_alert_emails")({ agency_id: AGENCY })).toEqual({
      emails: [],
      alwaysSentTo: "the agency owners' sign-in emails",
      max: 10,
      settingsUrl: `https://crm.example.test/agency/${AGENCY}/settings#alert-emails`,
    });
    expect((await t("set_agency_alert_emails")({ agency_id: AGENCY, emails: ["Ops@A.example", "lead@a.example"] })).emails).toEqual(["ops@a.example", "lead@a.example"]);
    expect((await t("set_agency_alert_emails")({ agency_id: AGENCY, add: ["new@a.example"], remove: ["LEAD@a.example"] })).emails).toEqual(["ops@a.example", "new@a.example"]);
    await expect(t("set_agency_alert_emails")({ agency_id: AGENCY, add: ["nope"] })).rejects.toThrow(/isn't a valid email/);
    await expect(t("set_agency_alert_emails")({ agency_id: AGENCY })).rejects.toThrow(/Pass emails, add or remove/);
    await expect(t("get_agency_alert_emails")({ agency_id: "77777777-2222-4333-8444-555555555555" })).rejects.toThrow(/aren't in that agency/);
    expect(calls.filter((c) => c[0] === "alerts")).toHaveLength(2);
  });
});
