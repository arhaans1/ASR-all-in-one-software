import { withUser, workflows, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  allSteps,
  AutomationChangesNeedConfirm,
  createAgency,
  createSubAccount,
  createWorkflow,
  FUNNEL_TEMPLATES,
  getFunnel,
  getWorkflow,
  instantiateFunnelTemplate,
  listWorkflowVersions,
  publishFunnel,
  resetFunnelAutomations,
  saveFunnelSettings,
  saveWorkflow,
  updatePaidVsl,
  type FunnelKind,
  type WorkflowRecord,
  type WorkflowStep,
} from "../src";

/**
 * docs/FUNNELS.md "Settings and the funnel's automations": changing a funnel's booking calendar, product or WhatsApp
 * channel only changes where its automations point at them; copy, waits, deal names, tags, extra steps and added
 * automations stay. Every funnel type, live funnels included. Building them again from the template is its own action.
 */

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

const CAL1 = "00000000-0000-4000-8000-00000000ca01";
const CAL2 = "00000000-0000-4000-8000-00000000ca02";
const PROD1 = "00000000-0000-4000-8000-00000000b001";
const PROD2 = "00000000-0000-4000-8000-00000000b002";

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach test" }));
});

afterAll(async () => {
  await t?.cleanup();
});

const funnel = async (id: string) => (await as((tx) => getFunnel(tx, subAccountId, id)))!;
const wf = async (id: string) => (await as((tx) => getWorkflow(tx, subAccountId, id)))!;
const funnelWorkflows = async (id: string) => {
  const f = await funnel(id);
  return Promise.all(Object.values(f.assets.workflows ?? {}).map((w) => wf(w)));
};
const save = async (id: string, change: Record<string, unknown>, confirm = false) => {
  const f = await funnel(id);
  return as((tx) => saveFunnelSettings(tx, scope(), id, { ...f.settings, ...change }, { confirmAutomationChanges: confirm }));
};
const editAll = async (id: string) => {
  for (const w of await funnelWorkflows(id)) await as((tx) => saveWorkflow(tx, subAccountId, w.id, { name: `${w.name} (edited)`, trigger: w.trigger, steps: customise(w), exitOn: w.exitOn }));
};

/** Someone's edits: their own copy in every email and WhatsApp message, longer waits, a renamed deal and an extra step. */
function customise(w: WorkflowRecord): WorkflowStep[] {
  const edit = (steps: WorkflowStep[]): WorkflowStep[] =>
    steps.map((s): WorkflowStep => {
      if (s.type === "send_email") return { ...s, subject: `Own subject ${s.id}`, body: `Our own email ${s.id}` };
      if (s.type === "send_whatsapp" && s.body) return { ...s, body: `Our own WhatsApp ${s.id}` };
      if (s.type === "wait") return { ...s, amount: Math.min(365, s.amount + 7) };
      if (s.type === "move_opportunity") return { ...s, title: `Own deal ${s.id}` };
      if (s.type === "if_else") return { ...s, yes: edit(s.yes) as typeof s.yes, no: edit(s.no) as typeof s.no, branches: (s.branches ?? []).map((b) => ({ ...b, steps: edit(b.steps) as typeof b.steps })) };
      return s;
    });
  return [...edit(w.steps), { id: "own-extra", type: "add_tag", tag: "own-extra" }];
}

/** Everything about an automation except where it points at the calendar / product / webinar and the WhatsApp channel. */
function copyOf(w: WorkflowRecord) {
  const strip = (s: WorkflowStep): unknown => {
    const rest = { ...s } as Record<string, unknown>;
    if (s.type === "wait_event") delete rest.ref;
    if (s.type === "send_whatsapp") delete rest.channel;
    if (s.type === "if_else") return { ...rest, yes: s.yes.map(strip), no: s.no.map(strip), branches: (s.branches ?? []).map((b) => ({ ...b, steps: b.steps.map(strip) })) };
    return rest;
  };
  return { name: w.name, triggerType: w.trigger.type, steps: w.steps.map(strip), exitOn: w.exitOn };
}

const refsOf = (w: WorkflowRecord, key: string) => {
  const tr = w.trigger as Record<string, unknown>;
  const list = tr[`${key}s`];
  return Array.isArray(list) && list.length ? list : tr[key] ? [tr[key]] : [];
};

const TYPES = (Object.keys(FUNNEL_TEMPLATES) as FunnelKind[]).filter((k) => FUNNEL_TEMPLATES[k]!.workflows.length > 0);

describe("funnel settings keep automation edits (every funnel type)", () => {
  it("covers every template with automations", () => {
    expect(TYPES).toEqual(expect.arrayContaining(["paid_vsl_call", "vsl_call", "free_webinar", "paid_webinar", "cam", "lead_gen", "lead_magnet", "long_form_call", "paid_long_form_call"]));
  });

  for (const type of TYPES) {
    it(`${type}: a new calendar and product only re-point; copy, waits, deal names, extra steps and added automations stay`, async () => {
      const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type, name: `Keep ${type}` }));
      await editAll(id);
      const before = await funnelWorkflows(id);
      const r1 = await save(id, { calendarId: CAL1, offerProductId: PROD1 });
      // An automation someone made themselves on the funnel's calendar: not the funnel's, so never touched by it.
      const added = await as((tx) => createWorkflow(tx, scope(), `Added for ${type}`));
      await as((tx) => saveWorkflow(tx, subAccountId, added, { name: `Added for ${type}`, trigger: { type: "appointment_booked", calendarId: CAL1 }, steps: [{ id: "a1", type: "add_tag", tag: "mine" }] }));
      const addedBefore = await wf(added);
      const r2 = await save(id, { calendarId: CAL2, offerProductId: PROD2 });
      const after = await funnelWorkflows(id);

      // Nothing but the pointers moved: every edit is still there.
      expect(after.map(copyOf)).toEqual(before.map(copyOf));
      for (const w of after) {
        expect(allSteps(w.steps).some((s) => s.id === "own-extra")).toBe(true);
        expect(w.name).toMatch(/\(edited\)$/);
      }
      // Where the template points at the calendar / product, the new one is picked.
      const f = await funnel(id);
      for (const tw of FUNNEL_TEMPLATES[type]!.workflows) {
        const w = after.find((x) => x.id === f.assets.workflows?.[tw.key])!;
        const built = tw.build({ funnelName: f.name, settings: f.settings, ids: { subAccountId, pipelineId: f.assets.pipelineId ?? null, stages: f.assets.stageIds ?? {}, webinarId: f.assets.webinarId ?? null, forms: f.assets.forms ?? {}, pagePaths: {} } });
        const bt = built.trigger as Record<string, unknown>;
        if ("calendarId" in bt) expect(refsOf(w, "calendarId"), `${type} ${tw.key}`).toEqual(bt.calendarId ? [bt.calendarId] : []);
        if ("productId" in bt) expect(refsOf(w, "productId"), `${type} ${tw.key}`).toEqual(bt.productId ? [bt.productId] : []);
        for (const s of allSteps(built.steps)) {
          if (s.type !== "wait_event" || s.source !== "appointment") continue;
          expect((allSteps(w.steps).find((x) => x.id === s.id) as { ref: string }).ref, `${type} ${tw.key} ${s.id}`).toBe(CAL2);
        }
      }
      expect(r1.automations.notUpdated).toEqual([]);
      expect(r2.automations.notUpdated).toEqual([]);
      expect(await wf(added)).toEqual(addedBefore);
    });
  }

  it("works the same on a live funnel (no unpublishing, no rebuild)", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "paid_vsl_call", name: "Live strategy call" }));
    await editAll(id);
    await as((tx) => publishFunnel(tx, subAccountId, id, { allowPlaceholders: true }));
    const before = await funnelWorkflows(id);
    await as((tx) => updatePaidVsl(tx, scope(), id, { calendarId: CAL1 }));
    await as((tx) => updatePaidVsl(tx, scope(), id, { calendarId: CAL2 }));
    const after = await funnelWorkflows(id);
    expect(after.map(copyOf)).toEqual(before.map(copyOf));
    expect(after.map((w) => w.status)).toEqual(before.map((w) => w.status));
    const booked = after.filter((w) => w.trigger.type === "appointment_booked" || w.trigger.type === "appointment_no_show");
    expect(booked.length).toBeGreaterThan(0);
    for (const w of booked) expect(refsOf(w, "calendarId")).toEqual([CAL2]);
    // Each change is in the automation's History, so it can be restored.
    expect((await as((tx) => listWorkflowVersions(tx, subAccountId, booked[0]!.id))).length).toBeGreaterThan(0);
  });

  it("a trigger changed by hand is left alone and reported", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "vsl_call", name: "Hand picked" }));
    await save(id, { calendarId: CAL1 });
    const w = (await funnelWorkflows(id)).find((x) => x.trigger.type === "appointment_booked")!;
    const mine = "00000000-0000-4000-8000-00000000ca09";
    await as((tx) => saveWorkflow(tx, subAccountId, w.id, { name: w.name, trigger: { type: "appointment_booked", calendarId: mine }, steps: customise(w), exitOn: w.exitOn }));
    const r = await save(id, { calendarId: CAL2 });
    expect(refsOf(await wf(w.id), "calendarId")).toEqual([mine]);
    expect(r.automations.notUpdated.find((n) => n.id === w.id)?.reason).toMatch(/changed by hand/);
  });
});

describe("the WhatsApp channel", () => {
  it("QR → API keeps the text and asks first; nothing changes until confirmed; API → QR goes back", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "paid_vsl_call", name: "Channel switch" }));
    await editAll(id);
    const before = await funnelWorkflows(id);
    const waSteps = before.flatMap((w) => allSteps(w.steps)).filter((s) => s.type === "send_whatsapp");
    expect(waSteps.length).toBeGreaterThan(0);

    const refused = await save(id, { whatsappChannel: "api" }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(AutomationChangesNeedConfirm);
    expect((refused as AutomationChangesNeedConfirm).changes.length).toBe(waSteps.length);
    expect((refused as AutomationChangesNeedConfirm).message).toMatch(/24 hours/);
    // Nothing was saved: not the setting, not the automations.
    expect((await funnel(id)).settings.whatsappChannel).toBe("qr");
    expect(await funnelWorkflows(id)).toEqual(before);

    await save(id, { whatsappChannel: "api" }, true);
    const onApi = await funnelWorkflows(id);
    expect(onApi.map(copyOf)).toEqual(before.map(copyOf));
    for (const s of onApi.flatMap((w) => allSteps(w.steps))) if (s.type === "send_whatsapp") expect(s.channel).toBe("api");
    expect((await funnel(id)).settings.whatsappChannel).toBe("api");

    // Back to QR: no question (free text always goes over QR).
    await save(id, { whatsappChannel: "qr" });
    const back = await funnelWorkflows(id);
    expect(back.map(copyOf)).toEqual(before.map(copyOf));
    for (const s of back.flatMap((w) => allSteps(w.steps))) if (s.type === "send_whatsapp") expect(s.channel).toBe("qr");
  });

  it("turning WhatsApp off asks before removing the WhatsApp steps, and leaves every other step", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "cam", name: "WhatsApp off" }));
    await editAll(id);
    const before = await funnelWorkflows(id);
    await expect(save(id, { whatsappChannel: "none" })).rejects.toBeInstanceOf(AutomationChangesNeedConfirm);
    expect(await funnelWorkflows(id)).toEqual(before);
    await save(id, { whatsappChannel: "none" }, true);
    const after = await funnelWorkflows(id);
    const notWa = (w: WorkflowRecord) => allSteps(w.steps).filter((s) => s.type !== "send_whatsapp");
    expect(after.map(notWa)).toEqual(before.map(notWa));
    expect(after.flatMap((w) => allSteps(w.steps)).some((s) => s.type === "send_whatsapp")).toBe(false);
  });

  it("is no longer blocked on a live funnel", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "Live channel" }));
    await as((tx) => publishFunnel(tx, subAccountId, id, { allowPlaceholders: true }));
    await save(id, { whatsappChannel: "api" }, true);
    expect((await funnel(id)).settings.whatsappChannel).toBe("api");
    // The room still needs the funnel unpublished.
    await expect(save(id, { room: "zoom", joinLink: "https://zoom.us/j/1" })).rejects.toThrow(/Unpublish/);
  });
});

describe("automations nobody edited", () => {
  it("are recognised as the template's own in every funnel type (so they simply follow it)", async () => {
    for (const type of TYPES) {
      const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type, name: `Fresh ${type}` }));
      const r = await save(id, { calendarId: CAL1, offerProductId: PROD1 });
      for (const u of r.automations.updated) expect(u.changes, `${type} ${u.name}`).toEqual(["no edits of yours, so it was built again from the template with the new settings"]);
      expect(r.automations.notUpdated, type).toEqual([]);
    }
  });

  it("follow the template exactly, WhatsApp steps added back included", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "lead_magnet", name: "Untouched" }));
    await save(id, { whatsappChannel: "none" }, true);
    const r = await save(id, { whatsappChannel: "qr", calendarId: CAL1 });
    expect(r.automations.notUpdated).toEqual([]);
    const f = await funnel(id);
    const ids = { subAccountId, pipelineId: f.assets.pipelineId ?? null, stages: f.assets.stageIds ?? {}, webinarId: f.assets.webinarId ?? null, forms: f.assets.forms ?? {}, pagePaths: {} };
    for (const tw of FUNNEL_TEMPLATES.lead_magnet!.workflows) {
      const w = await wf(f.assets.workflows![tw.key]!);
      const built = tw.build({ funnelName: f.name, settings: f.settings, ids });
      expect(allSteps(w.steps).map((s) => s.id)).toEqual(allSteps(built.steps).map((s) => s.id));
    }
    expect((await funnelWorkflows(id)).flatMap((w) => allSteps(w.steps)).some((s) => s.type === "send_whatsapp")).toBe(true);
  });
});

describe("Reset automations to template", () => {
  it("only runs when asked, and puts the template's automations back (the old version stays in History)", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "vsl_call", name: "Reset me" }));
    const fresh = await funnelWorkflows(id);
    await editAll(id);
    await save(id, { calendarId: CAL1 });
    expect((await funnelWorkflows(id)).every((w) => allSteps(w.steps).some((s) => s.id === "own-extra"))).toBe(true);
    const { reset } = await as((tx) => resetFunnelAutomations(tx, scope(), id));
    expect(reset.length).toBe(fresh.length);
    const after = await funnelWorkflows(id);
    expect(after.some((w) => allSteps(w.steps).some((s) => s.id === "own-extra"))).toBe(false);
    expect(after.flatMap((w) => allSteps(w.steps)).some((s) => s.type === "send_email" && s.body.startsWith("Our own"))).toBe(false);
    const versions = await as((tx) => listWorkflowVersions(tx, subAccountId, after[0]!.id));
    expect(versions.some((v) => JSON.stringify(v.steps).includes("own-extra"))).toBe(true);
  });

  it("is refused for someone who can't change the funnel", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "vsl_call", name: "Not yours" }));
    const before = await funnelWorkflows(id);
    const stranger = await t.createUser("stranger@example.com");
    await expect(withUser(t.admin, { sub: stranger }, (tx) => resetFunnelAutomations(tx, { agencyId, subAccountId, userId: stranger }, id))).rejects.toThrow();
    const rows = await t.admin.select({ id: workflows.id, steps: workflows.steps }).from(workflows).where(eq(workflows.subAccountId, subAccountId));
    expect(rows.length).toBeGreaterThan(0);
    expect(await funnelWorkflows(id)).toEqual(before);
  });
});
