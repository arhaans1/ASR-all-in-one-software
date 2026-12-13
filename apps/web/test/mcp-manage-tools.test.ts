import { beforeEach, describe, expect, it, vi } from "vitest";

// Moving appointments (and the calendar sync after a status change), editing and deleting deals, pending team
// invitations and removing people, and webinars, with the core functions replaced: what each tool passes on and refuses.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const APPT = "22222222-2222-4333-8444-555555555555";
const DEAL = "33333333-2222-4333-8444-555555555555";
const INV = "44444444-2222-4333-8444-555555555555";
const WEB = "55555555-2222-4333-8444-555555555555";
const calls: { name: string; args: unknown[] }[] = [];
const rec =
  (name: string, out?: unknown) =>
  async (...args: unknown[]) => {
    calls.push({ name, args });
    return typeof out === "function" ? (out as (...a: unknown[]) => unknown)(...args) : out;
  };
let syncFails = false;
let moved = true;
const webinar = {
  id: WEB,
  title: "Masterclass",
  description: null,
  kind: "evergreen",
  status: "draft",
  videoUrl: "https://youtu.be/x",
  joinUrl: null,
  durationMinutes: 60,
  timezone: "Asia/Kolkata",
  startsAt: null,
  dailyTimes: ["11:00", "19:00"],
  schedule: { weekdays: [1] },
  room: { chat: true },
  interactions: [],
  offer: { label: "Buy", url: "https://pay.example.test", atMinute: 40 },
  replayHours: 24,
  tags: ["webinar"],
  pitchAtSeconds: null,
};
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    setAppointmentStatus: rec("setAppointmentStatus", (_tx: unknown, _s: string, id: string) => id === APPT),
    appointmentStatus: rec("appointmentStatus", (_tx: unknown, _s: string, id: string) => (id === APPT ? "booked" : null)),
    deleteAppointment: rec("deleteAppointment", true),
    rescheduleAppointment: rec("rescheduleAppointment", () => ({ moved })),
    reassignAppointment: rec("reassignAppointment", () => ({ changed: moved, meetingUrl: "https://zoom.us/j/1" })),
    appointmentMeetingUrl: rec("appointmentMeetingUrl", () => "https://zoom.us/j/2"),
    pushAppointment: async (...args: unknown[]) => {
      calls.push({ name: "pushAppointment", args });
      if (syncFails) throw new Error("google down");
      return (args[3] as { removing?: boolean } | undefined)?.removing ? "removed" : "moved";
    },
    moveOpportunity: rec("moveOpportunity"),
    setOpportunityStatus: rec("setOpportunityStatus"),
    getOpportunity: rec("getOpportunity", (_tx: unknown, _s: string, id: string) =>
      id === DEAL ? { id: DEAL, title: "Website", value: "5000.00", contactId: "c1", status: "open", lostReason: null, pipelineId: "p1", stageId: "s1" } : null,
    ),
    updateOpportunity: rec("updateOpportunity"),
    deleteOpportunity: rec("deleteOpportunity"),
    listPendingInvitations: rec("listPendingInvitations", () => [{ id: INV, email: "new@example.test", createdAt: new Date(0), expiresAt: new Date(1), expired: false }]),
    invitationForResend: rec("invitationForResend", () => ({ email: "new@example.test", agency: { id: "a", name: "Agency", branding: {} }, teamName: "Client" })),
    renewInvitation: rec("renewInvitation", () => "tok123"),
    revokeInvitation: rec("revokeInvitation"),
    removeSubAccountMember: rec("removeSubAccountMember"),
    sendPlatformEmail: rec("sendPlatformEmail", () => true),
    getWebinar: rec("getWebinar", (_tx: unknown, _s: string, id: string) => (id === WEB ? webinar : null)),
    createWebinar: rec("createWebinar", () => WEB),
    updateWebinar: rec("updateWebinar"),
    deleteWebinar: rec("deleteWebinar"),
  };
});

const { engageTools } = await import("../src/lib/mcp/tools-engage");
const { crmTools } = await import("../src/lib/mcp/tools-crm");
const { moreTools } = await import("../src/lib/mcp/tools-more");

function setup(level = "admin") {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({ service: true }),
    account: async () => ({
      level,
      modules: ["calendars", "opportunities", "webinars"],
      agency: { name: "Agency", branding: {} },
      subAccount: { name: "Client" },
      scope: { agencyId: "a", subAccountId: SUB, userId: "u" },
    }),
  };
  engageTools(tool, ctx as never);
  crmTools(tool, ctx as never);
  moreTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  syncFails = false;
  moved = true;
});

describe("MCP appointments", () => {
  it("moves a booking and the connected calendar event", async () => {
    const out = await setup()("reschedule_appointment")({ appointment_id: APPT, starts_at: "2026-12-10T15:30:00+05:30" });
    expect(out).toEqual({ moved: true, calendar_sync: "moved" });
    const [, scope, id, at] = called("rescheduleAppointment")[0]!.args as [unknown, { userId: string }, string, Date];
    expect(scope.userId).toBe("u");
    expect(id).toBe(APPT);
    expect(at.toISOString()).toBe("2026-12-10T10:00:00.000Z");
    expect(called("pushAppointment")[0]!.args.slice(1)).toEqual([APPT, fetch, { moved: true }]);
  });

  it("skips the sync when nothing moved and never fails on a sync error", async () => {
    moved = false;
    expect(await setup()("reschedule_appointment")({ appointment_id: APPT, starts_at: "2026-12-10T15:30:00+05:30" })).toEqual({ moved: false, calendar_sync: "unchanged" });
    expect(called("pushAppointment")).toHaveLength(0);
    syncFails = true;
    expect(await setup()("set_appointment_status")({ appointment_id: APPT, status: "cancelled" })).toEqual({ ok: true, calendar_sync: "failed" });
    expect(called("setAppointmentStatus")).toHaveLength(1);
  });

  it("changes who a round robin booking is with and moves its event", async () => {
    const HOST = "66666666-2222-4333-8444-555555555555";
    const out = await setup()("change_appointment_host")({ appointment_id: APPT, host_user_id: HOST });
    expect(out).toEqual({ changed: true, calendar_sync: "moved", link_changed: true, meeting_url: "https://zoom.us/j/2" });
    expect(called("reassignAppointment")[0]!.args.slice(1)).toEqual([{ subAccountId: SUB, userId: "u" }, APPT, HOST]);
    expect(called("pushAppointment")[0]!.args).toEqual([{ service: true }, APPT, fetch, { rehost: true }]);
    // Same person: nothing to sync.
    calls.length = 0;
    moved = false;
    expect(await setup()("change_appointment_host")({ appointment_id: APPT, host_user_id: HOST })).toEqual({ changed: false, calendar_sync: "unchanged", link_changed: false });
    expect(called("pushAppointment")).toHaveLength(0);
  });

  it("refuses a status change for an appointment it can't find", async () => {
    await expect(setup()("set_appointment_status")({ appointment_id: DEAL, status: "cancelled" })).rejects.toThrow(/No appointment with that id/);
    expect(called("pushAppointment")).toHaveLength(0);
  });

  it("deletes an appointment after taking its calendar event away", async () => {
    expect(await setup()("delete_appointment")({ appointment_id: APPT })).toEqual({ deleted: true, calendar_sync: "removed" });
    expect(calls.map((c) => c.name)).toEqual(["appointmentStatus", "pushAppointment", "deleteAppointment"]);
    expect(called("pushAppointment")[0]!.args).toEqual([{ service: true }, APPT, fetch, { removing: true }]);
    expect(called("deleteAppointment")[0]!.args.slice(1)).toEqual([SUB, APPT]);
    // One it can't see: nothing is removed anywhere.
    calls.length = 0;
    await expect(setup()("delete_appointment")({ appointment_id: DEAL })).rejects.toThrow(/No appointment with that id/);
    expect(calls.map((c) => c.name)).toEqual(["appointmentStatus"]);
    // A sync error doesn't stop the delete.
    calls.length = 0;
    syncFails = true;
    expect(await setup()("delete_appointment")({ appointment_id: APPT })).toEqual({ deleted: true, calendar_sync: "failed" });
  });
});

describe("MCP deals", () => {
  it("keeps the quick stage / status path", async () => {
    await setup()("update_opportunity")({ opportunity_id: DEAL, stage_id: "s2", status: "lost", lost_reason: "Price" });
    expect(called("moveOpportunity")[0]!.args.slice(1)).toEqual([SUB, DEAL, "s2"]);
    expect(called("setOpportunityStatus")[0]!.args.slice(1)).toEqual([SUB, DEAL, "lost", "Price"]);
    expect(called("updateOpportunity")).toHaveLength(0);
  });

  it("changes only the fields passed and links to the deal", async () => {
    const out = (await setup()("update_opportunity")({ opportunity_id: DEAL, value: 7500 })) as { url: string };
    expect(called("updateOpportunity")[0]!.args.slice(1, 4)).toEqual([SUB, DEAL, { title: "Website", value: 7500, contactId: "c1", status: "open", lostReason: undefined }]);
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/opportunities?pipeline=p1&deal=${DEAL}`);
    await expect(setup()("update_opportunity")({ opportunity_id: INV, title: "X" })).rejects.toThrow(/no longer exists/);
  });

  it("deletes a deal", async () => {
    await setup()("delete_opportunity")({ opportunity_id: DEAL });
    expect(called("deleteOpportunity")[0]!.args.slice(1)).toEqual([SUB, DEAL]);
  });
});

describe("MCP team", () => {
  it("is for admins only", async () => {
    await expect(setup("user")("list_team_invitations")({})).rejects.toThrow(/Only admins/);
    await expect(setup("user")("remove_team_member")({ user_id: "u2" })).rejects.toThrow(/Only admins/);
  });

  it("resends a pending invitation of this account with a fresh link", async () => {
    const out = (await setup()("resend_team_invitation")({ invitation_id: INV })) as { link: string; emailed: boolean };
    expect(out.link).toBe("https://crm.example.test/invite/tok123");
    expect(out.emailed).toBe(true);
    expect((called("sendPlatformEmail")[0]!.args[0] as { to: string }).to).toBe("new@example.test");
    await expect(setup()("revoke_team_invitation")({ invitation_id: DEAL })).rejects.toThrow(/No pending invitation/);
    expect(called("revokeInvitation")).toHaveLength(0);
  });

  it("removes a member as the signed-in person", async () => {
    await setup()("remove_team_member")({ user_id: "u2" });
    expect(called("removeSubAccountMember")[0]!.args.slice(1)).toEqual([SUB, "u2", "u"]);
  });
});
