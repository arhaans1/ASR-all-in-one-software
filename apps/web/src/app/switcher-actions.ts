"use server";

import { matchAccounts, recordRecentAccount, setAccountPin, switcherPrefs, type SwitcherAccount } from "@asr/core";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, getShellData, requireUser } from "@/lib/session";

/** Most accounts sent to the switcher at once; with more, it searches here as the person types. */
const SWITCHER_LIST_MAX = 1000;

export type SwitcherList = { accounts: SwitcherAccount[]; total: number; pins: string[]; recent: string[] };

/**
 * The account switcher's list (docs/HIERARCHY.md "Account switcher"): the client accounts the person can open (RLS)
 * that match `q`, pinned first, and their pinned and recent ids. Loaded when the switcher opens, not with every page.
 */
export async function switcherAccountsAction(q: string): Promise<DataResult<SwitcherList>> {
  return runDataAction(async () => {
    const { workspaces, prefs } = await getShellData();
    const { pins, recent } = switcherPrefs(prefs);
    const hits = matchAccounts(workspaces.subAccounts, String(q ?? "").slice(0, 100), pins);
    return { accounts: hits.slice(0, SWITCHER_LIST_MAX), total: hits.length, pins, recent };
  });
}

/** Pins or unpins a client account in the switcher (follows the person to every device). */
export async function pinAccountAction(subAccountId: string, pinned: boolean): Promise<DataResult<string[]>> {
  return runDataAction(async () => {
    const user = await requireUser();
    return asUser((tx) => setAccountPin(tx, user.sub, String(subAccountId), pinned === true));
  });
}

/** Remembers the client account just opened, for the switcher's Recent list. */
export async function rememberAccountAction(subAccountId: string): Promise<DataResult<string[]>> {
  return runDataAction(async () => {
    const user = await requireUser();
    return asUser((tx) => recordRecentAccount(tx, user.sub, String(subAccountId)));
  });
}
