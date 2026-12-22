"use server";

import {
  assignStaff,
  captureSnapshot,
  deleteSnapshot,
  loadSnapshot,
  pushSnapshot,
  refreshSnapshot,
  importSharedSnapshot,
  shareSnapshot,
  shareTokenFrom,
  type PushResult,
  requestUpgrade,
  resolveOnboarding,
  resolveUpgradeRequest,
  setPlanSnapshot,
  setPlanStorageLimit,
  storageLimitBytes,
  copyMembershipPermissions,
  createRole,
  resetSystemRole,
  saveSystemRole,
  createSubAccountRole,
  deleteClientPlan,
  saveClientPlan,
  setAgencyFeature,
  setPlanFeature,
  setSubAccountFeature,
  setSubAccountPlan,
  deleteRole,
  renameRole,
  setAgencySuperadminKey,
  setAgencyWide,
  setContactOwner,
  setMembership,
  setMembershipOverride,
  setRoleDefault,
  setRolePermission,
  saveRole,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireAgency, requireModule, requireSubAccount, assertAgencySection } from "@/lib/session";

/**
 * Permission settings. Every check happens in the database (app.set_membership and friends): who
 * may change whom, no role above your own, no permission you don't hold, super-admin-only keys only
 * once the platform owner switched them on. These actions only sign the person in and refresh.
 */

export async function setMembershipAction(subAccountId: string | null, agencyId: string, membershipId: string, input: { roleId: string; dataScope: "all" | "team" | "assigned"; status: "active" | "suspended" }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    if (subAccountId) await requireSubAccount(subAccountId);
    else await assertAgencySection(agencyId, "team");
    await asUser((tx) => setMembership(tx, membershipId, input));
    revalidatePath(subAccountId ? `/s/${subAccountId}/team` : `/agency/${agencyId}/team`);
    return null;
  });
}

export async function setOverrideAction(subAccountId: string | null, agencyId: string, membershipId: string, key: string, effect: "allow" | "deny" | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    if (subAccountId) await requireSubAccount(subAccountId);
    else await assertAgencySection(agencyId, "team");
    await asUser((tx) => setMembershipOverride(tx, membershipId, key, effect));
    revalidatePath(subAccountId ? `/s/${subAccountId}/team` : `/agency/${agencyId}/team`);
    return null;
  });
}

export async function copyPermissionsAction(subAccountId: string, fromMembershipId: string, toMembershipId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => copyMembershipPermissions(tx, fromMembershipId, toMembershipId));
    revalidatePath(`/s/${subAccountId}/team`);
    return null;
  });
}

export async function createRoleAction(agencyId: string, name: string, cloneFrom: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "roles");
    const id = await asUser((tx) => createRole(tx, agencyId, name, cloneFrom));
    revalidatePath(`/agency/${agencyId}/roles`);
    return id;
  });
}

export async function renameRoleAction(agencyId: string, roleId: string, name: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "roles");
    await asUser((tx) => renameRole(tx, roleId, name));
    revalidatePath(`/agency/${agencyId}/roles`);
    return null;
  });
}

export async function setRolePermissionAction(agencyId: string, roleId: string, key: string, on: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "roles");
    await asUser((tx) => setRolePermission(tx, roleId, key, on));
    revalidatePath(`/agency/${agencyId}/roles`);
    return null;
  });
}

/** Save this agency's version of a system role (the whole set of keys). Returns how many in the agency hold it. */
export async function saveSystemRoleAction(agencyId: string, roleId: string, permissions: string[], dismissNew = false): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "roles");
    const n = await asUser((tx) => saveSystemRole(tx, agencyId, roleId, { permissions, dismissNew }));
    revalidatePath(`/agency/${agencyId}/roles`);
    return n;
  });
}

/** Reset to default: the agency goes back to the built-in keys of a system role. */
export async function resetSystemRoleAction(agencyId: string, roleId: string): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "roles");
    const n = await asUser((tx) => resetSystemRole(tx, agencyId, roleId));
    revalidatePath(`/agency/${agencyId}/roles`);
    return n;
  });
}

export async function deleteRoleAction(agencyId: string, roleId: string, replacementId: string | null = null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "roles");
    await asUser((tx) => deleteRole(tx, roleId, replacementId));
    revalidatePath(`/agency/${agencyId}/roles`);
    return null;
  });
}

/** Agency: copy a client role into every client account (and new ones), or stop adding it to new ones. */
export async function setRoleDefaultAction(agencyId: string, roleId: string, on: boolean, overwrite: boolean): Promise<DataResult<{ created: number; updated: number }>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "roles");
    const r = await asUser((tx) => setRoleDefault(tx, roleId, on, overwrite));
    revalidatePath(`/agency/${agencyId}/roles`);
    return r;
  });
}

// ── A client account's own roles (Team → Roles) ───────────────────────────────────────────

export async function createSubAccountRoleAction(subAccountId: string, input: { name: string; cloneFrom: string; dataScope: "all" | "team" | "assigned" | null }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await requireSubAccount(subAccountId);
    const id = await asUser((tx) => createSubAccountRole(tx, subAccountId, input));
    revalidatePath(`/s/${subAccountId}/team`, "layout");
    return id;
  });
}

/** Save a role's name, records setting and permissions; returns how many people hold it (all of them get the change). */
export async function saveSubAccountRoleAction(subAccountId: string, roleId: string, input: { name: string; dataScope: "all" | "team" | "assigned" | null; permissions: string[] }): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await requireSubAccount(subAccountId);
    const n = await asUser((tx) => saveRole(tx, roleId, input));
    revalidatePath(`/s/${subAccountId}/team`, "layout");
    return n;
  });
}

export async function deleteSubAccountRoleAction(subAccountId: string, roleId: string, replacementId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => deleteRole(tx, roleId, replacementId));
    revalidatePath(`/s/${subAccountId}/team`, "layout");
    return null;
  });
}

export async function setSuperadminKeyAction(agencyId: string, key: string, on: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => setAgencySuperadminKey(tx, agencyId, key, on));
    revalidatePath(`/agency/${agencyId}/roles`);
    return null;
  });
}

export async function setStaffAccessAction(agencyId: string, userId: string, input: { agencyWideRoleId: string | null; assigned: { subAccountId: string; roleId: string | null }[] }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "team");
    await asUser(async (tx) => {
      for (const a of input.assigned) await assignStaff(tx, agencyId, userId, a.subAccountId, a.roleId);
      await setAgencyWide(tx, agencyId, userId, input.agencyWideRoleId);
    });
    revalidatePath(`/agency/${agencyId}/team`);
    return null;
  });
}

export async function setContactOwnerAction(subAccountId: string, contactId: string, userId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "contacts");
    await asUser((tx) => setContactOwner(tx, subAccountId, contactId, userId));
    revalidatePath(`/s/${subAccountId}/contacts/${contactId}`);
    return null;
  });
}

// ── Plans and features ────────────────────────────────────────────────────────────────────
type State = "enabled" | "locked" | "hidden" | null;

export async function setAgencyFeatureAction(agencyId: string, feature: string, state: State): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAgency(agencyId);
    await asUser((tx) => setAgencyFeature(tx, agencyId, feature, state));
    revalidatePath(`/agency/${agencyId}/features`);
    return null;
  });
}

export async function saveClientPlanAction(agencyId: string, planId: string | null, input: { name: string; price: number; interval: "month" | "year" | "one_time" }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "plans");
    const id = await asUser((tx) => saveClientPlan(tx, agencyId, planId, { ...input, currency: "INR" }));
    revalidatePath(`/agency/${agencyId}/features`);
    return id;
  });
}

export async function deleteClientPlanAction(agencyId: string, planId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "plans");
    await asUser((tx) => deleteClientPlan(tx, planId));
    revalidatePath(`/agency/${agencyId}/features`);
    return null;
  });
}

export async function setPlanFeatureAction(agencyId: string, planId: string, feature: string, state: State): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "plans");
    await asUser((tx) => setPlanFeature(tx, planId, feature, state));
    revalidatePath(`/agency/${agencyId}/features`);
    return null;
  });
}

export async function setSubAccountPlanAction(agencyId: string, subAccountId: string, planId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "plans");
    await asUser((tx) => setSubAccountPlan(tx, subAccountId, planId));
    revalidatePath(`/agency/${agencyId}/features`);
    return null;
  });
}

export async function setSubAccountFeatureAction(agencyId: string, subAccountId: string, feature: string, state: State): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "plans");
    await asUser((tx) => setSubAccountFeature(tx, subAccountId, feature, state));
    revalidatePath(`/agency/${agencyId}/features`);
    return null;
  });
}

// ── Onboarding (phase 4) ────────────────────────────────────────────────────────────────────
export async function captureSnapshotAction(agencyId: string, input: { name: string; description?: string; sourceSubAccountId: string; categories: string[] }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "templates");
    const id = await asUser((tx) => captureSnapshot(tx, agencyId, input as never));
    revalidatePath(`/agency/${agencyId}/templates`);
    return id;
  });
}

export async function loadSnapshotAction(agencyId: string, snapshotId: string, subAccountId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "templates");
    await asUser((tx) => loadSnapshot(tx, snapshotId, subAccountId));
    revalidatePath(`/s/${subAccountId}`, "layout");
    return null;
  });
}

/** Turns a template's share link on (a new link) or off (docs/HIERARCHY.md "Share links"). Returns the token. */
export async function shareSnapshotAction(agencyId: string, snapshotId: string, on: boolean): Promise<DataResult<string | null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "templates");
    const token = await asUser((tx) => shareSnapshot(tx, snapshotId, on));
    revalidatePath(`/agency/${agencyId}/templates`);
    return token;
  });
}

/** Imports a copy of another agency's shared template (from its link, or the token itself). Returns the new id. */
export async function importSharedSnapshotAction(agencyId: string, link: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "templates");
    const id = await asUser((tx) => importSharedSnapshot(tx, shareTokenFrom(link) ?? "", agencyId));
    revalidatePath(`/agency/${agencyId}/templates`);
    return id;
  });
}

export async function refreshSnapshotAction(agencyId: string, snapshotId: string): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "templates");
    const version = await asUser((tx) => refreshSnapshot(tx, snapshotId));
    revalidatePath(`/agency/${agencyId}/templates`);
    return version;
  });
}

export async function pushSnapshotAction(agencyId: string, snapshotId: string, subAccountIds: string[]): Promise<DataResult<PushResult[]>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "templates");
    const results = await asUser((tx) => pushSnapshot(tx, snapshotId, { subAccountIds }));
    revalidatePath(`/agency/${agencyId}/templates`);
    for (const r of results) if (!r.error) revalidatePath(`/s/${r.sub_account_id}`, "layout");
    return results;
  });
}

export async function deleteSnapshotAction(agencyId: string, snapshotId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "templates");
    await asUser((tx) => deleteSnapshot(tx, snapshotId));
    revalidatePath(`/agency/${agencyId}/templates`);
    return null;
  });
}

/** The most each client account on this plan can store, in GB (empty: no limit). An account's own limit wins. */
export async function setPlanStorageLimitAction(agencyId: string, planId: string, gb: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "plans");
    await asUser((tx) => setPlanStorageLimit(tx, planId, storageLimitBytes(String(gb).replace(/[,\s]/g, ""))));
    revalidatePath(`/agency/${agencyId}/features`);
    return null;
  });
}

export async function setPlanSnapshotAction(agencyId: string, planId: string, snapshotId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "plans");
    await asUser((tx) => setPlanSnapshot(tx, planId, snapshotId));
    revalidatePath(`/agency/${agencyId}/features`);
    return null;
  });
}

export async function resolveOnboardingAction(agencyId: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "clients");
    await asUser((tx) => resolveOnboarding(tx, id));
    revalidatePath(`/agency/${agencyId}`);
    return null;
  });
}

export async function resolveUpgradeRequestAction(agencyId: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "clients");
    await asUser((tx) => resolveUpgradeRequest(tx, id));
    revalidatePath(`/agency/${agencyId}`);
    return null;
  });
}

export async function requestUpgradeAction(subAccountId: string, feature: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => requestUpgrade(tx, subAccountId, feature));
    revalidatePath(`/s/${subAccountId}/upgrade`);
    return null;
  });
}
