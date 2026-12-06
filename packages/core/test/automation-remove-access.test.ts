import { communityMembers, contacts, courseEnrollments, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMemberByEmail,
  createAgency,
  createCommunity,
  createCourse,
  createSubAccount,
  createWorkflow,
  enrollByEmail,
  runDueWorkflows,
  saveWorkflow,
  setWorkflowStatus,
  workflowProgress,
} from "../src";

// Automation steps "Remove course access" and "Remove community access".
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Yoga Studio" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Remove course / community access", () => {
  it("takes away access the contact had, and skips when they had none", async () => {
    const course = await as((tx) => createCourse(tx, scope(), "30-day yoga"));
    const other = await as((tx) => createCourse(tx, scope(), "Meditation"));
    const community = await as((tx) => createCommunity(tx, scope(), "Members"));
    await as((tx) => enrollByEmail(tx, scope(), course, { email: "priya@example.com", name: "Priya" }));
    await as((tx) => enrollByEmail(tx, scope(), other, { email: "priya@example.com" }));
    await as((tx) => addMemberByEmail(tx, scope(), community, { email: "priya@example.com" }));
    const [c] = await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, "priya@example.com"));

    const wf = await as((tx) => createWorkflow(tx, scope(), "Payment failed"));
    await as((tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "Payment failed",
        trigger: { type: "tag_added", tag: "unpaid" },
        steps: [
          { id: "a", type: "revoke_course", courseId: course },
          { id: "b", type: "revoke_community", communityId: community },
        ],
      }),
    );
    await as((tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const enroll = () => t.admin.execute(sql`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf}, ${c!.id})`);
    const courseStatus = async (id: string) => (await t.admin.select({ s: courseEnrollments.status }).from(courseEnrollments).where(and(eq(courseEnrollments.courseId, id), eq(courseEnrollments.contactId, c!.id))))[0]!.s;
    const memberStatus = async () => (await t.admin.select({ s: communityMembers.status }).from(communityMembers).where(and(eq(communityMembers.communityId, community), eq(communityMembers.contactId, c!.id))))[0]!.s;

    await enroll();
    await runDueWorkflows(run);
    expect([await courseStatus(course), await courseStatus(other), await memberStatus()]).toEqual(["revoked", "active", "removed"]);

    await enroll(); // nothing left to take away: both skipped
    await runDueWorkflows(run);
    const details = (await as((tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail);
    expect(details).toContain("Remove course access: skipped (they didn't have access)");
    expect(details).toContain("Remove community access: skipped (they didn't have access)");
  });
});
