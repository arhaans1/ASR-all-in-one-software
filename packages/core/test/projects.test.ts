import { agencyMembers, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addBusinessDays,
  applyBoardOp,
  applyProjectTemplate,
  buildJourney,
  phaseTitle,
  projectSchedule,
  roadHeadline,
  shortProjectDate,
  taskDates,
  buildUpdates,
  clientProject,
  countUnread,
  guideFor,
  lastNudgeTime,
  markUpdatesRead,
  onboardingSettings,
  updateOnboardingSettings,
  updatesReadAt,
  createAgency,
  canArchiveProjects,
  createProject,
  deleteProject,
  updateProject,
  changeFunnelType,
  FUNNEL_TYPES,
  getFunnelType,
  launchProject,
  setFunnelType,
  setFunnelTypeIfAllowed,
  toFunnelType,
  createSubAccount,
  getProject,
  listProjects,
  PROJECT_TEMPLATES,
  BOARD_PROJECT_STATUSES,
  projectStatusLabel,
  setProjectStatus,
  saveProjectNotes,
  setClientTaskDone,
  summarizeProject,
  templateTaskCount,
  type PhaseLike,
  type ProjectTaskLike,
} from "../src";

// ── Pure logic ──────────────────────────────────────────────────────────────────────────

/** Builds a board from the CAM template, with chosen tasks ticked at given times. */
function camBoard(done: Record<string, string> = {}): PhaseLike[] {
  return PROJECT_TEMPLATES.cam.map((p, pi) => ({
    id: `p${pi}`,
    name: p.name,
    position: pi,
    dueAfter: p.dueAfter ?? null,
    dueDays: p.dueDays ?? null,
    tasks: p.tasks.map((t, ti): ProjectTaskLike => ({
      id: `p${pi}t${ti}`,
      name: t.name,
      position: ti,
      owner: t.owner,
      isOnboarding: Boolean(t.isOnboarding),
      isApproval: Boolean(t.isApproval),
      taskKey: t.taskKey ?? null,
      done: t.name in done || `p${pi}` in done,
      completedAt: done[t.name] ?? done[`p${pi}`] ?? null,
    })),
  }));
}

describe("project progress", () => {
  it("counts business days on the India calendar, skipping weekends", () => {
    // Friday 5 Dec 2025, 4pm IST → +3 business days = Wednesday 10 Dec, noon IST.
    expect(addBusinessDays("2025-12-05T10:30:00Z", 3)).toBe("2025-12-10T06:30:00.000Z");
    // 11pm IST Friday is still Friday in India (UTC says Friday too, but 1am IST Saturday is Saturday).
    expect(addBusinessDays("2025-12-05T19:30:00Z", 1)).toBe("2025-12-08T06:30:00.000Z"); // Sat 1am IST → Monday
  });

  it("moves through onboarding → in progress → pending approval → in progress, with due dates", () => {
    const now = new Date("2025-12-15T06:00:00Z");
    let s = summarizeProject(camBoard(), now);
    expect(s.stage.key).toBe("onboarding");
    expect(s.phases[1]).toMatchObject({ name: "Research & Strategy", dueDate: null, dueHint: "3 business days after onboarding is complete" });
    expect(s.clientPending.map((t) => t.name)).toContain("Fill in the onboarding form");
    expect(s.clientPending.map((t) => t.name)).not.toContain("Review and approve the course outline"); // nothing to approve yet

    // Onboarding finished Friday 5 Dec → research due Wednesday 10 Dec, and now overdue.
    s = summarizeProject(camBoard({ p0: "2025-12-05T10:30:00Z" }), now);
    expect(s.stage.key).toBe("in_progress");
    expect(s.onboardingCompletedAt).toBe("2025-12-05T10:30:00.000Z");
    expect(s.phases[1]).toMatchObject({ dueDate: "2025-12-10T06:30:00.000Z", overdue: true, status: "active" });
    // The outline goes for approval in the same window.
    expect(s.phases[2]).toMatchObject({ dueKind: "submit", dueDate: "2025-12-10T06:30:00.000Z" });
    expect(s.overdue).toBe(true);

    // Research and the outline are done → waiting on the client's approval.
    s = summarizeProject(camBoard({ p0: "2025-12-05T10:30:00Z", p1: "2025-12-09T10:00:00Z", "Create the course outline (modules, value bombs, and bonuses)": "2025-12-09T11:00:00Z" }), now);
    expect(s.stage).toEqual({ key: "pending_approval", label: "Pending client approval" });
    expect(s.phases[2]!.status).toBe("awaiting");
    expect(s.clientPending.map((t) => t.name)).toContain("Review and approve the course outline");

    // Approved Monday 15 Dec → everything else due 5 business days later (Monday 22 Dec).
    s = summarizeProject(
      camBoard({ p0: "2025-12-05T10:30:00Z", p1: "2025-12-09T10:00:00Z", "Create the course outline (modules, value bombs, and bonuses)": "2025-12-09T11:00:00Z", "Review and approve the course outline": "2025-12-15T05:00:00Z" }),
      now,
    );
    expect(s.stage.key).toBe("in_progress");
    expect(s.phases[3]).toMatchObject({ name: "Copy & Creatives", dueDate: "2025-12-22T06:30:00.000Z", overdue: false });
    expect(s.nextDue).toMatchObject({ date: "2025-12-22T06:30:00.000Z" });
  });

  it("builds the road to launch with stages, the approval and launch", () => {
    const now = new Date("2025-12-15T06:00:00Z");
    const j = buildJourney(summarizeProject(camBoard({ p0: "2025-12-05T10:30:00Z" }), now), now)!;
    expect(j.milestones.map((m) => m.tag)).toEqual(["Start", "Kick-off", "Stage 1", "Your approval", "Stage 2", "Stage 3", "Stage 4", "Stage 5", "Launch"]);
    expect(j.milestones[0]).toMatchObject({ status: "done", dateKind: "done" });
    expect(j.current).toMatchObject({ title: "Welcome call", status: "current" });
    expect(j.launch).toMatchObject({ title: "Ads go live", dateKind: "estimate" });
    // A missed due date shows as it is (overdue); estimates never go backwards.
    expect(j.milestones[2]).toMatchObject({ dateKind: "due", overdue: true });
    const dates = j.milestones.filter((m) => m.dateKind === "estimate").map((m) => m.date!);
    expect([...dates].sort()).toEqual(dates);
  });

  it("the road to launch and the timeline show the same dates (one schedule)", () => {
    const now = new Date("2025-12-15T06:00:00Z");
    const summary = summarizeProject(camBoard({}), now);
    const schedule = new Map(projectSchedule(summary, "2025-12-01T04:00:00Z", now).map((x) => [x.id, x.end.toISOString()]));
    const j = buildJourney(summary, now, "2025-12-01T04:00:00Z")!;
    const phased = j.milestones.filter((m) => m.id.startsWith("phase-") && m.dateKind === "estimate");
    expect(phased.length).toBeGreaterThan(2);
    for (const m of phased) expect(m.date).toBe(schedule.get(m.id.slice("phase-".length)));
    const kickoff = j.milestones.find((m) => m.kind === "kickoff")!;
    expect(kickoff.date).toBe(schedule.get(kickoff.id.slice("kickoff-".length)));
  });

  it("the road's headline says the stage, the go-live date and what the client owes, for the team and for the client", () => {
    const now = new Date("2025-12-10T06:00:00Z");
    const head = (done: Record<string, string>, who: "team" | "client") => {
      const summary = summarizeProject(camBoard(done), now);
      return roadHeadline(buildJourney(summary, now, "2025-12-01T04:00:00Z"), summary, who);
    };
    const onboarded = { p0: "2025-12-05T10:30:00Z", p1: "2025-12-09T10:00:00Z" };
    expect(head(onboarded, "team")).toMatchObject({ title: expect.stringMatching(/^Stage \d of 5 · /), goLive: { estimate: true, launch: true }, waitingOn: null });
    const review = { ...onboarded, "Create the course outline (modules, value bombs, and bonuses)": "2025-12-09T11:00:00Z" };
    expect(head(review, "team")).toMatchObject({ title: expect.stringMatching(/^Client approval · /), waitingOn: { name: "Review and approve the course outline", more: 0 } });
    expect(head(review, "client").title).toMatch(/^Your approval · /);
    const summary = summarizeProject(camBoard(review), now);
    const j = buildJourney(summary, now, "2025-12-01T04:00:00Z")!;
    // The sign-off in the middle is part of the build; the launch is on its own.
    expect(j.milestones.map((m) => m.group)).toEqual(["start", "start", ...Array(6).fill("build"), "launch"]);
    const stage3 = j.milestones.find((m) => m.tag === "Stage 3")!;
    expect(phaseTitle({ id: stage3.id.slice(6), name: "Copy" }, j)).toBe("Stage 3 · Copy");
    expect(phaseTitle({ id: stage3.id.slice(6), name: "Phase 3" }, j)).toBe("Phase 3");
    expect(phaseTitle({ id: "other", name: "Launch" }, j)).toBe("Launch");
    // A board with one phase has no road: the project's own stage is the title.
    const one = summarizeProject([camBoard({})[0]!], now);
    expect(roadHeadline(buildJourney(one, now), one, "team")).toMatchObject({ title: "Onboarding", goLive: null });
  });

  it("every task has the date of its phase, the day it was done, or its planned day", () => {
    const now = new Date("2025-12-08T06:00:00Z");
    const board = camBoard({ p0: "2025-12-05T10:30:00Z" });
    board[3]!.tasks[0]!.startDays = 10;
    board[3]!.tasks[0]!.durationDays = 2;
    const summary = summarizeProject(board, now);
    const dates = taskDates(summary, "2025-12-01T04:00:00Z", now);
    const schedule = new Map(projectSchedule(summary, "2025-12-01T04:00:00Z", now).map((x) => [x.id, x]));
    expect(dates.get(board[0]!.tasks[0]!.id)).toEqual({ date: "2025-12-05T10:30:00.000Z", kind: "done", overdue: false });
    expect(dates.get(board[1]!.tasks[0]!.id)).toEqual({ date: summary.phases[1]!.dueDate, kind: "due", overdue: false });
    expect(dates.get(board[3]!.tasks[0]!.id)).toEqual({ date: addBusinessDays("2025-12-05T10:30:00Z", 12), kind: "estimate", overdue: false });
    expect(dates.get(board[3]!.tasks[1]!.id)).toEqual({ date: schedule.get(board[3]!.id)!.end.toISOString(), kind: "estimate", overdue: false });
    expect(shortProjectDate("2026-01-08T04:00:00Z")).toBe("Jan 8");
    expect(shortProjectDate("2026-01-08T04:00:00Z", true)).toBe("Thu, Jan 8");
  });
});

describe("tasks ticked out of order", () => {
  const now = new Date("2025-12-15T06:00:00Z");
  const created = "2025-12-01T04:00:00Z";

  it("counts a later stage's ticks while onboarding is still open, and keeps the statuses in step", () => {
    const later = camBoard()[3]!;
    const s = summarizeProject(camBoard({ [later.tasks[0]!.name]: "2025-12-09T10:00:00Z" }), now);
    expect(s.stage.key).toBe("onboarding");
    expect(s).toMatchObject({ done: 1, onboardingComplete: false });
    expect(s.phases[0]).toMatchObject({ status: "active", done: 0 });
    expect(s.phases[1]).toMatchObject({ status: "upcoming", done: 0 });
    expect(s.phases[3]).toMatchObject({ status: "active", done: 1, total: later.tasks.length, completedAt: null });
  });

  it("a stage finished ahead of the others is done on its own day; the road still points at the first open step", () => {
    const summary = summarizeProject(camBoard({ p3: "2025-12-09T10:00:00Z" }), now);
    expect(summary.phases[3]).toMatchObject({ status: "done", completedAt: "2025-12-09T10:00:00.000Z", overdue: false });
    expect(summary.phases[0]!.status).toBe("active");
    const schedule = projectSchedule(summary, created, now);
    expect(schedule[3]).toMatchObject({ estimated: false, start: new Date("2025-12-09T10:00:00Z"), end: new Date("2025-12-09T10:00:00Z") });
    // The stage after it still follows the open ones, not the one finished early.
    expect(schedule[4]!.start.getTime()).toBeGreaterThanOrEqual(schedule[2]!.end.getTime());
    const road = buildJourney(summary, now, created)!;
    expect(road.current).toMatchObject({ kind: "kickoff" });
    expect(road.milestones.find((m) => m.id === "phase-p3")).toMatchObject({ status: "done", date: "2025-12-09T10:00:00.000Z" });
  });
});

describe("project updates", () => {
  it("announces finished work, stages, reviews and nudges at 10am India time", () => {
    expect(lastNudgeTime(new Date("2025-12-15T04:00:00Z"))).toBe("2025-12-14T04:30:00.000Z"); // 9:30am IST → yesterday's 10am
    expect(lastNudgeTime(new Date("2025-12-15T05:00:00Z"))).toBe("2025-12-15T04:30:00.000Z");
    const created = "2025-12-01T04:00:00Z";
    const board = camBoard({ p0: "2025-12-05T10:30:00Z", p1: "2025-12-09T10:00:00Z", "Create the course outline (modules, value bombs, and bonuses)": "2025-12-09T11:00:00Z" });
    const items = buildUpdates(board, { createdAt: created }, new Date("2025-12-15T06:00:00Z"));
    const titles = items.map((i) => i.title);
    expect(titles).toContain("Onboarding complete 🎉");
    expect(titles).toContain("Research & Strategy is complete 🎉");
    expect(titles).toContain("Completed: Competitor research");
    expect(items.find((i) => i.kind === "review")).toMatchObject({ at: "2025-12-09T11:00:00.000Z", action: { target: "steps" } });
    expect(items.find((i) => i.kind === "nudge")).toMatchObject({ title: "Still pending: Review and approve the course outline" });
    expect(items[0]!.kind).toBe("nudge"); // newest first
    expect(countUnread(items, "2025-12-09T10:30:00Z")).toBe(3); // the finished outline, its review and today's nudge
    // Client steps never show as team "Completed" updates.
    expect(titles).not.toContain("Completed: Upload your logo");
  });

  it("fills in agency values in the step guides", () => {
    expect(guideFor("meta_access", { agencyName: "ASR Media Pro", metaBusinessId: "510878439923195" }).copyValue).toEqual({ label: "ASR Media Pro Business ID", value: "510878439923195" });
    expect(guideFor("meta_access", { agencyName: "X", metaBusinessId: null }).copyValue).toBeUndefined();
    expect(guideFor("something_new", { agencyName: "X", metaBusinessId: null }).doneLabel).toBe("Mark as done");
  });
});

// ── Database ────────────────────────────────────────────────────────────────────────────

let t: TestDb;
let owner: string;
let client: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  client = await t.createUser("client@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Quantseekho" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: client, role: "user", modules: ["onboarding"] });
});

afterAll(async () => {
  await t?.cleanup();
});

const links = { driveFolderUrl: "https://drive.google.com/drive/folders/abc", assetsFolderUrl: "", startVideoUrl: "", worksheetUrl: "" };

describe("projects", () => {
  it("creates a project from a template and lists its progress for the account and the agency", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const id = await as(owner, (tx) => createProject(tx, scope, { name: "CAM launch", status: "onboarding", operatorId: owner, funnelType: "cam", ...links }));
    const p = (await as(owner, (tx) => getProject(tx, subAccountId, id)))!;
    expect(p.phases.map((x) => x.name)).toEqual(PROJECT_TEMPLATES.cam.map((x) => x.name));
    expect(p.phases.flatMap((x) => x.tasks)).toHaveLength(templateTaskCount("cam"));
    expect(p).toMatchObject({ funnelType: "cam", operatorName: "owner", notes: { notes: "", links: "" } });

    await as(owner, (tx) => createProject(tx, { ...scope, subAccountId: otherSub }, { name: "Webinar", status: "in_progress", operatorId: null, funnelType: "Webinar", ...links }));
    const all = await as(owner, (tx) => listProjects(tx, { agencyId }));
    expect(all.map((r) => [r.subAccountName, r.progress.stage.key])).toEqual([
      ["Lets Conceive", "onboarding"],
      ["Quantseekho", "onboarding"],
    ]);
    expect(all[1]!.progress).toMatchObject({ percent: 0, clientPending: 7, currentPhase: "Client Onboarding" });

    await expect(as(owner, (tx) => createProject(tx, scope, { name: "x", status: "onboarding", operatorId: null, funnelType: null, ...links, worksheetUrl: "javascript:alert(1)" }))).rejects.toThrow();
  });

  it("edits the board: add, rename, move, tick, re-apply a template", async () => {
    const scope = { agencyId, subAccountId };
    const [row] = await as(owner, (tx) => listProjects(tx, { subAccountId }));
    const id = row!.id;
    const phaseId = await as(owner, (tx) => applyBoardOp(tx, scope, id, { op: "addPhase", name: "Extras" }));
    const a = await as(owner, (tx) => applyBoardOp(tx, scope, id, { op: "addTask", phaseId, name: "Thumbnail", owner: "team" }));
    const b = await as(owner, (tx) => applyBoardOp(tx, scope, id, { op: "addTask", phaseId, name: "Approve thumbnail", owner: "client" }));
    await as(owner, (tx) => applyBoardOp(tx, scope, id, { op: "moveTask", id: b, direction: -1 }));
    await as(owner, (tx) => applyBoardOp(tx, scope, id, { op: "updateTask", id: b, name: "Approve the thumbnail", owner: "client", isOnboarding: false, isApproval: true }));
    // Team tasks can't be approvals.
    await as(owner, (tx) => applyBoardOp(tx, scope, id, { op: "updateTask", id: a, name: "Thumbnail", owner: "team", isOnboarding: true, isApproval: true }));
    await as(owner, (tx) => applyBoardOp(tx, scope, id, { op: "updatePhase", id: phaseId, name: "Extras", dueAfter: "approval", dueDays: 2 }));
    await as(owner, (tx) => applyBoardOp(tx, scope, id, { op: "setDone", id: a, done: true }));
    let p = (await as(owner, (tx) => getProject(tx, subAccountId, id)))!;
    const extras = p.phases.find((x) => x.id === phaseId)!;
    expect(extras).toMatchObject({ dueAfter: "approval", dueDays: 2 });
    expect(extras.tasks.map((x) => [x.name, x.isApproval, x.isOnboarding, x.done])).toEqual([
      ["Approve the thumbnail", true, false, false],
      ["Thumbnail", false, false, true],
    ]);
    // A due rule without days is dropped rather than half-saved.
    await as(owner, (tx) => applyBoardOp(tx, scope, id, { op: "updatePhase", id: phaseId, name: "Extras", dueAfter: "approval", dueDays: null }));
    p = (await as(owner, (tx) => getProject(tx, subAccountId, id)))!;
    expect(p.phases.find((x) => x.id === phaseId)).toMatchObject({ dueAfter: null, dueDays: null });

    await as(owner, (tx) => applyProjectTemplate(tx, scope, id, "vsl_call", true));
    p = (await as(owner, (tx) => getProject(tx, subAccountId, id)))!;
    expect(p.funnelType).toBe("vsl_call");
    expect(p.phases.map((x) => x.name)).toEqual(PROJECT_TEMPLATES.vsl_call.map((x) => x.name));
  });

  it("lets the client tick their own tasks, but not the team's, and hides internal notes", async () => {
    const [row] = await as(owner, (tx) => listProjects(tx, { subAccountId }));
    await as(owner, (tx) => saveProjectNotes(tx, { agencyId, subAccountId }, row!.id, { notes: "Pays late", links: "https://example.com" }));
    const view = (await as(client, (tx) => getProject(tx, subAccountId, row!.id)))!;
    expect(view.notes).toBeNull();
    const tasks = view.phases.flatMap((x) => x.tasks);
    const mine = tasks.find((x) => x.owner === "client")!;
    const team = tasks.find((x) => x.owner === "team")!;
    await as(client, (tx) => setClientTaskDone(tx, mine.id, true));
    await expect(as(client, (tx) => setClientTaskDone(tx, team.id, true))).rejects.toThrow("Our team ticks this one off.");
    await expect(as(client, (tx) => applyBoardOp(tx, { agencyId, subAccountId }, row!.id, { op: "setDone", id: team.id, done: true }))).resolves.toBe(team.id); // no-op under RLS
    const after = (await as(owner, (tx) => getProject(tx, subAccountId, row!.id)))!.phases.flatMap((x) => x.tasks);
    expect(after.find((x) => x.id === mine.id)!.done).toBe(true);
    expect(after.find((x) => x.id === team.id)!.done).toBe(false);
    // Read state is per person.
    expect(await as(client, (tx) => updatesReadAt(tx, row!.id, client))).toBeNull();
    await as(client, (tx) => markUpdatesRead(tx, { agencyId, subAccountId, userId: client }, row!.id));
    expect(await as(client, (tx) => updatesReadAt(tx, row!.id, client))).toBeInstanceOf(Date);
    expect(await as(owner, (tx) => updatesReadAt(tx, row!.id, client))).toBeNull(); // can't see others'
    expect((await as(client, (tx) => clientProject(tx, subAccountId)))!.id).toBe(row!.id);
    // The client only sees their own account's project.
    expect(await as(client, (tx) => listProjects(tx, { agencyId }))).toHaveLength(1);
  });

  it("ticks and unticks tasks in a later stage while onboarding is still open, for the team and for the client", async () => {
    const [row] = await as(owner, (tx) => listProjects(tx, { subAccountId }));
    const id = row!.id;
    const board = async () => (await as(owner, (tx) => getProject(tx, subAccountId, id)))!.phases;
    const phases = await board();
    expect(phases[0]!.tasks.some((x) => x.isOnboarding && !x.done)).toBe(true);
    const last = phases.at(-1)!;
    const team = last.tasks.find((x) => x.owner === "team")!;
    const mine = await as(owner, (tx) => applyBoardOp(tx, { agencyId, subAccountId }, id, { op: "addTask", phaseId: last.id, name: "Record the launch video", owner: "client" }));
    const isDone = async (task: string) => (await board()).flatMap((p) => p.tasks).find((x) => x.id === task)!.done;
    for (const done of [true, false]) {
      await as(owner, (tx) => applyBoardOp(tx, { agencyId, subAccountId }, id, { op: "setDone", id: team.id, done }));
      await as(client, (tx) => setClientTaskDone(tx, mine, done));
      expect([await isDone(team.id), await isDone(mine)]).toEqual([done, done]);
    }
    await as(owner, (tx) => applyBoardOp(tx, { agencyId, subAccountId }, id, { op: "deleteTask", id: mine }));
  });

  it("moves a project between the board's statuses; archived and closed projects leave the client's page", async () => {
    const [row] = await as(owner, (tx) => listProjects(tx, { subAccountId }));
    const id = row!.id;
    await as(owner, (tx) => setProjectStatus(tx, subAccountId, id, "pending_approval"));
    expect((await as(owner, (tx) => getProject(tx, subAccountId, id)))!.status).toBe("pending_approval");
    await expect(as(owner, (tx) => setProjectStatus(tx, subAccountId, id, "done"))).rejects.toThrow("That isn't a project status.");
    await expect(as(owner, (tx) => setProjectStatus(tx, subAccountId, "00000000-0000-4000-8000-000000000000", "closed"))).rejects.toThrow("Project not found.");
    // The client (onboarding module only) can't move it.
    await expect(as(client, (tx) => setProjectStatus(tx, subAccountId, id, "launched"))).rejects.toThrow();
    expect((await as(owner, (tx) => getProject(tx, subAccountId, id)))!.status).toBe("pending_approval");
    await as(owner, (tx) => setProjectStatus(tx, subAccountId, id, "archived"));
    expect(await as(client, (tx) => clientProject(tx, subAccountId))).toBeNull();
    await as(owner, (tx) => setProjectStatus(tx, subAccountId, id, "in_progress"));
    expect((await as(client, (tx) => clientProject(tx, subAccountId)))!.id).toBe(id);
    expect(BOARD_PROJECT_STATUSES).not.toContain("archived");
    expect(projectStatusLabel("pending_approval")).toBe("Pending approval");
  });

  it("only the agency owner archives a project, changes an archived one or brings it back", async () => {
    const staff = await t.createUser("archive-staff@example.com");
    await t.admin.insert(agencyMembers).values({ agencyId, userId: staff, role: "staff" });
    const [row] = await as(owner, (tx) => listProjects(tx, { subAccountId }));
    const id = row!.id;
    const ONLY = "Only the agency owner can archive a project.";
    const FROZEN = "This project is archived. Only the agency owner can change it or bring it back.";
    const form = { name: row!.name, operatorId: null, funnelType: null, ...links };
    expect(await as(owner, (tx) => canArchiveProjects(tx, agencyId))).toBe(true);
    expect(await as(staff, (tx) => canArchiveProjects(tx, agencyId))).toBe(false);
    // Staff move it anywhere but Archived, by any way in.
    await as(staff, (tx) => setProjectStatus(tx, subAccountId, id, "on_hold"));
    await expect(as(staff, (tx) => setProjectStatus(tx, subAccountId, id, "archived"))).rejects.toThrow(ONLY);
    await expect(as(staff, (tx) => updateProject(tx, subAccountId, id, { ...form, status: "archived" }))).rejects.toThrow(ONLY);
    await expect(as(staff, (tx) => createProject(tx, { agencyId, subAccountId, userId: staff }, { ...form, status: "archived" }))).rejects.toThrow(ONLY);
    // With a second, live project the client stays open to staff; the archived project itself doesn't.
    const live = await as(owner, (tx) => createProject(tx, { agencyId, subAccountId, userId: owner }, { ...form, name: "Live one", status: "in_progress" }));
    await as(owner, (tx) => setProjectStatus(tx, subAccountId, id, "archived"));
    await expect(as(staff, (tx) => setProjectStatus(tx, subAccountId, id, "in_progress"))).rejects.toThrow(FROZEN);
    await expect(as(staff, (tx) => updateProject(tx, subAccountId, id, { ...form, status: "in_progress" }))).rejects.toThrow(FROZEN);
    await expect(as(staff, (tx) => deleteProject(tx, subAccountId, id))).rejects.toThrow(FROZEN);
    expect((await as(owner, (tx) => getProject(tx, subAccountId, id)))!.status).toBe("archived");
    await as(owner, (tx) => setProjectStatus(tx, subAccountId, id, "in_progress"));
    await as(owner, (tx) => deleteProject(tx, subAccountId, live));
    await as(staff, (tx) => setProjectStatus(tx, subAccountId, id, "in_progress"));
    await t.admin.delete(agencyMembers).where(eq(agencyMembers.userId, staff));
  });

  it("assigns team tasks to agency members and lists who has open work on each project", async () => {
    const scope = { agencyId, subAccountId };
    const [row] = await as(owner, (tx) => listProjects(tx, { subAccountId }));
    const p = (await as(owner, (tx) => getProject(tx, subAccountId, row!.id)))!;
    const task = p.phases.flatMap((x) => x.tasks).find((t) => t.owner === "team" && !t.done)!;
    await as(owner, (tx) => applyBoardOp(tx, scope, row!.id, { op: "assignTask", id: task.id, assigneeId: owner }));
    let [listed] = await as(owner, (tx) => listProjects(tx, { subAccountId }));
    expect(listed!.assigneeIds).toEqual([owner]);
    // Only people on the agency team; the client user isn't.
    await expect(as(owner, (tx) => applyBoardOp(tx, scope, row!.id, { op: "assignTask", id: task.id, assigneeId: client }))).rejects.toThrow("Pick someone on the agency team.");
    await expect(as(owner, (tx) => applyBoardOp(tx, scope, row!.id, { op: "assignTask", id: "00000000-0000-4000-8000-000000000000", assigneeId: owner }))).rejects.toThrow("Task not found.");
    await expect(as(client, (tx) => applyBoardOp(tx, scope, row!.id, { op: "assignTask", id: task.id, assigneeId: null }))).rejects.toThrow();
    await as(owner, (tx) => applyBoardOp(tx, scope, row!.id, { op: "assignTask", id: task.id, assigneeId: null }));
    [listed] = await as(owner, (tx) => listProjects(tx, { subAccountId }));
    expect(listed!.assigneeIds).toEqual([]);
  });

  it("keeps a funnel type on the client account and launches the project from it", async () => {
    const sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Starter Clinic" }));
    const scope = { agencyId, subAccountId: sub, userId: owner };
    // No project until the agency launches one, and launching needs a funnel type.
    expect(await as(owner, (tx) => listProjects(tx, { subAccountId: sub }))).toEqual([]);
    await expect(as(owner, (tx) => launchProject(tx, scope))).rejects.toThrow("Pick the client's funnel type first.");
    expect(await as(owner, (tx) => setFunnelTypeIfAllowed(tx, sub, "Webinar"))).toBe("free_webinar"); // old spelling
    expect(await as(owner, (tx) => getFunnelType(tx, sub))).toBe("free_webinar");
    await expect(as(owner, (tx) => setFunnelType(tx, sub, "funnel"))).rejects.toThrow("Pick one of the agency's funnel types.");
    const id = await as(owner, (tx) => launchProject(tx, scope, { operatorId: owner }));
    let p = (await as(owner, (tx) => getProject(tx, sub, id)))!;
    expect(p).toMatchObject({ name: "Free Webinar Funnel", status: "onboarding", funnelType: "free_webinar", operatorName: "owner" });
    expect(p.phases.flatMap((x) => x.tasks)).toHaveLength(templateTaskCount("free_webinar"));
    expect(p.phases[0]!.tasks.map((x) => x.taskKey)).toEqual(["fill_worksheet", "upload_logo", "upload_images", "upload_testimonials", "meta_access", "payment_gateway", "domain_access"]);

    // Changing the type rebuilds the board from the new template but keeps Client Onboarding and its ticks.
    const logo = p.phases[0]!.tasks.find((x) => x.taskKey === "upload_logo")!;
    await as(owner, (tx) => applyBoardOp(tx, scope, id, { op: "setDone", id: logo.id, done: true }));
    await as(owner, (tx) => changeFunnelType(tx, scope, "paid_vsl_call", id));
    p = (await as(owner, (tx) => getProject(tx, sub, id)))!;
    expect(p).toMatchObject({ name: "Paid VSL Call Booking Funnel", funnelType: "paid_vsl_call" });
    expect(p.phases.map((x) => x.name)).toEqual(PROJECT_TEMPLATES.paid_vsl_call.map((x) => x.name));
    expect(p.phases[0]!.tasks.find((x) => x.id === logo.id)!.done).toBe(true);
    expect(p.phases.flatMap((x) => x.tasks)).toHaveLength(templateTaskCount("paid_vsl_call"));
    expect(await as(owner, (tx) => getFunnelType(tx, sub))).toBe("paid_vsl_call");

    // The client user can't set it: the guarded version skips without failing the transaction.
    expect(await as(client, (tx) => setFunnelTypeIfAllowed(tx, subAccountId, "cam"))).toBeNull();
    await expect(as(client, (tx) => setFunnelType(tx, subAccountId, "cam"))).rejects.toThrow("You can't change this client's funnel type.");
  });

  it("has ten funnel types, each with a template that starts with the same Client Onboarding phase", () => {
    expect(FUNNEL_TYPES.map((f) => f.longName)).toEqual([
      "Free Webinar Funnel",
      "Paid Webinar Funnel",
      "VSL Call Booking Funnel",
      "Paid VSL Call Booking Funnel",
      "Long-form Call Booking Funnel",
      "Paid Long-form Call Booking Funnel",
      "CAM Funnel",
      "Lead Magnet Funnel",
      "Lead Generation Funnel",
      "Custom Funnel",
    ]);
    for (const f of FUNNEL_TYPES) {
      const t = PROJECT_TEMPLATES[f.value];
      expect(t[0]).toBe(PROJECT_TEMPLATES.cam[0]);
      expect(t.slice(1).flatMap((p) => p.tasks).some((x) => x.isOnboarding)).toBe(false);
    }
    expect([toFunnelType("VSL"), toFunnelType("CAM"), toFunnelType("lead_magnet"), toFunnelType("x")]).toEqual(["vsl_call", "cam", "lead_magnet", null]);
  });

  it("matches the approved checklists: 7 onboarding steps, then each type's phases and task counts", () => {
    expect(PROJECT_TEMPLATES.cam[0]!.tasks.map((t) => [t.name, t.owner, t.isOnboarding])).toEqual(
      ["Fill in the onboarding form", "Upload your logo", "Upload your photos", "Upload testimonials & case studies", "Give us Meta Ads access", "Share your Razorpay keys or login", "Share your domain login or DNS access"].map((n) => [n, "client", true]),
    );
    const count = (t: keyof typeof PROJECT_TEMPLATES) => PROJECT_TEMPLATES[t].slice(1).reduce((n, p) => n + p.tasks.length, 0);
    expect(Object.fromEntries(FUNNEL_TYPES.map((f) => [f.value, count(f.value)]))).toEqual({
      free_webinar: 23,
      paid_webinar: 25,
      vsl_call: 24,
      paid_vsl_call: 26,
      long_form_call: 20,
      paid_long_form_call: 22,
      cam: 26,
      lead_magnet: 21,
      lead_gen: 19,
      blank: 17,
    });
    const phases = (t: keyof typeof PROJECT_TEMPLATES) => PROJECT_TEMPLATES[t].slice(1).map((p) => `${p.name}${p.dueAfter ? ` (${p.dueAfter} +${p.dueDays})` : ""}`);
    expect(phases("paid_long_form_call")).toEqual(["Research & Strategy (onboarding +3)", "Offer & Copy Creation (onboarding +3)", "Ad Creatives (approval +5)", "Funnel Build (approval +5)", "Recording", "Launch"]);
    expect(phases("lead_magnet")).toEqual(["Research & Strategy (onboarding +3)", "Lead Magnet & Copy (onboarding +3)", "Client Approval", "Lead Magnet Creation (approval +5)", "Ad Creatives (approval +5)", "Funnel Build (approval +5)", "Launch"]);
    expect(phases("cam")[1]).toBe("Course Creation (approval +5)");
    for (const f of FUNNEL_TYPES) {
      const t = PROJECT_TEMPLATES[f.value];
      // Every type: Research & Strategy first, one client approval, the same Launch phase last.
      expect(t[1]!.tasks.map((x) => x.name)).toEqual(["Welcome call with the client", "Market research", "Audience and customer research", "Competitor research"]);
      expect(t.flatMap((p) => p.tasks).filter((x) => x.isApproval)).toHaveLength(1);
      expect(t.at(-1)!.tasks.map((x) => [x.name, x.owner])).toEqual([
        ["Connect Google, WhatsApp, Google Meet and Zoom", "client"],
        ["Complete software payment", "client"],
        ["Provide software-access demo", "client"],
        ["Set up Pixel dataset and Microsoft Clarity", "team"],
        ["Set up and launch the ad campaign", "team"],
      ]);
      // Webinars run on YouTube Live: no Zoom integration among the build tasks.
      expect(t.slice(0, -1).flatMap((p) => p.tasks).some((x) => /zoom/i.test(x.name))).toBe(false);
      // Recording tasks are the client's.
      expect(t.filter((p) => p.name === "Recording").flatMap((p) => p.tasks).every((x) => x.owner === "client")).toBe(true);
    }
    expect(PROJECT_TEMPLATES.free_webinar.flatMap((p) => p.tasks).map((x) => x.name)).toContain("YouTube Live setup");
    // Webinar, VSL and long-form types approve inside phase 2; the approval comes right after the PPT for webinars.
    expect(PROJECT_TEMPLATES.free_webinar[2]!.tasks.map((x) => x.name)).toEqual(["Webinar offer", "Webinar script", "Webinar PPT", "Client approval", "Webinar landing-page copy", "Nurture and reminder sequences copy"]);
    expect(PROJECT_TEMPLATES.vsl_call[2]!.tasks.at(-1)).toMatchObject({ isApproval: true, owner: "client", taskKey: "approve_copy" });
  });
});

describe("onboarding settings", () => {
  it("saves the agency's Meta Business ID and welcome video, and clears empty ones", async () => {
    const { agencies } = await import("@asr/db");
    const { eq } = await import("drizzle-orm");
    await as(owner, (tx) => updateOnboardingSettings(tx, agencyId, { metaBusinessId: "510878439923195", welcomeVideoUrl: "https://youtu.be/abc" }));
    let [a] = await t.admin.select().from(agencies).where(eq(agencies.id, agencyId));
    expect(onboardingSettings(a!.branding)).toEqual({ metaBusinessId: "510878439923195", welcomeVideoUrl: "https://youtu.be/abc", metaInstructions: null, metaVideoUrl: null });
    await as(owner, (tx) => updateOnboardingSettings(tx, agencyId, { metaBusinessId: "", welcomeVideoUrl: "https://youtu.be/abc" }));
    [a] = await t.admin.select().from(agencies).where(eq(agencies.id, agencyId));
    expect(onboardingSettings(a!.branding).metaBusinessId).toBeNull();
    await expect(as(owner, (tx) => updateOnboardingSettings(tx, agencyId, { metaBusinessId: "abc", welcomeVideoUrl: "" }))).rejects.toThrow();
    await expect(as(client, (tx) => updateOnboardingSettings(tx, agencyId, { metaBusinessId: "123456", welcomeVideoUrl: "" }))).rejects.toThrow("Only agency owners");
  });
});
