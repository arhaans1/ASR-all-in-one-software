/**
 * "Send test email" for an email broadcast (docs/CONVERSATIONS.md "Broadcasts"): the saved subject and message (or
 * design) go to the person sending it, or to team members of the account, with "[Test]" before the subject. Merge
 * fields are filled from the contact with the first test address, when the account has one (otherwise contact fields
 * use their fallbacks). Nothing is recorded on the broadcast or in a conversation.
 */
import {
  agencies,
  broadcasts,
  contacts,
  memberships,
  profiles,
  subAccounts,
  type UserTx,
} from "@asr/db";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  buildMergeContext,
  listCustomValues,
  renderTemplate,
} from "./custom-values";
import { clientOrigins, textOnClientDomain } from "./client-origin";
import { listCustomFields } from "./custom-fields";
import { emailDesignSchema, fillDesign, isHtmlDesign, renderEmailText } from "./email-design";
import { deliverEmail, type EmailDeps } from "./email-service";
import { UserFacingError } from "./errors";

/** At most this many addresses per test. */
export const BROADCAST_TEST_MAX = 3;

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** "a@x.com, b@y.com" (commas, semicolons, spaces or new lines) → distinct, lower-case addresses. */
export function parseTestAddresses(input: string): string[] {
  const parts = [
    ...new Set(
      input
        .split(/[\s,;]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (!parts.length)
    throw new UserFacingError("Enter an email address to send the test to.");
  if (parts.length > BROADCAST_TEST_MAX)
    throw new UserFacingError(
      `Send a test to at most ${BROADCAST_TEST_MAX} addresses.`,
    );
  for (const p of parts)
    if (!z.email().safeParse(p).success)
      throw new UserFacingError(`"${p}" isn't an email address.`);
  return parts;
}

/**
 * The sender's own email and the emails of the people they can see on this account's team (the agency's team and
 * the account's own team, as row-level security shows them).
 */
async function teamEmails(
  tx: UserTx,
  agencyId: string,
  subAccountId: string,
  userId: string,
): Promise<Set<string>> {
  const [me] = await tx
    .select({ email: profiles.email })
    .from(profiles)
    .where(eq(profiles.id, userId));
  const rows = await tx
    .selectDistinct({ email: profiles.email })
    .from(memberships)
    .innerJoin(profiles, eq(profiles.id, memberships.userId))
    .where(
      and(
        eq(memberships.agencyId, agencyId),
        eq(memberships.status, "active"),
        or(
          eq(memberships.subAccountId, subAccountId),
          isNull(memberships.subAccountId),
        ),
      ),
    );
  return new Set(
    [me, ...rows].map((r) => (r?.email ?? "").toLowerCase()).filter(Boolean),
  );
}

/**
 * Sends the broadcast's saved email to the given addresses as a test. Read as the signed-in person (row-level
 * security: they must be able to see the broadcast); sent with `run` (the service connection, like the settings
 * page's test email). Only the sender's own address or team members' addresses are allowed, so a test can't be used
 * to email people outside the team.
 */
export async function sendBroadcastTest(
  tx: UserTx,
  run: Run,
  scope: { subAccountId: string; userId: string },
  broadcastId: string,
  to: string,
  deps: EmailDeps = {},
): Promise<{ sent: string[] }> {
  const addresses = parseTestAddresses(to);
  const [b] = await tx
    .select({
      channel: broadcasts.channel,
      subject: broadcasts.subject,
      body: broadcasts.body,
      design: broadcasts.design,
    })
    .from(broadcasts)
    .where(
      and(
        eq(broadcasts.subAccountId, scope.subAccountId),
        eq(broadcasts.id, broadcastId),
      ),
    );
  if (!b) throw new UserFacingError("Broadcast not found.");
  if (b.channel !== "email")
    throw new UserFacingError("Test sends are for email broadcasts.");
  const design = b.design ? emailDesignSchema.safeParse(b.design) : null;
  if (!b.subject?.trim()) throw new UserFacingError("Add a subject first.");
  if (!design?.success && !b.body?.trim())
    throw new UserFacingError("Write the message first.");

  const [account] = await tx
    .select({
      name: subAccounts.name,
      agencyId: subAccounts.agencyId,
      agencyName: agencies.name,
      timezone: subAccounts.timezone,
      phone: subAccounts.businessPhone,
      address: subAccounts.businessAddress,
    })
    .from(subAccounts)
    .innerJoin(agencies, eq(agencies.id, subAccounts.agencyId))
    .where(eq(subAccounts.id, scope.subAccountId));
  if (!account) throw new UserFacingError("Broadcast not found.");
  const allowed = await teamEmails(
    tx,
    account.agencyId,
    scope.subAccountId,
    scope.userId,
  );
  const outside = addresses.filter((a) => !allowed.has(a));
  if (outside.length)
    throw new UserFacingError(
      `Tests go to you or your team only: ${outside.join(", ")} isn't on the team.`,
    );

  // Merge fields: the contact with the first address, when there is one (a team member who is also a contact).
  const [contact] = await tx
    .select({
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      phone: contacts.phone,
      companyName: contacts.companyName,
      customFields: contacts.customFields,
    })
    .from(contacts)
    .where(
      and(
        eq(contacts.subAccountId, scope.subAccountId),
        sql`${contacts.id} = (select o.contact_id from app.contact_owners(${scope.subAccountId}::uuid, '{}', array[${addresses[0]}]::text[]) o)`,
      ),
    )
    .limit(1);
  const ctx = buildMergeContext({
    contact: contact ?? null,
    contactFields: contact
      ? await listCustomFields(tx, scope.subAccountId)
      : [],
    values: await listCustomValues(tx, scope.subAccountId),
    locationName: account.name,
    locationPhone: account.phone,
    locationAddress: account.address,
    agencyName: account.agencyName,
    timeZone: account.timezone,
  });
  // Links as recipients get them: on the client's own working domain (client-origin.ts).
  const origins = await clientOrigins(tx, scope.subAccountId);
  const onDomain = (text: string) =>
    textOnClientDomain(text, origins, scope.subAccountId);
  const fill = (text: string) =>
    onDomain(text.includes("{{") ? renderTemplate(text, ctx) : text);
  const subject = `[Test] ${fill(b.subject)}`.slice(0, 300);
  const filled = design?.success
    ? fillDesign(
        isHtmlDesign(design.data)
          ? { ...design.data, html: onDomain(design.data.html) }
          : design.data,
        fill,
      )
    : undefined;
  const body = filled ? renderEmailText(filled) : fill(b.body ?? "").trimEnd();

  const sent: string[] = [];
  for (const address of addresses) {
    const r = await run((stx) =>
      deliverEmail(
        stx,
        {
          messageId: null,
          subAccountId: scope.subAccountId,
          to: address,
          subject,
          body,
          design: filled,
          test: true,
        },
        deps,
      ),
    );
    if (!r.ok)
      throw new UserFacingError(
        sent.length
          ? `Sent to ${sent.join(", ")}, but not ${address}: ${r.error}`
          : r.error,
      );
    sent.push(address);
  }
  return { sent };
}
