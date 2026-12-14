import "server-only";
import {
  captureSnapshot,
  deleteSnapshot,
  getAgencyAccess,
  importSharedSnapshot,
  listSnapshots,
  loadSnapshot,
  pushSnapshot,
  refreshSnapshot,
  SNAPSHOT_CATEGORIES,
  shareSnapshot,
  shareTokenFrom,
  snapshotAccounts,
  UserFacingError,
} from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

const CATEGORY_KEYS = SNAPSHOT_CATEGORIES.map((c) => c.key) as [string, ...string[]];

/**
 * Agency templates (GoHighLevel's snapshots; docs/HIERARCHY.md "Templates"): save a client account's setup, load it
 * into another account as drafts, push a newer version to the accounts made from it, and share it by link. Every
 * step runs as the person under RLS; the database functions check "Manage templates" (snapshots.manage).
 */
export function templateTools(tool: ToolFn, ctx: McpCtx) {
  const agency = async (agencyId: string) => {
    if (!(await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId)))) throw new UserFacingError("You're not a member of that agency.");
  };
  const shareLink = (token: string | null) => (token ? `${ctx.origin}/templates/shared/${token}` : null);
  /** One of this agency's templates, or a clear error. */
  const template = async (agencyId: string, id: string) => {
    await agency(agencyId);
    const t = (await ctx.as((tx) => listSnapshots(tx, agencyId))).find((s) => s.id === id);
    if (!t) throw new UserFacingError("No template with that id in this agency (list_templates shows them).");
    return t;
  };
  const shape = (s: Awaited<ReturnType<typeof listSnapshots>>[number]) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    copiedFrom: s.source_name,
    canRefresh: s.source_live,
    counts: s.counts,
    version: s.version,
    refreshedAt: s.refreshed_at,
    accountsWithCopies: s.accounts,
    plansUsingIt: s.plans,
    shareLink: shareLink(s.share_token),
    importedFrom: s.imported_from,
    createdAt: s.created_at,
  });

  tool(
    "list_templates",
    "The agency's templates (saved setups of a client account): what each holds, its version, how many accounts have copies and its share link while sharing is on.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await agency(agency_id);
      return { templates: (await ctx.as((tx) => listSnapshots(tx, agency_id))).map(shape), url: `${ctx.origin}/agency/${agency_id}/templates` };
    },
    { readOnly: true },
  );

  tool(
    "create_template",
    `Save a client account's setup as a template. categories: ${SNAPSHOT_CATEGORIES.map((c) => `${c.key} (${c.label})`).join(", ")}; pages need forms, automations need forms, pipelines and custom fields, funnels need all the others. The calendars and products those items use (and the products those use: paid bookings, order bumps, upsells) and the account's brand kit come along. Needs "Manage templates".`,
    {
      agency_id: z.uuid(),
      source_sub_account_id: z.uuid(),
      name: z.string().min(1).max(80),
      description: z.string().max(500).optional(),
      categories: z.array(z.enum(CATEGORY_KEYS)).min(1),
    },
    async ({ agency_id, source_sub_account_id, name, description, categories }) => {
      await agency(agency_id);
      const id = await ctx.as((tx) => captureSnapshot(tx, agency_id, { name, description, sourceSubAccountId: source_sub_account_id, categories: categories as never }));
      return shape(await template(agency_id, id));
    },
  );

  tool(
    "load_template",
    "Load a template into an existing client account: everything is added as drafts (pages unpublished, automations off) and nothing already in the account is changed or removed. Copied pages and automations point at the account's own calendars and products: the template's are copied in, or the account's own with the same name (a product also with the same price, currency, billing and provider) is used. The brand kit is copied only if the account has none. Ask the user first. Returns what was copied.",
    { agency_id: z.uuid(), template_id: z.uuid(), sub_account_id: z.uuid() },
    async ({ agency_id, template_id, sub_account_id }) => {
      await template(agency_id, template_id);
      return { copied: await ctx.as((tx) => loadSnapshot(tx, template_id, sub_account_id)) };
    },
  );

  tool(
    "refresh_template",
    "Capture a template again from the account it was made from, as its next version (same kinds of items). Accounts with copies change only when it's pushed to them (push_template).",
    { agency_id: z.uuid(), template_id: z.uuid() },
    async ({ agency_id, template_id }) => {
      await template(agency_id, template_id);
      return { version: await ctx.as((tx) => refreshSnapshot(tx, template_id)) };
    },
  );

  tool(
    "list_template_accounts",
    "The client accounts that have copies from a template, with the version each last got.",
    { agency_id: z.uuid(), template_id: z.uuid() },
    async ({ agency_id, template_id }) => {
      await template(agency_id, template_id);
      return (await ctx.as((tx) => snapshotAccounts(tx, template_id))).map((r) => ({ subAccountId: r.sub_account_id, name: r.name, version: r.version, copiedAt: r.copied_at }));
    },
    { readOnly: true },
  );

  tool(
    "push_template",
    "Push a template's current version into client accounts (up to 100): copies nobody changed there are updated, new items are added as drafts, and copies changed in the account, switched-on automations and published funnels are left alone. Calendars and products already in an account are never changed. Nothing is deleted. Ask the user first. One result per account.",
    { agency_id: z.uuid(), template_id: z.uuid(), sub_account_ids: z.array(z.uuid()).min(1).max(100) },
    async ({ agency_id, template_id, sub_account_ids }) => {
      await template(agency_id, template_id);
      return { results: await ctx.as((tx) => pushSnapshot(tx, template_id, { subAccountIds: sub_account_ids })) };
    },
  );

  tool(
    "share_template",
    "Turn a template's share link on (a new link; an old one stops working) or off. Another agency imports a copy from the link, without secrets (webhook secrets, header values, custom values' values).",
    { agency_id: z.uuid(), template_id: z.uuid(), on: z.boolean() },
    async ({ agency_id, template_id, on }) => {
      await template(agency_id, template_id);
      return { shareLink: shareLink(await ctx.as((tx) => shareSnapshot(tx, template_id, on))) };
    },
  );

  tool(
    "import_shared_template",
    "Import a copy of another agency's shared template into this agency's templates, from its share link (or the token in it). Needs \"Manage templates\".",
    { agency_id: z.uuid(), link: z.string().min(1).max(500) },
    async ({ agency_id, link }) => {
      await agency(agency_id);
      const id = await ctx.as((tx) => importSharedSnapshot(tx, shareTokenFrom(link) ?? "", agency_id));
      return shape(await template(agency_id, id));
    },
  );

  tool(
    "delete_template",
    "Delete a template. Accounts made from it keep what they got; plans that load it stop doing so. Ask the user first.",
    { agency_id: z.uuid(), template_id: z.uuid() },
    async ({ agency_id, template_id }) => {
      const t = await template(agency_id, template_id);
      await ctx.as((tx) => deleteSnapshot(tx, template_id));
      return { ok: true, name: t.name };
    },
    { destructive: true },
  );
}
