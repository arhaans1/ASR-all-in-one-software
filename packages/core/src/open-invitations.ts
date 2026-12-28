import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { ensureInvitedAccount, type OtpChannel } from "./login-otp";

/**
 * People invited to a team before adding someone put them on it at once, who haven't accepted yet
 * (docs/ARCHITECTURE.md "Invitations not accepted yet"): on their team when they sign in, or all together from the super
 * admin's page. Every step can run again: an invitation used up is never looked at twice.
 */

type Service = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Deps = { env?: Record<string, string | undefined>; fetch?: typeof fetch };

const activate = (service: Service, email: string, expired: boolean) =>
  service(async (tx) => Number((await tx.execute<{ n: number }>(sql`select app.activate_open_invitations(${email}, ${expired}) as n`))[0]?.n ?? 0));

/**
 * Before a sign-in code or link: when the email or WhatsApp number typed has an open invitation, its account (made if
 * there's none) goes on the team, so signing in finds it. Never fails the sign-in.
 */
export async function openInvitationsBeforeSignIn(service: Service, channel: OtpChannel, identifier: string, deps: Deps = {}): Promise<void> {
  try {
    const email = await service(async (tx) => (await tx.execute<{ e: string | null }>(sql`select app.open_invitation_email(${channel}, ${identifier}) as e`))[0]?.e ?? null);
    if (!email) return;
    await ensureInvitedAccount(email, deps.env ?? process.env, deps.fetch ?? fetch);
    await activate(service, email, false);
  } catch (error) {
    console.error("open invitation not used at sign-in", error);
  }
}

/** Right after someone signed in with this (confirmed) email. Never fails the sign-in. Whether they joined a team. */
export async function openInvitationsAfterSignIn(service: Service, email: string | null | undefined): Promise<boolean> {
  if (!email) return false;
  try {
    return (await activate(service, email, false)) > 0;
  } catch (error) {
    console.error("open invitation not used after sign-in", error);
    return false;
  }
}

type Row = { email: string; expired: boolean; total: string | number };
const page = (service: Service, expired: boolean, after: string, limit: number) => service((tx) => tx.execute<Row>(sql`select * from app.open_invitation_emails(${expired}, ${after}, ${limit})`));

/** How many people have an open invitation, and how many only links past their 7 days. */
export async function countOpenInvitations(service: Service): Promise<{ open: number; expired: number }> {
  const open = Number((await page(service, false, "", 1))[0]?.total ?? 0);
  const all = Number((await page(service, true, "", 1))[0]?.total ?? 0);
  return { open, expired: all - open };
}

/**
 * Puts everyone with an open invitation on their team, five people at a time, until done or `budgetMs` is up (then
 * `left` says how many are still to do: run it again). Nobody is emailed. Someone who fails is counted and passed over.
 */
export async function activateAllOpenInvitations(service: Service, opts: { expired?: boolean; budgetMs?: number } & Deps = {}): Promise<{ activated: number; failed: number; left: number }> {
  const end = Date.now() + (opts.budgetMs ?? 20_000);
  let activated = 0;
  let failed = 0;
  let after = "";
  for (;;) {
    const rows = await page(service, !!opts.expired, after, 5);
    if (!rows.length) return { activated, failed, left: 0 };
    if (Date.now() >= end) return { activated, failed, left: Number(rows[0]!.total) };
    await Promise.all(
      rows.map(async ({ email }) => {
        try {
          await ensureInvitedAccount(email, opts.env ?? process.env, opts.fetch ?? fetch);
          await activate(service, email, !!opts.expired);
          activated++;
        } catch (error) {
          failed++;
          console.error("open invitation not used", error);
        }
      }),
    );
    after = rows[rows.length - 1]!.email;
  }
}

/** The email of someone an old invitation link already put on its team, for /login; null for any other link. */
export async function usedInvitationEmail(tx: UserTx, token: string): Promise<string | null> {
  return (await tx.execute<{ e: string | null }>(sql`select app.used_invitation_email(${token}) as e`))[0]?.e ?? null;
}
