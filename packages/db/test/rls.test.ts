import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser } from "../src/client";
import {
  agencyMailboxCheckers,
  agencyOtpSenders,
  messagingChannels,
  agencyAiLeadChecks,
  formAiCorrections,
  platformAdmins,
  agencyPhoneCheckers,
  forms,
  aiCredentials,
  pageAbTests,
  pageAbVisits,
  pages,
  agencies,
  agencyMembers,
  agencyRoleEdits,
  auditLog,
  contacts,
  opportunities,
  pipelineStages,
  pipelines,
  profiles,
  subAccountMembers,
  subAccountLeadChecks,
  subAccounts,
  contactFiles,
  mediaAssets,
  mediaFolders,
  driveImportJobs,
  driveImportItems,
} from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

let t: TestDb;
const ids = {} as Record<
  "ownerA" | "ownerB" | "clientUser" | "clientAdmin" | "agencyA" | "agencyB" | "subA1" | "subA2" | "subB1",
  string
>;

const as = <T>(userId: string, fn: Parameters<typeof withUser<T>>[2]) =>
  withUser(t.admin, { sub: userId }, fn);

/** Postgres error code from a rejected query (drizzle wraps the driver error in `cause`). */
async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

beforeAll(async () => {
  t = await createTestDb();
  ids.ownerA = await t.createUser("owner-a@example.com");
  ids.ownerB = await t.createUser("owner-b@example.com");
  ids.clientUser = await t.createUser("client-user@example.com");
  ids.clientAdmin = await t.createUser("client-admin@example.com");

  // Agencies are created through app.create_agency, as the signed-in owner.
  ids.agencyA = await as(ids.ownerA, async (tx) => {
    const r = await tx.execute<{ id: string }>(sql`select app.create_agency('Agency A', 'agency-a') as id`);
    return r[0]!.id;
  });
  ids.agencyB = await as(ids.ownerB, async (tx) => {
    const r = await tx.execute<{ id: string }>(sql`select app.create_agency('Agency B', 'agency-b') as id`);
    return r[0]!.id;
  });

  [ids.subA1, ids.subA2] = await as(ids.ownerA, async (tx) => {
    const rows = await tx
      .insert(subAccounts)
      .values([
        { agencyId: ids.agencyA, name: "Client One" },
        { agencyId: ids.agencyA, name: "Client Two" },
      ])
      .returning({ id: subAccounts.id });
    return rows.map((r) => r.id) as [string, string];
  });
  ids.subB1 = await as(ids.ownerB, async (tx) => {
    const [row] = await tx.insert(subAccounts).values({ agencyId: ids.agencyB, name: "B Client" }).returning();
    return row!.id;
  });

  await as(ids.ownerA, async (tx) => {
    await tx.insert(subAccountMembers).values([
      { subAccountId: ids.subA1, agencyId: ids.agencyA, userId: ids.clientUser, role: "user", modules: ["contacts"] },
      { subAccountId: ids.subA1, agencyId: ids.agencyA, userId: ids.clientAdmin, role: "admin" },
    ]);
    await tx.insert(contacts).values([
      { agencyId: ids.agencyA, subAccountId: ids.subA1, firstName: "Asha", email: "asha@example.com" },
      { agencyId: ids.agencyA, subAccountId: ids.subA2, firstName: "Ravi", email: "ravi@example.com" },
    ]);
  });
  await as(ids.ownerB, (tx) =>
    tx.insert(contacts).values({ agencyId: ids.agencyB, subAccountId: ids.subB1, firstName: "Bina" }),
  );
});

afterAll(async () => {
  await t?.cleanup();
});

describe("sign-up", () => {
  it("creates a profile for every new auth user", async () => {
    const rows = await t.admin.select().from(profiles).where(eq(profiles.id, ids.ownerA));
    expect(rows[0]).toMatchObject({ email: "owner-a@example.com", fullName: "owner-a" });
  });

  it("makes the creator the owner of a new agency", async () => {
    const rows = await t.admin.select().from(agencyMembers).where(eq(agencyMembers.agencyId, ids.agencyA));
    expect(rows).toEqual([expect.objectContaining({ userId: ids.ownerA, role: "owner" })]);
  });

  it("rejects bad agency slugs", async () => {
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.create_agency('X', 'Bad Slug!')`)))).toBe(
      "22023",
    );
  });
});

describe("agency isolation", () => {
  it("agencies only see themselves", async () => {
    const seen = await as(ids.ownerA, (tx) => tx.select({ id: agencies.id }).from(agencies));
    expect(seen.map((r) => r.id)).toEqual([ids.agencyA]);
  });

  it("agency staff see every sub-account and contact in their agency, and nothing else", async () => {
    const subs = await as(ids.ownerA, (tx) => tx.select({ id: subAccounts.id }).from(subAccounts));
    expect(subs.map((r) => r.id).sort()).toEqual([ids.subA1, ids.subA2].sort());

    // Team members' own portal contacts (docs/COURSES.md "Team in the portal") aren't part of this.
    const names = await as(ids.ownerA, (tx) => tx.select({ n: contacts.firstName }).from(contacts).where(isNull(contacts.teamUserId)));
    expect(names.map((r) => r.n).sort()).toEqual(["Asha", "Ravi"]);
  });

  it("cannot write into another agency's sub-account", async () => {
    const code = await pgError(
      as(ids.ownerA, (tx) =>
        tx.insert(contacts).values({ agencyId: ids.agencyB, subAccountId: ids.subB1, firstName: "Intruder" }),
      ),
    );
    expect(code).toBe("42501"); // insufficient_privilege (RLS)
  });

  it("cannot update or delete another agency's rows (silently matches nothing)", async () => {
    const updated = await as(ids.ownerA, (tx) =>
      tx.update(contacts).set({ firstName: "Hacked" }).where(eq(contacts.subAccountId, ids.subB1)).returning(),
    );
    expect(updated).toHaveLength(0);
    const [bina] = await t.admin.select().from(contacts).where(eq(contacts.subAccountId, ids.subB1));
    expect(bina!.firstName).toBe("Bina");
  });

  it("agency_id and sub_account_id can never disagree", async () => {
    // Owner of A tries to attach a contact to their own agency but B's sub-account id.
    const code = await pgError(
      t.admin.insert(contacts).values({ agencyId: ids.agencyA, subAccountId: ids.subB1, firstName: "Mismatch" }),
    );
    expect(code).toBe("23503"); // foreign_key_violation
  });

  it("signed-out requests see nothing", async () => {
    const rows = await t.admin.transaction(async (tx) => {
      await tx.execute(sql`set local role anon`);
      return tx.select().from(contacts);
    });
    expect(rows).toHaveLength(0);
  });
});

describe("sub-account users", () => {
  it("see only their own sub-account", async () => {
    const subs = await as(ids.clientUser, (tx) => tx.select({ id: subAccounts.id }).from(subAccounts));
    expect(subs.map((r) => r.id)).toEqual([ids.subA1]);
    const names = await as(ids.clientUser, (tx) => tx.select({ n: contacts.firstName }).from(contacts).where(isNull(contacts.teamUserId)));
    expect(names.map((r) => r.n)).toEqual(["Asha"]);
  });

  it("can see their agency's branding but not its team", async () => {
    const a = await as(ids.clientUser, (tx) => tx.select({ id: agencies.id }).from(agencies));
    expect(a.map((r) => r.id)).toEqual([ids.agencyA]);
    const team = await as(ids.clientUser, (tx) => tx.select().from(agencyMembers));
    expect(team).toHaveLength(0);
  });

  it("only get the modules they were given", async () => {
    // Admin sets up a pipeline; the plain user has "contacts" but not "opportunities".
    const { pipelineId, stageId, contactId } = await as(ids.clientAdmin, async (tx) => {
      const [p] = await tx.insert(pipelines).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Sales" }).returning();
      const [s] = await tx
        .insert(pipelineStages)
        .values({ agencyId: ids.agencyA, subAccountId: ids.subA1, pipelineId: p!.id, name: "New", position: 0 })
        .returning();
      const [c] = await tx.select({ id: contacts.id }).from(contacts).limit(1);
      await tx.insert(opportunities).values({
        agencyId: ids.agencyA,
        subAccountId: ids.subA1,
        pipelineId: p!.id,
        stageId: s!.id,
        contactId: c!.id,
        title: "Deal",
      });
      return { pipelineId: p!.id, stageId: s!.id, contactId: c!.id };
    });

    expect(await as(ids.clientUser, (tx) => tx.select().from(opportunities))).toHaveLength(0);
    expect(await as(ids.clientUser, (tx) => tx.select().from(pipelines))).toHaveLength(0);

    // Grant "opportunities": now they can work deals, but still can't change pipeline structure.
    await as(ids.clientAdmin, (tx) =>
      tx
        .update(subAccountMembers)
        .set({ modules: ["contacts", "opportunities"] })
        .where(eq(subAccountMembers.userId, ids.clientUser)),
    );
    expect(await as(ids.clientUser, (tx) => tx.select().from(opportunities))).toHaveLength(1);
    await as(ids.clientUser, (tx) =>
      tx.insert(opportunities).values({
        agencyId: ids.agencyA,
        subAccountId: ids.subA1,
        pipelineId,
        stageId,
        contactId,
        title: "Second deal",
      }),
    );
    const code = await pgError(
      as(ids.clientUser, (tx) => tx.insert(pipelines).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Mine" })),
    );
    expect(code).toBe("42501");
  });

  it("cannot see the other people's profiles outside their tenant", async () => {
    const seen = await as(ids.clientUser, (tx) => tx.select({ id: profiles.id }).from(profiles));
    const seenIds = seen.map((r) => r.id);
    expect(seenIds).toContain(ids.clientUser);
    expect(seenIds).toContain(ids.ownerA); // their agency's staff
    expect(seenIds).not.toContain(ids.ownerB);
  });
});

describe("audit log", () => {
  it("records who changed what", async () => {
    await as(ids.clientUser, (tx) =>
      tx.update(contacts).set({ phone: "+919999999999" }).where(eq(contacts.firstName, "Asha")),
    );
    const rows = await as(ids.ownerA, (tx) =>
      tx.select().from(auditLog).where(sql`${auditLog.entityType} = 'contacts' and ${auditLog.action} = 'update'`),
    );
    expect(rows).toEqual([
      expect.objectContaining({ actorUserId: ids.clientUser, subAccountId: ids.subA1, metadata: { changed: ["phone"] } }),
    ]);
  });

  it("is hidden from plain sub-account users and from other agencies", async () => {
    expect(await as(ids.clientUser, (tx) => tx.select().from(auditLog))).toHaveLength(0);
    const bSees = await as(ids.ownerB, (tx) => tx.select({ a: auditLog.agencyId }).from(auditLog));
    expect(bSees.every((r) => r.a === ids.agencyB)).toBe(true);
  });

  it("cannot be written or edited by users", async () => {
    const code = await pgError(
      as(ids.ownerA, (tx) => tx.insert(auditLog).values({ agencyId: ids.agencyA, action: "fake", entityType: "x" })),
    );
    expect(code).toBe("42501");
  });
});

describe("agency owners", () => {
  it("cannot remove the last owner", async () => {
    const code = await pgError(
      as(ids.ownerA, (tx) => tx.delete(agencyMembers).where(eq(agencyMembers.userId, ids.ownerA))),
    );
    expect(code).toBe("23514");
  });

  it("can still delete a whole agency (platform action) with everything in it", async () => {
    await t.admin.delete(agencies).where(eq(agencies.id, ids.agencyB));
    const left = await t.admin.select().from(contacts).where(eq(contacts.agencyId, ids.agencyB));
    expect(left).toHaveLength(0);
  });
});

describe("custom field definitions", () => {
  it("module users can read them, only managers can change them, other agencies see nothing", async () => {
    const { customFieldDefinitions } = await import("../src/schema");
    await as(ids.ownerA, (tx) =>
      tx.insert(customFieldDefinitions).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, key: "budget", label: "Budget", type: "number" }),
    );
    // (Every account also has the seeded tracking fields, T4: only people's own fields are counted here.)
    const own = eq(customFieldDefinitions.isSystem, false);
    expect(await as(ids.clientUser, (tx) => tx.select().from(customFieldDefinitions).where(own))).toHaveLength(1);
    const code = await pgError(
      as(ids.clientUser, (tx) =>
        tx.insert(customFieldDefinitions).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, key: "x", label: "X" }),
      ),
    );
    expect(code).toBe("42501");
    await as(ids.clientAdmin, (tx) =>
      tx.insert(customFieldDefinitions).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, key: "city", label: "City" }),
    );
    const seen = await as(ids.ownerB, (tx) => tx.select({ sub: customFieldDefinitions.subAccountId }).from(customFieldDefinitions));
    expect(seen.filter((r) => r.sub === ids.subA1)).toHaveLength(0);
  });
});

describe("custom values and opportunity fields", () => {
  it("custom values: members read, managers write", async () => {
    const { customValues } = await import("../src/schema");
    await as(ids.clientAdmin, (tx) =>
      tx.insert(customValues).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, key: "support_email", name: "Support email", value: "help@clinic.in" }),
    );
    expect(await as(ids.clientUser, (tx) => tx.select().from(customValues))).toHaveLength(1);
    expect(
      await pgError(
        as(ids.clientUser, (tx) =>
          tx.insert(customValues).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, key: "x", name: "X" }),
        ),
      ),
    ).toBe("42501");
  });

  it("opportunity fields need the Opportunities module to read", async () => {
    const { customFieldDefinitions, subAccountMembers: sam } = await import("../src/schema");
    await as(ids.ownerA, (tx) =>
      tx.insert(customFieldDefinitions).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, object: "opportunity", key: "budget", label: "Budget" }),
    );
    await t.admin.update(sam).set({ modules: ["contacts"] }).where(eq(sam.userId, ids.clientUser));
    const seen = await as(ids.clientUser, (tx) => tx.select({ o: customFieldDefinitions.object }).from(customFieldDefinitions));
    expect(seen.every((r) => r.o === "contact")).toBe(true);
  });
});

describe("plans and usage", () => {
  it("owners can't change their own plan; super admins can (via the function)", async () => {
    const code = await pgError(as(ids.ownerA, (tx) => tx.update(agencies).set({ plan: "unlimited" }).where(eq(agencies.id, ids.agencyA))));
    expect(code).toBe("42501");
    // Renaming still works for owners.
    await as(ids.ownerA, (tx) => tx.update(agencies).set({ name: "Agency A Renamed" }).where(eq(agencies.id, ids.agencyA)));
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.set_agency_plan(${ids.agencyA}, 'unlimited')`)))).toBe("42501");
  });

  it("usage is recorded through the function and counted agency-wide", async () => {
    await as(ids.clientAdmin, (tx) => tx.execute(sql`select app.record_usage(${ids.agencyA}, ${ids.subA1}, 'email', 3)`));
    expect(await pgError(as(ids.ownerB ?? ids.clientUser, (tx) => tx.execute(sql`select app.record_usage(${ids.agencyA}, null, 'sms', 1)`)))).toBe("42501");
    const rows = await as(ids.clientAdmin, (tx) =>
      tx.execute<{ u: { sub_accounts: number; contacts: number; metered: Record<string, number> } }>(sql`select app.agency_usage(${ids.agencyA}, now() - interval '1 day') as u`),
    );
    // The client admin only sees one client account, but limits count the whole agency.
    expect(rows[0]!.u.sub_accounts).toBe(2);
    expect(rows[0]!.u.metered).toEqual({ email: 3 });
    const { usageEvents } = await import("../src/schema");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(usageEvents).values({ agencyId: ids.agencyA, meter: "sms" })))).toBe("42501");
  });
});

describe("pages and AI keys", () => {
  const content = { theme: { primaryColor: "#000000", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [] };

  it("pages need the funnels module and stay inside their client account", async () => {
    const [page] = await as(ids.clientAdmin, (tx) =>
      tx.insert(pages).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, title: "Home", slug: "home", content }).returning(),
    );
    // The client "user" only has the contacts module.
    expect(await as(ids.clientUser, (tx) => tx.select().from(pages))).toEqual([]);
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(pages).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, title: "X", slug: "x", content })))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select().from(pages))).toEqual([]);
    expect((await as(ids.ownerA, (tx) => tx.select().from(pages))).map((p) => p.id)).toEqual([page!.id]);
  });

  it("visitors read only published pages, only through the function", async () => {
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const read = () => anon((tx) => tx.execute(sql`select * from app.get_published_page(${ids.subA1}, 'home')`));
    expect(await read()).toHaveLength(0);
    await as(ids.clientAdmin, (tx) =>
      tx.update(pages).set({ publishedContent: content, publishedAt: new Date() }).where(eq(pages.slug, "home")),
    );
    expect(await read()).toHaveLength(1);
    // Tables return nothing to visitors (no policy grants anon any rows).
    expect(await anon((tx) => tx.select().from(pages))).toEqual([]);
    expect(await anon((tx) => tx.select().from(contacts))).toEqual([]);
    // No other app function is callable by visitors.
    const callable = await anon((tx) =>
      tx.execute<{ name: string }>(sql`
        select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app' and has_function_privilege('anon', p.oid, 'execute') order by 1`),
    );
    expect(callable.map((r) => r.name)).toEqual([
      "book_appointment", "book_collective_appointment", "book_team_appointment", "calendar_busy", "calendar_full_days", "calendar_team_busy", "chat_start", "chat_widget", "domain_redirect", "domain_settings", "domain_site_files", "get_certificate", "get_public_booking_menu", "get_public_calendar", "get_public_form",
      "get_published_page", "library_public_file", "library_short_link", "page_ab_running", "page_ab_variant", "page_image_variants", "page_site_chrome", "page_slug_redirect", "portal_route", "public_reviews", "published_page_kind", "published_page_tracking", "published_page_values", "reputation_open", "reputation_rate", "reputation_review_link", "reputation_testimonial", "resolve_api_token", "resolve_app_domain", "resolve_domain", "review_guest_comment", "review_guest_decide",
      "review_guest_open", "save_form_lead", "submit_form", "submit_form", "submit_site_form", "submit_site_form",
    ]);
  });

  it("AI keys: managers write them, nobody reads the encrypted key, page builders fetch it via the function", async () => {
    await as(ids.clientAdmin, (tx) =>
      tx.insert(aiCredentials).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, provider: "anthropic", model: "m", encryptedKey: "sealed", keyHint: "abcd" }),
    );
    expect(await pgError(as(ids.ownerA, (tx) => tx.select().from(aiCredentials)))).toBe("42501");
    const meta = await as(ids.ownerA, (tx) => tx.select({ hint: aiCredentials.keyHint }).from(aiCredentials));
    expect(meta).toEqual([{ hint: "abcd" }]);
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(aiCredentials).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, provider: "openai", model: "m", encryptedKey: "x", keyHint: "x" })))).toBe("42501");
    const viaFn = await as(ids.clientAdmin, (tx) => tx.execute<{ encrypted_key: string }>(sql`select * from app.get_ai_credential(${ids.subA1}, null)`));
    expect(viaFn[0]!.encrypted_key).toBe("sealed");
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(sql`select * from app.get_ai_credential(${ids.subA1}, null)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select * from app.get_ai_credential(${ids.subA1}, null)`)))).toBe("42501");
  });
});

describe("MCP access keys", () => {
  it("only managers create keys (for themselves); hashes are unreadable; resolving checks current access", async () => {
    const { apiTokens } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const resolve = (hash: string) => anon((tx) => tx.execute<{ user_id: string }>(sql`select * from app.resolve_api_token(${hash})`));

    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(apiTokens).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, userId: ids.clientUser, name: "x", tokenHash: "h0" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(apiTokens).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, userId: ids.ownerA, name: "x", tokenHash: "h0" })))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.insert(apiTokens).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, userId: ids.clientAdmin, name: "Claude", tokenHash: "h1" }));
    expect(await pgError(as(ids.ownerA, (tx) => tx.select().from(apiTokens)))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.select({ name: apiTokens.name }).from(apiTokens))).toEqual([{ name: "Claude" }]);
    expect(await as(ids.ownerB, (tx) => tx.select({ name: apiTokens.name }).from(apiTokens))).toEqual([]);

    expect((await resolve("h1")).map((r) => r.user_id)).toEqual([ids.clientAdmin]);
    expect(await resolve("nope")).toHaveLength(0);
    // Demoted to a user without the pages module: the key stops working.
    await t.admin.update(subAccountMembers).set({ role: "user" }).where(eq(subAccountMembers.userId, ids.clientAdmin));
    expect(await resolve("h1")).toHaveLength(0);
    await t.admin.update(subAccountMembers).set({ role: "admin" }).where(eq(subAccountMembers.userId, ids.clientAdmin));
    await as(ids.ownerA, (tx) => tx.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.name, "Claude")));
    expect(await resolve("h1")).toHaveLength(0);
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(apiTokens).set({ tokenHash: "changed" })))).toBe("42501");
  });
});

describe("custom domains", () => {
  it("managers add domains; the home page must belong to the same client; visitors resolve hostnames", async () => {
    const { domains } = await import("../src/schema");
    const [home] = await as(ids.ownerA, (tx) => tx.select({ id: pages.id }).from(pages).where(eq(pages.subAccountId, ids.subA1)));
    const [other] = await as(ids.ownerA, (tx) =>
      tx.insert(pages).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, title: "Other", slug: "other", content: {} }).returning(),
    );
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(domains).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, hostname: "a.example.com" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(domains).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, hostname: "a.example.com", homePageId: other!.id })))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.insert(domains).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, hostname: "a.example.com", homePageId: home!.id }));
    // Hostnames are unique across all agencies and clients.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(domains).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, hostname: "a.example.com" })))).toBe("23505");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(domains).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, hostname: "Bad_Host" })))).toBe("23514");
    expect(await as(ids.ownerB, (tx) => tx.select().from(domains))).toEqual([]);
    const r = await withAnon(t.admin, (tx) => tx.execute<{ sub_account_id: string; home_slug: string }>(sql`select * from app.resolve_domain('A.Example.com')`));
    expect(r[0]).toMatchObject({ sub_account_id: ids.subA1, home_slug: "home", purpose: "site" });
  });

  it("one portal domain per account (docs/COURSES.md \"Portal domain\"); visitors learn a domain's purpose", async () => {
    const { domains } = await import("../src/schema");
    await as(ids.clientAdmin, (tx) => tx.insert(domains).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, hostname: "learn.a.example.com", purpose: "portal" }));
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(domains).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, hostname: "learn2.a.example.com", purpose: "portal" })))).toBe("23505");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(domains).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, hostname: "x.a.example.com", purpose: "blog" })))).toBe("23514");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(domains).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, hostname: "y.a.example.com", purpose: "portal" })))).toBe("42501");
    // Members of the team who can't manage the account see neither kind.
    expect(await as(ids.clientUser, (tx) => tx.select().from(domains))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(domains))).toEqual([]);
    const r = await withAnon(t.admin, (tx) => tx.execute<{ sub_account_id: string; purpose: string }>(sql`select * from app.resolve_domain('learn.a.example.com')`));
    expect(r[0]).toMatchObject({ sub_account_id: ids.subA1, home_slug: null, purpose: "portal" });
    await as(ids.clientAdmin, (tx) => tx.delete(domains).where(eq(domains.hostname, "learn.a.example.com")));
  });
});

describe("site redirects, robots.txt and sitemap", () => {
  it("admins manage a domain's redirects; visitors get the redirect, robots text and published pages only", async () => {
    const { domains, siteRedirects } = await import("../src/schema");
    const [d] = await as(ids.ownerA, (tx) => tx.select({ id: domains.id }).from(domains).where(eq(domains.hostname, "a.example.com")));
    const row = (sub: string, path: string, target = "/home") => ({ agencyId: ids.agencyA, subAccountId: sub, domainId: d!.id, path, target });
    // Plain users can't add redirects; admins can; another client's domain can't be used.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(siteRedirects).values(row(ids.subA1, "/old"))))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(siteRedirects).values(row(ids.subA2, "/old"))))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.insert(siteRedirects).values(row(ids.subA1, "/old")));
    await as(ids.clientAdmin, (tx) => tx.insert(siteRedirects).values({ ...row(ids.subA1, "/promo", "https://shop.example.org/sale?x=1"), permanent: false }));
    // Addresses are stored normalized; bad ones and loose targets are refused by the table.
    for (const path of ["/", "/Old", "/old/", "old", "/a//b", "/a b"]) expect(await pgError(as(ids.ownerA, (tx) => tx.insert(siteRedirects).values(row(ids.subA1, path))))).toBe("23514");
    for (const target of ["//evil.example", "javascript:alert(1)", "https://", "/a b"]) expect(await pgError(as(ids.ownerA, (tx) => tx.insert(siteRedirects).values(row(ids.subA1, "/t", target))))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(siteRedirects).values(row(ids.subA1, "/old"))))).toBe("23505");
    expect(await as(ids.ownerB, (tx) => tx.select().from(siteRedirects))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(siteRedirects))).toEqual([]); // no Pages module
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(siteRedirects))).toHaveLength(2);

    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const redirect = (host: string, path: string) => anon((tx) => tx.execute<{ target: string; permanent: boolean }>(sql`select * from app.domain_redirect(${host}, ${path})`));
    expect(await redirect("A.example.com", "/OLD/")).toEqual([{ target: "/home", permanent: true }]);
    expect(await redirect("a.example.com", "/promo")).toEqual([{ target: "https://shop.example.org/sale?x=1", permanent: false }]);
    expect(await redirect("a.example.com", "/nope")).toEqual([]);
    expect(await redirect("other.example.com", "/old")).toEqual([]);

    // robots.txt: admins only; the sitemap lists published pages of the domain's account.
    expect(await as(ids.clientUser, (tx) => tx.update(domains).set({ robotsTxt: "User-agent: *" }).where(eq(domains.id, d!.id)).returning())).toEqual([]);
    await as(ids.clientAdmin, (tx) => tx.update(domains).set({ robotsTxt: "User-agent: *\nDisallow: /thanks" }).where(eq(domains.id, d!.id)));
    await t.admin.update(pages).set({ publishedContent: {}, publishedAt: new Date("2026-11-01T00:00:00Z") }).where(and(eq(pages.subAccountId, ids.subA1), eq(pages.slug, "home")));
    const files = async () => (await anon((tx) => tx.execute<{ j: { robots: string; home: string | null; pages: { slug: string }[] } }>(sql`select app.domain_site_files('a.example.com') as j`)))[0]!.j;
    const f = await files();
    expect(f.robots).toBe("User-agent: *\nDisallow: /thanks");
    expect(f.home).toBe("home");
    expect(f.pages.map((p) => p.slug)).toContain("home");
    expect(f.pages.map((p) => p.slug)).not.toContain("other");
    expect((await anon((tx) => tx.execute<{ j: unknown }>(sql`select app.domain_site_files('nope.example.com') as j`)))[0]!.j).toBeNull();
    // The 404 page must be one of the same client's pages; only admins set it.
    const [other] = await as(ids.ownerA, (tx) => tx.select({ id: pages.id }).from(pages).where(eq(pages.subAccountId, ids.subA2)));
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(domains).set({ notFoundPageId: other!.id }).where(eq(domains.id, d!.id))))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(domains).set({ faviconUrl: "http://x.example/i.png" }).where(eq(domains.id, d!.id))))).toBe("23514");
    const [home] = await as(ids.ownerA, (tx) => tx.select({ id: pages.id }).from(pages).where(and(eq(pages.subAccountId, ids.subA1), eq(pages.slug, "home"))));
    await as(ids.clientAdmin, (tx) => tx.update(domains).set({ notFoundPageId: home!.id, faviconUrl: "https://cdn.example.com/i.png" }).where(eq(domains.id, d!.id)));
    expect((await anon((tx) => tx.execute<{ j: unknown }>(sql`select app.domain_settings('a.example.com') as j`)))[0]!.j).toEqual({ notFound: "home", favicon: "https://cdn.example.com/i.png" });
    // Hidden from search engines: out of the sitemap.
    await t.admin.update(pages).set({ publishedContent: { seo: { title: "", description: "", noindex: true } } }).where(eq(pages.id, home!.id));
    expect((await files()).pages.map((p) => p.slug)).not.toContain("home");
    expect((await files()).home).toBeNull();
    // Admins remove redirects.
    await as(ids.ownerA, (tx) => tx.delete(siteRedirects).where(eq(siteRedirects.path, "/promo")));
    expect(await as(ids.ownerA, (tx) => tx.select({ path: siteRedirects.path }).from(siteRedirects))).toEqual([{ path: "/old" }]);
  });
});

describe("forms", () => {
  it("visitors submit through the function: contact found or created, tags from settings only, unknown custom fields dropped", async () => {
    const { forms, formSubmissions, customFieldDefinitions, contactNotes } = await import("../src/schema");
    await as(ids.ownerA, (tx) => tx.insert(customFieldDefinitions).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, object: "contact", key: "form_budget", label: "Budget", type: "number" }));
    const [form] = await as(ids.clientAdmin, (tx) =>
      tx.insert(forms).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Enquiry", fields: [{ kind: "custom", customFieldKey: "form_budget" }], settings: { tags: ["web-lead"] } }).returning(),
    );
    expect(await as(ids.clientUser, (tx) => tx.select().from(forms))).toEqual([]);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const pub = await anon((tx) => tx.execute<{ name: string; custom_defs: { key: string }[] }>(sql`select * from app.get_public_form(${form!.id})`));
    expect(pub[0]).toMatchObject({ name: "Enquiry", custom_defs: [{ key: "form_budget" }] });

    const submit = (contact: object, custom: object = {}) =>
      anon((tx) => tx.execute<{ id: string }>(sql`select app.submit_form(${form!.id}, ${JSON.stringify(contact)}::jsonb, ${JSON.stringify(custom)}::jsonb, ${JSON.stringify([{ label: "Budget", value: "5000" }])}::jsonb, '{}'::jsonb) as id`));
    // Existing contact (Asha) matched by email, case-insensitively.
    const [r1] = await submit({ email: "ASHA@example.com", phone: "+91 90000 00001" }, { form_budget: 5000, injected: "x" });
    const [asha] = await t.admin.select().from(contacts).where(eq(contacts.email, "asha@example.com"));
    expect(r1!.id).toBe(asha!.id);
    expect(asha).toMatchObject({ phone: "+91 90000 00001", tags: expect.arrayContaining(["web-lead"]), customFields: expect.objectContaining({ form_budget: 5000 }) });
    expect(asha!.customFields).not.toHaveProperty("injected");
    // New contact created.
    const [r2] = await submit({ first_name: "Neha", email: "neha@example.com" });
    const [neha] = await t.admin.select().from(contacts).where(eq(contacts.id, r2!.id));
    expect(neha).toMatchObject({ subAccountId: ids.subA1, firstName: "Neha", source: "Form: Enquiry" });
    expect((await t.admin.select().from(contactNotes).where(eq(contactNotes.contactId, neha!.id)))[0]!.body).toContain("Budget: 5000");
    expect(await as(ids.clientAdmin, (tx) => tx.select({ id: formSubmissions.id }).from(formSubmissions))).toHaveLength(2);
    expect(await as(ids.ownerB, (tx) => tx.select().from(formSubmissions))).toEqual([]);
    // Visitors can't write submissions or contacts directly.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(formSubmissions).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, formId: form!.id })))).toBe("42501");
    // Paused forms stop accepting submissions.
    await as(ids.clientAdmin, (tx) => tx.update(forms).set({ status: "paused" }).where(eq(forms.id, form!.id)));
    expect(await pgError(submit({ email: "x@example.com" }))).toBe("P0002");
  });
});

describe("calendars", () => {
  it("visitors book through the function; overlaps (with buffer) and bad windows are rejected; busy times carry no names", async () => {
    const { calendars, appointments } = await import("../src/schema");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(calendars).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "X" })))).toBe("42501");
    const [cal] = await as(ids.clientAdmin, (tx) =>
      tx.insert(calendars).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Consult", durationMinutes: 30, bufferMinutes: 15, minNoticeMinutes: 60, tags: ["booked"] }).returning(),
    );
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const book = (startsAt: Date, contact: object = { email: "visitor@example.com", first_name: "Vee" }) =>
      anon((tx) => tx.execute<{ id: string }>(sql`select app.book_appointment(${cal!.id}, ${startsAt.toISOString()}::timestamptz, ${JSON.stringify(contact)}::jsonb, 'hi') as id`));
    const tomorrow10 = new Date(Date.now() + 86_400_000);
    tomorrow10.setUTCHours(10, 0, 0, 0);
    await book(tomorrow10);
    expect(await pgError(book(new Date(tomorrow10.getTime() + 15 * 60_000)))).toBe("23P01"); // overlaps
    expect(await pgError(book(new Date(tomorrow10.getTime() + 40 * 60_000)))).toBe("23P01"); // inside 15-min buffer
    await book(new Date(tomorrow10.getTime() + 45 * 60_000), { phone: "+91 90000 11111" });
    expect(await pgError(book(new Date(Date.now() + 10 * 60_000)))).toBe("22023"); // under the notice period
    expect(await pgError(book(new Date(Date.now() + 90 * 86_400_000)))).toBe("22023"); // beyond the window
    expect(await pgError(book(new Date(tomorrow10.getTime() + 4 * 3_600_000), {}))).toBe("22023"); // no contact details

    const busy = await anon((tx) => tx.execute(sql`select * from app.calendar_busy(${cal!.id}, now(), now() + interval '7 days')`));
    expect(busy).toHaveLength(2);
    expect(Object.keys(busy[0]!)).toEqual(["starts_at", "ends_at"]);
    const [visitor] = await t.admin.select().from(contacts).where(eq(contacts.email, "visitor@example.com"));
    expect(visitor!.tags).toEqual(["booked"]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(appointments))).toEqual([]);
    expect((await as(ids.clientAdmin, (tx) => tx.select().from(appointments))).length).toBe(2);
    // The database itself blocks overlapping bookings made by the team, too.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(appointments).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, calendarId: cal!.id, startsAt: tomorrow10, endsAt: new Date(tomorrow10.getTime() + 600_000) })))).toBe("23P01");
  });

  it("teams (team data scope): managers set them up, only with people who work in the account", async () => {
    const { teams, teamMembers } = await import("../src/schema");
    // A client user without "change the team" can't add a team; the account admin can.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(teams).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Nope" })))).toBe("42501");
    const [team] = await as(ids.clientAdmin, (tx) => tx.insert(teams).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Sales" }).returning());
    const member = (userId: string) => ({ teamId: team!.id, agencyId: ids.agencyA, subAccountId: ids.subA1, userId });
    await as(ids.clientAdmin, (tx) => tx.insert(teamMembers).values([member(ids.clientUser), member(ids.ownerA)]));
    // Someone from another agency can't be put on the team.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(teamMembers).values(member(ids.ownerB))))).toBe("42501");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(teamMembers).values(member(ids.clientAdmin))))).toBe("42501");
    // The other agency sees none of it.
    expect(await as(ids.ownerB, (tx) => tx.select().from(teams))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(teamMembers))).toEqual([]);
    // Members see their own team rows; deleting the team removes its members.
    expect((await as(ids.clientUser, (tx) => tx.select().from(teamMembers).where(eq(teamMembers.userId, ids.clientUser)))).length).toBe(1);
    await as(ids.clientAdmin, (tx) => tx.delete(teams).where(eq(teams.id, team!.id)));
    expect(await t.admin.select().from(teamMembers).where(eq(teamMembers.teamId, team!.id))).toEqual([]);
  });

  it("workflow folders: readable with the automations module, written by account admins, never across accounts", async () => {
    const { workflowFolders, workflows } = await import("../src/schema");
    // The client user has only "contacts": no folders for them, and they can't add one.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(workflowFolders).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Nope" })))).toBe("42501");
    const [top] = await as(ids.clientAdmin, (tx) => tx.insert(workflowFolders).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Clients" }).returning());
    const [sub] = await as(ids.clientAdmin, (tx) => tx.insert(workflowFolders).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, parentId: top!.id, name: "Onboarding" }).returning());
    expect(await as(ids.clientUser, (tx) => tx.select().from(workflowFolders))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(workflowFolders))).toEqual([]);
    expect((await as(ids.ownerA, (tx) => tx.select().from(workflowFolders))).map((f) => f.name).sort()).toEqual(["Clients", "Onboarding"]);
    // Not inside itself (or its own subfolder), and never under another account's folder.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(workflowFolders).set({ parentId: sub!.id }).where(eq(workflowFolders.id, top!.id))))).toBe("22023");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(workflowFolders).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, parentId: top!.id, name: "Elsewhere" })))).toBe("23503");
    // A workflow's folder name follows its folder; a folder with automations in it can't simply be deleted.
    const [wf] = await as(ids.clientAdmin, (tx) => tx.insert(workflows).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Folder check", folderId: sub!.id }).returning());
    expect(wf!.folder).toBe("Onboarding");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(workflowFolders).where(eq(workflowFolders.id, sub!.id))))).toBe("23503");
    await t.admin.delete(workflows).where(eq(workflows.id, wf!.id));
    await t.admin.delete(workflowFolders).where(eq(workflowFolders.id, sub!.id));
    await t.admin.delete(workflowFolders).where(eq(workflowFolders.id, top!.id));
  });

  it("booking page brand: the client's own logo and brand colour, never the agency's logo", async () => {
    const { calendars } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const [cal] = await t.admin.insert(calendars).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Brand check" }).returning();
    const brand = async () =>
      (await anon((tx) => tx.execute<{ branding: Record<string, string> }>(sql`select branding from app.get_public_calendar(${cal!.id})`)))[0]!.branding;
    await t.admin.execute(sql`update agencies set branding = coalesce(branding, '{}') || '{"logoUrl": "https://agency.example/logo.png", "primaryColor": "#111111"}' where id = ${ids.agencyA}`);
    expect(await brand()).toMatchObject({ primaryColor: "#111111" });
    expect((await brand()).logoUrl).toBeUndefined();
    await t.admin.execute(sql`insert into tax_profiles (agency_id, sub_account_id, invoice_prefix, logo_url) values (${ids.agencyA}, ${ids.subA1}, 'TST', 'https://client.example/logo.png')
      on conflict (sub_account_id) do update set logo_url = excluded.logo_url`);
    await t.admin.execute(sql`insert into brand_kits (agency_id, sub_account_id, colors) values (${ids.agencyA}, ${ids.subA1}, array['#0f766e'])
      on conflict (sub_account_id) do update set colors = excluded.colors`);
    expect(await brand()).toMatchObject({ logoUrl: "https://client.example/logo.png", primaryColor: "#0f766e" });
    await t.admin.execute(sql`delete from calendars where id = ${cal!.id}`);
    await t.admin.execute(sql`delete from tax_profiles where sub_account_id = ${ids.subA1}`);
    await t.admin.execute(sql`delete from brand_kits where sub_account_id = ${ids.subA1}`);
  });

  it("round-robin teams: managers set them (only people on the client's or agency's team), visitors book through the function", async () => {
    const { calendars, calendarMembers, appointments } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const [cal] = await as(ids.clientAdmin, (tx) =>
      tx.insert(calendars).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Team consult", kind: "round_robin", minNoticeMinutes: 0 }).returning(),
    );
    const member = (userId: string) => ({ agencyId: ids.agencyA, subAccountId: ids.subA1, calendarId: cal!.id, userId });
    // Client users (no manage rights) can't add members; nobody can add a person from another agency.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(calendarMembers).values(member(ids.clientUser))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(calendarMembers).values(member(ids.ownerB))))).toBe("42501");
    const [m] = await as(ids.clientAdmin, (tx) => tx.insert(calendarMembers).values(member(ids.ownerA)).returning());
    await as(ids.clientAdmin, (tx) => tx.insert(calendarMembers).values(member(ids.clientAdmin)));
    expect(await as(ids.ownerB, (tx) => tx.select().from(calendarMembers))).toEqual([]);
    expect(await anon((tx) => tx.select().from(calendarMembers))).toEqual([]);

    // Visitors see opaque member ids and book through the function; the pick itself isn't callable.
    const pub = await anon((tx) => tx.execute<{ kind: string; members: { id: string }[] }>(sql`select kind, members from app.get_public_calendar(${cal!.id})`));
    expect(pub[0]!.kind).toBe("round_robin");
    expect(pub[0]!.members).toHaveLength(2);
    expect(pub[0]!.members.map((x) => x.id)).toContain(m!.id);
    expect(JSON.stringify(pub[0]!.members)).not.toContain(ids.ownerA);
    const at = new Date(Date.now() + 2 * 86_400_000);
    at.setUTCHours(10, 0, 0, 0);
    expect(await pgError(anon((tx) => tx.execute(sql`select app.pick_calendar_member(${cal!.id}, now(), now(), '{}', null, null)`)))).toBe("42501");
    // (The anon role can't read calendar_members, so the app passes the ids it got from get_public_calendar.)
    const ids2 = pub[0]!.members.map((x) => x.id);
    const book2 = (who: string) =>
      anon((tx) => tx.execute(sql`select app.book_team_appointment(${cal!.id}, ${at.toISOString()}::timestamptz, ${JSON.stringify({ email: who })}::jsonb, '', array[${sql.join(ids2.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[])`));
    await book2("one@example.com");
    await book2("two@example.com"); // the second member takes the same time
    expect(await pgError(book2("three@example.com"))).toBe("23P01");
    const booked = await t.admin.select().from(appointments).where(eq(appointments.calendarId, cal!.id));
    expect(new Set(booked.map((b) => b.assignedUserId)).size).toBe(2);
    const busy = await anon((tx) => tx.execute(sql`select * from app.calendar_team_busy(${cal!.id}, now(), now() + interval '7 days')`));
    expect(Object.keys(busy[0]!)).toEqual(["member_id", "starts_at", "ends_at"]);
  });

  it("a person's own calendar connection: only they see it, never the tokens; the server reads tokens through functions", async () => {
    const { userCalendarConnections } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const row = (userId: string) => ({ userId, provider: "google", accountEmail: "me@gmail.com", encryptedRefreshToken: "sealed-r", encryptedAccessToken: "sealed-a" });
    await as(ids.clientAdmin, (tx) => tx.insert(userCalendarConnections).values(row(ids.clientAdmin)));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(userCalendarConnections).values(row(ids.ownerA))))).toBe("42501"); // not for someone else
    const mine = await as(ids.clientAdmin, (tx) => tx.select({ email: userCalendarConnections.accountEmail }).from(userCalendarConnections));
    expect(mine).toEqual([{ email: "me@gmail.com" }]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.select().from(userCalendarConnections)))).toBe("42501"); // token columns
    expect(await as(ids.ownerA, (tx) => tx.select({ email: userCalendarConnections.accountEmail }).from(userCalendarConnections))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select({ email: userCalendarConnections.accountEmail }).from(userCalendarConnections)))).toBe("42501");
    for (const q of [
      sql`select * from app.get_user_calendar_connection(${ids.clientAdmin})`,
      sql`select * from app.calendar_host_connections(gen_random_uuid())`,
      sql`select app.set_appointment_sync(gen_random_uuid(), 'e', null, 'https://meet.google.com/x')`,
    ]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
    }
    const viaFn = await service((tx) => tx.execute<{ encrypted_refresh_token: string }>(sql`select * from app.get_user_calendar_connection(${ids.clientAdmin})`));
    expect(viaFn[0]!.encrypted_refresh_token).toBe("sealed-r");
  });

  it("a person's push devices are theirs alone; saving goes through app.push_subscribe, sending only through the server", async () => {
    const { pushSubscriptions } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const keys = { p256dh: "B" + "a".repeat(86), auth: "c".repeat(22) };
    const endpoint = "https://fcm.googleapis.com/fcm/send/rls-test";
    // Not by writing rows directly: only the function, which takes the signed-in person.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(pushSubscriptions).values({ userId: ids.clientAdmin, endpoint, ...keys })))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.execute(sql`select app.push_subscribe(${endpoint}, ${keys.p256dh}, ${keys.auth}, 'Phone')`));
    expect(await as(ids.clientAdmin, (tx) => tx.select({ label: pushSubscriptions.label }).from(pushSubscriptions))).toEqual([{ label: "Phone" }]);
    expect(await as(ids.ownerA, (tx) => tx.select().from(pushSubscriptions))).toEqual([]);
    expect(await as(ids.ownerA, (tx) => tx.delete(pushSubscriptions).returning())).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(pushSubscriptions).set({ userId: ids.ownerA })))).toBe("42501");
    expect(await pgError(anon((tx) => tx.select().from(pushSubscriptions)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.push_subscribe(${endpoint}, ${keys.p256dh}, ${keys.auth}, 'x')`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.push_subscribe('https://evil.test/x', ${keys.p256dh}, ${keys.auth}, 'x')`)))).toBe("22023");
    for (const q of [sql`select * from app.push_due(10)`, sql`select app.push_sent(${endpoint}, true, false)`, sql`select * from public.push_state`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
    }
    expect(await as(ids.clientAdmin, (tx) => tx.delete(pushSubscriptions).returning({ id: pushSubscriptions.id }))).toHaveLength(1);
  });

  it("a person's phones with the app are theirs alone; saving goes through app.device_push_register, sending only through the server", async () => {
    const { devicePushTokens } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const token = "ab".repeat(32);
    const register = (platform: string, tok: string, device = "phone-1") => sql`select app.device_push_register(${platform}, ${tok}, ${device}, '1.0', null) as id`;
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(devicePushTokens).values({ userId: ids.clientAdmin, platform: "ios", pushProvider: "apns", token })))).toBe("42501");
    const [mine] = await as(ids.clientAdmin, (tx) => tx.execute<{ id: string }>(register("ios", token)));
    expect(await as(ids.clientAdmin, (tx) => tx.select({ id: devicePushTokens.id, provider: devicePushTokens.pushProvider }).from(devicePushTokens))).toEqual([{ id: mine!.id, provider: "apns" }]);
    expect(await as(ids.ownerA, (tx) => tx.select().from(devicePushTokens))).toEqual([]);
    expect(await as(ids.ownerA, (tx) => tx.delete(devicePushTokens).returning())).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(devicePushTokens).set({ userId: ids.ownerA })))).toBe("42501");
    expect(await pgError(anon((tx) => tx.select().from(devicePushTokens)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(register("ios", token))))).toBe("42501");
    for (const [platform, tok] of [["ios", "not-hex"], ["ios", ""], ["android", "a b".repeat(20)], ["web", token]] as const) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(register(platform, tok))))).toBe("22023");
    }
    const withCalls = sql`select app.device_push_register('ios', ${token}, 'phone-1', '1.1', ${"ef".repeat(32)}, 1) as id`;
    expect((await as(ids.clientAdmin, (tx) => tx.execute<{ id: string }>(withCalls)))[0]!.id).toBe(mine!.id);
    expect(await pgError(anon((tx) => tx.execute(withCalls)))).toBe("42501");
    // "I answered on this phone" marks only the person's own phone.
    const callDone = sql`select app.device_call_done('phone-1', ${mine!.id}::uuid)`;
    const done = async () => (await t.admin.select({ done: devicePushTokens.callDone }).from(devicePushTokens).where(eq(devicePushTokens.id, mine!.id)))[0]!.done;
    await as(ids.ownerA, (tx) => tx.execute(callDone));
    expect(await done()).toBeNull();
    await as(ids.clientAdmin, (tx) => tx.execute(callDone));
    expect(await done()).toBe(mine!.id);
    expect(await pgError(anon((tx) => tx.execute(callDone)))).toBe("42501");
    // Someone else naming the same device id can't remove this one.
    await as(ids.ownerA, (tx) => tx.execute(register("ios", "cd".repeat(32))));
    expect(await as(ids.clientAdmin, (tx) => tx.select({ id: devicePushTokens.id }).from(devicePushTokens))).toHaveLength(1);
    for (const q of [
      sql`select app.native_push_sent(${mine!.id}::uuid, true, false, true)`,
      sql`select app.native_voip_sent(${mine!.id}::uuid, ${token}, false, true)`,
      sql`select app.push_targets(${ids.clientAdmin}::uuid)`,
      sql`select app.has_push_target(${ids.clientAdmin}::uuid)`,
      sql`select app.app_review_account_ok('x@example.com')`,
    ]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
    }
    expect(await as(ids.clientAdmin, (tx) => tx.delete(devicePushTokens).returning({ id: devicePushTokens.id }))).toHaveLength(1);
  });

  it("a person's Zoom connection is theirs alone; meeting details are written only by the server", async () => {
    const { userMeetingConnections } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const row = (userId: string) => ({ userId, provider: "zoom", externalAccountId: "ca_1", externalUserId: `asr-${userId}` });
    await as(ids.clientAdmin, (tx) => tx.insert(userMeetingConnections).values(row(ids.clientAdmin)));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(userMeetingConnections).values(row(ids.ownerA))))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.select().from(userMeetingConnections))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(userMeetingConnections)))).toBe("42501");
    for (const q of [
      sql`select * from app.get_user_meeting_connection(${ids.clientAdmin}, 'zoom')`,
      sql`select app.set_appointment_meeting(gen_random_uuid(), 'zoom', '1', 'https://zoom.us/j/1', null)`,
      sql`select * from app.calendar_zoom_hosts(gen_random_uuid())`,
    ]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
    }
  });

  it("a person's Google Calendar connected through Composio is theirs alone; only the server lists calendar hosts' connections", async () => {
    const { userMeetingConnections } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const row = (userId: string) => ({ userId, provider: "google_calendar", externalAccountId: "ca_g", externalUserId: `asr-${userId}`, accountEmail: "me@gmail.com" });
    await as(ids.clientAdmin, (tx) => tx.insert(userMeetingConnections).values(row(ids.clientAdmin)));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(userMeetingConnections).values(row(ids.ownerA))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(userMeetingConnections).values({ ...row(ids.clientAdmin), provider: "dropbox" })))).toBe("23514");
    expect(await as(ids.ownerA, (tx) => tx.select().from(userMeetingConnections).where(eq(userMeetingConnections.provider, "google_calendar")))).toEqual([]);
    const q = sql`select * from app.calendar_google_composio_hosts(gen_random_uuid())`;
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
    expect(await service((tx) => tx.execute(q))).toHaveLength(0);
    await as(ids.clientAdmin, (tx) => tx.delete(userMeetingConnections).where(eq(userMeetingConnections.provider, "google_calendar")));
  });

  it("trigger links: managers create them, the team reads clicks, only the server records clicks", async () => {
    const { triggerLinks, triggerLinkClicks } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const link = { agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Book", slug: "book-rls", destinationUrl: "https://example.com/book" };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(triggerLinks).values(link)))).toBe("42501"); // no automations module
    const [l] = await as(ids.clientAdmin, (tx) => tx.insert(triggerLinks).values(link).returning());
    expect(await as(ids.ownerB, (tx) => tx.select().from(triggerLinks))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(triggerLinks))).toEqual([]);
    expect(await anon((tx) => tx.select().from(triggerLinks))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(triggerLinkClicks).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, linkId: l!.id })))).toBe("42501");
    for (const q of [sql`select app.trigger_link_click(${l!.id}, null)`, sql`select * from app.trigger_links_for(${ids.subA1})`, sql`select app.run_date_triggers()`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
    }
    const [r] = await service((tx) => tx.execute<{ url: string }>(sql`select app.trigger_link_click(${l!.id}, null) as url`));
    expect(r!.url).toBe("https://example.com/book");
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(triggerLinkClicks))).toHaveLength(1);
  });

  it("automation branch checks run only on the server", async () => {
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const q = sql`select app.workflow_check(gen_random_uuid(), 'has_email', '', '', '')`;
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
  });

  it("booking messages and the visitor's cancel / reschedule run only on the server (after the app checks the signed link)", async () => {
    const { appointments } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const [appt] = await t.admin.select().from(appointments).limit(1);
    for (const q of [
      sql`select * from app.appointment_due_reminders(10)`,
      sql`select * from app.public_appointment(${appt!.id})`,
      sql`select app.cancel_appointment_public(${appt!.id})`,
      sql`select app.reschedule_appointment_public(${appt!.id}, now() + interval '3 days')`,
      sql`select app.appointment_queue_message(${appt!.id}, 'email', 's', 'b', null)`,
      sql`select app.appointment_mark_reminder(${appt!.id}, 'confirmation')`,
      sql`select * from app.appointment_messages_due(10, null)`,
      sql`select app.appointment_claim_message(${appt!.id}, 'confirmation')`,
      sql`select app.appointment_set_origin(${appt!.id}, 'https://evil.test')`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    }
    // Only an http(s) origin is kept, and only the first one.
    await service((tx) => tx.execute(sql`select app.appointment_set_origin(${appt!.id}, 'javascript:alert(1)')`));
    await service((tx) => tx.execute(sql`select app.appointment_set_origin(${appt!.id}, 'https://book.test')`));
    await service((tx) => tx.execute(sql`select app.appointment_set_origin(${appt!.id}, 'https://other.test')`));
    const [after] = await t.admin.select({ origin: appointments.origin }).from(appointments).where(eq(appointments.id, appt!.id));
    expect(after!.origin).toBe("https://book.test");
  });
});

describe("payments", () => {
  it("orders are created and confirmed only through the functions; paid is idempotent and tags the customer", async () => {
    const { paymentAccounts, products, orders } = await import("../src/schema");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(products).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "X", amount: 1000 })))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.insert(paymentAccounts).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, provider: "razorpay", publicKey: "rzp_test_x", encryptedSecret: "sealed", encryptedWebhookSecret: "wh", keyHint: "abcd" }));
    expect(await pgError(as(ids.ownerA, (tx) => tx.select().from(paymentAccounts)))).toBe("42501");
    const [product] = await as(ids.clientAdmin, (tx) => tx.insert(products).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Whitening", amount: 499900, tags: ["whitening"] }).returning());
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    // Visitors can't read payment keys or confirm orders themselves.
    expect(await pgError(anon((tx) => tx.execute(sql`select * from app.get_checkout(${product!.id})`)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.mark_order_paid(${ids.subA1}, 'razorpay', 'x', 'y')`)))).toBe("42501");
    for (const role of ["anon", "authenticated"]) {
      const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, 'app.complete_free_order(uuid)', 'execute') as ok`);
      expect(r[0]!.ok).toBe(false);
    }
    const co = await service((tx) => tx.execute<{ encrypted_secret: string; amount: number }>(sql`select * from app.get_checkout(${product!.id})`));
    expect(co[0]).toMatchObject({ encrypted_secret: "sealed", amount: 499900 });

    const orderId = "6f1d1b8e-1111-4c4c-9a9a-000000000001";
    await service((tx) => tx.execute(sql`select app.create_order(${orderId}, ${product!.id}, 'plink_1', ${JSON.stringify({ name: "Kiran Rao", email: "KIRAN@example.com" })}::jsonb)`));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(orders).set({ status: "paid" })))).toBe("42501");
    const mark = () => service((tx) => tx.execute<{ id: string }>(sql`select app.mark_order_paid(${ids.subA1}, 'razorpay', 'plink_1', 'pay_1') as id`));
    expect((await mark())[0]!.id).toBe(orderId);
    expect((await mark())[0]!.id).toBe(orderId); // webhook retries are harmless
    const [order] = await as(ids.clientAdmin, (tx) => tx.select().from(orders));
    expect(order).toMatchObject({ status: "paid", providerPaymentId: "pay_1", amount: 499900 });
    const [kiran] = await t.admin.select().from(contacts).where(eq(contacts.id, order!.contactId!));
    expect(kiran).toMatchObject({ firstName: "Kiran", lastName: "Rao", email: "kiran@example.com" });
    expect(kiran!.tags.sort()).toEqual(["customer", "whitening"]);
    // Another tenant's reference doesn't match.
    expect((await service((tx) => tx.execute<{ id: string | null }>(sql`select app.mark_order_paid(${ids.subB1}, 'razorpay', 'plink_1', 'pay_1') as id`)))[0]!.id).toBeNull();
    expect(await as(ids.ownerB, (tx) => tx.select().from(orders))).toEqual([]);
  });

  it("coupons: payments users read them, people who manage payments write them; pricing is server-only", async () => {
    const { coupons, products } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const row = { agencyId: ids.agencyA, subAccountId: ids.subA1, code: "LAUNCH20", kind: "percent", value: 20 };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(coupons).values(row)))).toBe("42501"); // no payments module
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(coupons).values(row)))).toBe("42501");
    const [c] = await as(ids.clientAdmin, (tx) => tx.insert(coupons).values(row).returning());
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(coupons).values({ ...row, code: "launch20" })))).toBe("23505"); // codes are case-insensitive
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(coupons).values({ ...row, code: "BAD", kind: "fixed", value: 500 })))).toBe("23514"); // a fixed amount needs a currency
    expect(await as(ids.clientUser, (tx) => tx.select().from(coupons))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(coupons))).toEqual([]);
    expect(await as(ids.ownerA, (tx) => tx.select({ id: coupons.id }).from(coupons))).toEqual([{ id: c!.id }]);
    expect(await pgError(anon((tx) => tx.select().from(coupons)))).toBe("42501");
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'coupons' and entity_id = ${c!.id}`);
    expect(audited[0]!.n).toBe(1);

    const [main] = await as(ids.clientAdmin, (tx) => tx.select().from(products).where(eq(products.subAccountId, ids.subA1)));
    const [theirs] = await t.admin.insert(products).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, name: "Other account", amount: 1000 }).returning();
    // An order bump must be one of the same account's products (not even the same agency's other account).
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(products).set({ bumpProductId: theirs!.id }).where(eq(products.id, main!.id))))).toBe("22023");
    for (const q of [
      sql`select * from app.get_checkout_extras(${main!.id})`,
      sql`select * from app.price_checkout(${main!.id}, true, 'LAUNCH20')`,
      sql`select app.create_checkout_order(gen_random_uuid(), ${main!.id}, 'plink_c', '{}'::jsonb, false, null, 1)`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    }
    const [price] = await service((tx) => tx.execute<{ amount: number; discount: number }>(sql`select * from app.price_checkout(${main!.id}, false, 'launch20')`));
    expect(price).toMatchObject({ discount: 99980, amount: 399920 });
  });

  it("upsells and downsells: same-account one-time products only; offer orders are written by the server alone", async () => {
    const { products, orders } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const [main] = await as(ids.clientAdmin, (tx) => tx.insert(products).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Offer main", amount: 1900 }).returning());
    const [up] = await as(ids.clientAdmin, (tx) => tx.insert(products).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Offer up", amount: 99900 }).returning());
    const [theirs] = await t.admin.insert(products).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, name: "Other account offer", amount: 1000 }).returning();
    const setUp = (user: string, id: string) => as(user, (tx) => tx.update(products).set({ upsellProductId: id }).where(eq(products.id, main!.id)));
    expect(await pgError(setUp(ids.clientAdmin, theirs!.id))).toBe("22023"); // another account's product
    expect(await pgError(setUp(ids.clientAdmin, main!.id))).toBe("23514"); // itself
    // A plain client user can't change products at all (the update touches nothing).
    await setUp(ids.clientUser, up!.id);
    expect((await t.admin.select({ u: products.upsellProductId }).from(products).where(eq(products.id, main!.id)))[0]!.u).toBeNull();
    await setUp(ids.clientAdmin, up!.id);
    // Offer orders: nobody writes orders directly; the parent must be the same account's; one per step.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(orders).set({ offerStep: "upsell" })))).toBe("42501");
    const order = (id: string, sub: string, extra: Record<string, unknown> = {}) =>
      t.admin.insert(orders).values({ id, agencyId: ids.agencyA, subAccountId: sub, productId: sub === ids.subA1 ? main!.id : null, productName: "x", amount: 1900, currency: "INR", provider: "razorpay", providerRef: `plink_${id.slice(0, 8)}`, ...extra });
    const parent = crypto.randomUUID();
    await order(parent, ids.subA1, { status: "paid", paidAt: new Date() });
    expect(await pgError(order(crypto.randomUUID(), ids.subA2, { parentOrderId: parent, offerStep: "upsell" }))).toBe("23503");
    expect(await pgError(order(crypto.randomUUID(), ids.subA1, { parentOrderId: parent }))).toBe("23514"); // step missing
    await order(crypto.randomUUID(), ids.subA1, { parentOrderId: parent, offerStep: "upsell" });
    expect(await pgError(order(crypto.randomUUID(), ids.subA1, { parentOrderId: parent, offerStep: "upsell" }))).toBe("23505");
    for (const q of [
      sql`select app.get_offer(${parent}::uuid, 'upsell')`,
      sql`select app.create_offer_order(gen_random_uuid(), ${parent}::uuid, 'upsell', 'plink_x', null, 1)`,
      sql`select app.order_offer_state(${parent}::uuid)`,
      sql`select app.product_has_offers(${main!.id}::uuid)`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    }
    const [state] = await service((tx) => tx.execute<{ s: { first_offer: string } }>(sql`select app.order_offer_state(${parent}::uuid) as s`));
    expect(state!.s.first_offer).toBe("upsell");
  });

  it("refunds: only people with payments.refund ask for one; the server sends it and sets the result", async () => {
    const { refunds, orders } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const [order] = await as(ids.clientAdmin, (tx) => tx.select().from(orders).where(eq(orders.status, "paid")));
    const ask = (user: string, extra: Record<string, unknown> = {}) =>
      as(user, (tx) => tx.insert(refunds).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, orderId: order!.id, amount: 1000, currency: "XXX", requestedBy: user, ...extra }).returning());
    expect(await pgError(ask(ids.clientUser))).toBe("42501"); // no payments module, no refund permission
    expect(await pgError(ask(ids.ownerB))).toBe("42501");
    expect(await pgError(ask(ids.clientAdmin, { status: "succeeded" }))).toBe("42501"); // results are the server's
    expect(await pgError(ask(ids.clientAdmin, { source: "provider" }))).toBe("42501");
    expect(await pgError(ask(ids.clientAdmin, { requestedBy: ids.ownerA }))).toBe("42501");
    expect(await pgError(ask(ids.clientAdmin, { amount: order!.amount + 1 }))).toBe("22023"); // more than was paid
    const [r] = await ask(ids.clientAdmin);
    expect(r).toMatchObject({ status: "pending", currency: order!.currency }); // the currency comes from the order
    expect(await pgError(ask(ids.clientAdmin))).toBe("22023"); // one at a time
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(refunds).set({ status: "succeeded" })))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select().from(refunds))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(refunds))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(refunds)))).toBe("42501");
    for (const q of [
      sql`select * from app.refund_claim(${r!.id})`,
      sql`select app.refund_finish(${r!.id}, true, 'rfnd_x', null, null)`,
      sql`select app.record_provider_refund(${ids.subA1}, 'razorpay', 'pay_1', 'rfnd_y', 100, null, true)`,
      sql`select app.apply_refund(${r!.id})`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    }
    const claimed = await service((tx) => tx.execute<{ encrypted_secret: string; amount: number }>(sql`select * from app.refund_claim(${r!.id})`));
    expect(claimed[0]).toMatchObject({ encrypted_secret: "sealed", amount: 1000 });
    expect(await service((tx) => tx.execute(sql`select * from app.refund_claim(${r!.id})`))).toHaveLength(0); // claimed once
    await service((tx) => tx.execute(sql`select app.refund_finish(${r!.id}, true, 'rfnd_1', null, null)`));
    const [after] = await as(ids.clientAdmin, (tx) => tx.select().from(orders).where(eq(orders.id, order!.id)));
    expect(after).toMatchObject({ status: "paid", refundedAmount: 1000 });
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'refunds' and entity_id = ${r!.id}`);
    expect(audited[0]!.n).toBeGreaterThan(0);
  });

  it("subscriptions: payments users read them, only the server writes them; payments.manage asks to cancel", async () => {
    const { subscriptions, products } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const [plan] = await as(ids.clientAdmin, (tx) =>
      tx
        .insert(products)
        .values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Membership", amount: 99900, billing: "subscription", billingInterval: "month", billingIntervalCount: 1 })
        .returning(),
    );
    // A recurring product can't be (or have) an order bump.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(products).set({ bumpProductId: plan!.id }).where(eq(products.name, "Whitening"))))).toBe("22023");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(products).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Bad", amount: 1000, billing: "subscription" })))).toBe("23514");

    const row = { id: crypto.randomUUID(), agencyId: ids.agencyA, subAccountId: ids.subA1, productName: "x", provider: "razorpay", providerRef: "sub_x", billing: "subscription", amount: 1, currency: "INR", interval: "month", intervalCount: 1 };
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(subscriptions).values(row)))).toBe("42501");
    for (const q of [
      sql`select app.create_subscription_checkout(gen_random_uuid(), ${plan!.id}, 'sub_1', 'sub_1', '{"name":"Asha","email":"asha@example.com"}'::jsonb, 99900)`,
      sql`select * from app.get_billing(${plan!.id})`,
      sql`select * from app.subscription_charged(${ids.subA1}, 'razorpay', 'sub_1', null, 'pay_s1', 'pay_s1', 99900, null)`,
      sql`select app.subscription_status(${ids.subA1}, 'razorpay', 'sub_1', null, 'cancelled', null, null)`,
      sql`select * from app.subscription_cancel_claim(gen_random_uuid())`,
      sql`select * from app.subscription_pause_claim(gen_random_uuid())`,
      sql`select app.subscription_pause_result(gen_random_uuid(), true, null)`,
      sql`select app.subscription_paused(${ids.subA1}, 'razorpay', 'sub_1', null, true)`,
      sql`select app.subscription_pause_problem(gen_random_uuid(), true)`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    }
    const subId = crypto.randomUUID();
    await service((tx) => tx.execute(sql`select app.create_subscription_checkout(${subId}, ${plan!.id}, 'sub_1', 'sub_1', '{"name":"Asha Rao","email":"asha@example.com"}'::jsonb, 99900)`));
    // The amount must be the product's price.
    expect(await pgError(service((tx) => tx.execute(sql`select app.create_subscription_checkout(gen_random_uuid(), ${plan!.id}, 'sub_2', 'sub_2', '{}'::jsonb, 100)`)))).toBe("22023");
    // Another account's webhook can't touch it.
    expect(await service((tx) => tx.execute(sql`select * from app.subscription_charged(${ids.subB1}, 'razorpay', 'sub_1', ${subId}, 'pay_s0', 'pay_s0', 99900, null)`))).toHaveLength(0);
    const [charge] = await service((tx) => tx.execute<{ seq: number; is_new: boolean }>(sql`select * from app.subscription_charged(${ids.subA1}, 'razorpay', 'sub_1', null, 'pay_s1', 'pay_s1', 99900, null)`));
    expect(charge).toMatchObject({ seq: 1, is_new: true });

    const [s] = await as(ids.clientAdmin, (tx) => tx.select().from(subscriptions).where(eq(subscriptions.id, subId)));
    expect(s).toMatchObject({ status: "active", paidCount: 1, amount: 99900, interval: "month", totalCount: null });
    expect(await as(ids.ownerB, (tx) => tx.select().from(subscriptions))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(subscriptions))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(subscriptions)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(subscriptions).set({ status: "cancelled" })))).toBe("42501");

    const cancel = (user: string) => as(user, (tx) => tx.execute<{ r: string }>(sql`select app.request_subscription_cancel(${subId}, true) as r`));
    expect(await pgError(cancel(ids.ownerB))).toBe("42501");
    expect(await pgError(cancel(ids.clientUser))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.request_subscription_cancel(${subId}, true)`)))).toBe("42501");
    expect((await cancel(ids.clientAdmin))[0]!.r).toBe("requested");
    const claimed = await service((tx) => tx.execute<{ cancel_mode: string; provider_subscription_id: string }>(sql`select * from app.subscription_cancel_claim(${subId})`));
    expect(claimed[0]).toMatchObject({ cancel_mode: "period_end", provider_subscription_id: "sub_1" });
    expect(await service((tx) => tx.execute(sql`select * from app.subscription_cancel_claim(${subId})`))).toHaveLength(0); // claimed once
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'subscriptions' and entity_id = ${subId}`);
    expect(audited[0]!.n).toBeGreaterThan(0);
  });

  it("failed recurring payments: payments users read them, only the server records them; payments.manage resends the pay link", async () => {
    const { subscriptions, subscriptionPaymentFailures, products } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const [plan] = await as(ids.clientAdmin, (tx) =>
      tx
        .insert(products)
        .values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Coaching plan", amount: 49900, billing: "subscription", billingInterval: "month", billingIntervalCount: 1 })
        .returning(),
    );
    const subId = crypto.randomUUID();
    await service((tx) => tx.execute(sql`select app.create_subscription_checkout(${subId}, ${plan!.id}, 'sub_pf1', 'sub_pf1', '{"name":"Ravi","email":"ravi@example.com"}'::jsonb, 49900)`));
    await service((tx) => tx.execute(sql`select * from app.subscription_charged(${ids.subA1}, 'razorpay', 'sub_pf1', null, 'pay_pf1', 'pay_pf1', 49900, null)`));

    const failed = sql`select app.subscription_payment_failed(${ids.subA1}, 'razorpay', 'sub_pf1', null, 'pending:sub_pf1:1', null, null, 'https://rzp.io/i/abc') as id`;
    for (const q of [failed, sql`select * from app.payment_failure_emails_due(10)`, sql`select app.payment_failure_mark_emailed(gen_random_uuid())`, sql`select * from app.subscription_retry_target(${subId})`]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    }
    // Another account's webhook can't touch it.
    const [other] = await service((tx) => tx.execute<{ id: string | null }>(sql`select app.subscription_payment_failed(${ids.subB1}, 'razorpay', 'sub_pf1', ${subId}, 'x', null, null, null) as id`));
    expect(other!.id).toBeNull();
    const [r] = await service((tx) => tx.execute<{ id: string }>(failed));
    expect(r!.id).toBe(subId);
    await service((tx) => tx.execute(failed)); // the same failure again is recorded once

    const rows = await as(ids.clientAdmin, (tx) => tx.select().from(subscriptionPaymentFailures));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ subscriptionId: subId, providerRef: "pending:sub_pf1:1", amount: 49900, resolvedAt: null });
    const [s] = await as(ids.clientAdmin, (tx) => tx.select().from(subscriptions).where(eq(subscriptions.id, subId)));
    expect(s).toMatchObject({ status: "past_due", payUrl: "https://rzp.io/i/abc" });
    expect(s!.accessPausedAt).not.toBeNull();
    expect(await as(ids.ownerB, (tx) => tx.select().from(subscriptionPaymentFailures))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(subscriptionPaymentFailures))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(subscriptionPaymentFailures)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(subscriptionPaymentFailures).set({ emailedAt: null })))).toBe("42501");
    expect(
      await pgError(
        as(ids.clientAdmin, (tx) =>
          tx.insert(subscriptionPaymentFailures).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, subscriptionId: subId, provider: "razorpay", providerRef: "y", amount: 1 }),
        ),
      ),
    ).toBe("42501");

    const resend = (user: string) => as(user, (tx) => tx.execute<{ id: string }>(sql`select app.request_payment_retry_email(${subId}) as id`));
    expect(await pgError(resend(ids.ownerB))).toBe("42501");
    expect(await pgError(resend(ids.clientUser))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.request_payment_retry_email(${subId})`)))).toBe("42501");
    expect((await resend(ids.clientAdmin))[0]!.id).toBe(rows[0]!.id);
    const [target] = await service((tx) => tx.execute<{ status: string; pay_url: string }>(sql`select * from app.subscription_retry_target(${subId})`));
    expect(target).toMatchObject({ status: "past_due", pay_url: "https://rzp.io/i/abc" });

    // Paid: the failure is resolved and a resend is refused.
    await service((tx) => tx.execute(sql`select * from app.subscription_charged(${ids.subA1}, 'razorpay', 'sub_pf1', null, 'pay_pf2', 'pay_pf2', 49900, null)`));
    const [after] = await as(ids.clientAdmin, (tx) => tx.select().from(subscriptionPaymentFailures));
    expect(after!.resolvedAt).not.toBeNull();
    expect(await pgError(resend(ids.clientAdmin))).toBe("22023");
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'subscription_payment_failures' and entity_id = ${rows[0]!.id}`);
    expect(audited[0]!.n).toBeGreaterThan(0);
  });

  it("GST: settings.edit writes the business profile; invoices are issued by the database and only read by payments users", async () => {
    const { taxProfiles, invoices, products, orders } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const profile = { agencyId: ids.agencyA, subAccountId: ids.subA1, gstin: "27AAPFU0939F1ZV", legalName: "Smile Dental LLP", address: "1 MG Road, Pune", invoicePrefix: "SMI" };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(taxProfiles).values(profile)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(taxProfiles).values(profile)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.insert(taxProfiles).values(profile)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(taxProfiles).values({ ...profile, invoicePrefix: "TOOLONG" })))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(taxProfiles).values({ ...profile, gstin: "NOT-A-GSTIN" })))).toBe("23514");
    await as(ids.clientAdmin, (tx) => tx.insert(taxProfiles).values(profile));
    expect(await as(ids.ownerB, (tx) => tx.select().from(taxProfiles))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(taxProfiles)))).toBe("42501");
    expect(await as(ids.clientAdmin, (tx) => tx.select({ g: taxProfiles.gstin }).from(taxProfiles))).toEqual([{ g: "27AAPFU0939F1ZV" }]);

    // A GST product (price includes GST) sold and paid: the database issues SMI/<fy>/0001.
    const [p] = await as(ids.clientAdmin, (tx) =>
      tx.insert(products).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Aligners", amount: 118000, gstApplicable: true }).returning(),
    );
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(products).set({ currency: "USD" }).where(eq(products.id, p!.id))))).toBe("23514"); // GST is INR only
    const orderId = crypto.randomUUID();
    await service((tx) => tx.execute(sql`select app.create_checkout_order(${orderId}, ${p!.id}, 'plink_gst1', '{"name":"Asha","email":"asha@example.com"}'::jsonb, false, null, 118000)`));
    for (const q of [sql`select app.issue_invoice(${orderId})`, sql`select * from app.product_gst(${p!.id})`, sql`select * from app.get_invoice(gen_random_uuid())`, sql`select app.order_invoice_id(${orderId})`]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    }
    await service((tx) => tx.execute(sql`select app.mark_order_paid(${ids.subA1}, 'razorpay', 'plink_gst1', 'pay_gst1')`));
    const [inv] = await as(ids.clientAdmin, (tx) => tx.select().from(invoices).where(eq(invoices.orderId, orderId)));
    expect(inv).toMatchObject({ seq: 1, total: 118000, taxable: 100000, cgst: 9000, sgst: 9000, igst: 0, placeOfSupply: "27" });
    expect(inv!.number).toMatch(/^SMI\/20\d\d-\d\d\/0001$/);
    expect(await as(ids.clientUser, (tx) => tx.select().from(invoices))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(invoices))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(invoices)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(invoices).set({ total: 1 })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(invoices).values({ ...inv!, id: crypto.randomUUID(), seq: 2 })))).toBe("42501");
    // Asking again returns the same invoice; people without payments.manage can't ask.
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.request_invoice(${orderId})`)))).toBe("42501");
    const [again] = await as(ids.clientAdmin, (tx) => tx.execute<{ id: string }>(sql`select app.request_invoice(${orderId}) as id`));
    expect(again!.id).toBe(inv!.id);
    expect((await t.admin.select().from(orders).where(eq(orders.id, orderId)))[0]).toMatchObject({ taxAmount: 0, taxLines: [{ rate: 18, gross: 118000 }] });
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type in ('invoices', 'tax_profiles')`);
    expect(audited[0]!.n).toBeGreaterThanOrEqual(2);

    // Credit notes: a refund made in the provider's dashboard gets SMI/CN<fy>/0001 for half the invoice.
    const { creditNotes } = await import("../src/schema");
    const [rid] = await service((tx) => tx.execute<{ id: string }>(sql`select app.record_provider_refund(${ids.subA1}, 'razorpay', 'pay_gst1', 'rfnd_gst1', 59000, null, true) as id`));
    const [cn] = await as(ids.clientAdmin, (tx) => tx.select().from(creditNotes).where(eq(creditNotes.refundId, rid!.id)));
    expect(cn).toMatchObject({ invoiceId: inv!.id, invoiceNumber: inv!.number, seq: 1, total: 59000, taxable: 50000, cgst: 4500, sgst: 4500, igst: 0, cancelledAt: null });
    expect(cn!.number).toMatch(/^SMI\/CN\d{4}\/0001$/);
    expect(cn!.number.length).toBeLessThanOrEqual(16);
    expect(await as(ids.clientUser, (tx) => tx.select().from(creditNotes))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(creditNotes))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(creditNotes)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(creditNotes).set({ total: 1 })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(creditNotes)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(creditNotes).values({ ...cn!, id: crypto.randomUUID(), seq: 2 })))).toBe("42501");
    for (const q of [sql`select app.issue_credit_note(${rid!.id})`]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    }
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.request_credit_note(${rid!.id})`)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.request_credit_note(${rid!.id})`)))).toBe("42501");
    const [cnAgain] = await as(ids.clientAdmin, (tx) => tx.execute<{ id: string }>(sql`select app.request_credit_note(${rid!.id}) as id`));
    expect(cnAgain!.id).toBe(cn!.id);
    // The provider then says the refund failed: the note is kept, marked cancelled; confirmed again, it stands.
    await service((tx) => tx.execute(sql`select app.record_provider_refund(${ids.subA1}, 'razorpay', 'pay_gst1', 'rfnd_gst1', 59000, null, false)`));
    expect((await t.admin.select().from(creditNotes).where(eq(creditNotes.id, cn!.id)))[0]!.cancelledAt).not.toBeNull();
    await service((tx) => tx.execute(sql`select app.record_provider_refund(${ids.subA1}, 'razorpay', 'pay_gst1', 'rfnd_gst1', 59000, null, true)`));
    expect((await t.admin.select().from(creditNotes).where(eq(creditNotes.id, cn!.id)))[0]!.cancelledAt).toBeNull();
    // The rest refunded: the second note takes what's left of the invoice, numbered 0002.
    const [rid2] = await service((tx) => tx.execute<{ id: string }>(sql`select app.record_provider_refund(${ids.subA1}, 'razorpay', 'pay_gst1', 'rfnd_gst2', 59000, null, true) as id`));
    const [cn2] = await t.admin.select().from(creditNotes).where(eq(creditNotes.refundId, rid2!.id));
    expect(cn2).toMatchObject({ seq: 2, total: 59000, taxable: 50000, cgst: 4500, sgst: 4500 });
    const cnAudited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'credit_notes'`);
    expect(cnAudited[0]!.n).toBeGreaterThanOrEqual(2);
  });

  it("Member portal subscriptions: only the server (after checking the student session) lists or cancels them", async () => {
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    for (const q of [
      sql`select app.student_subscriptions(${ids.subA1}, gen_random_uuid())`,
      sql`select app.student_orders(${ids.subA1}, gen_random_uuid())`,
      sql`select app.student_cancel_subscription(${ids.subA1}, gen_random_uuid(), gen_random_uuid())`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    }
    expect(await pgError(withService(t.admin, (tx) => tx.execute(sql`select app.student_cancel_subscription(${ids.subA1}, gen_random_uuid(), gen_random_uuid())`)))).toBe("P0002");
  });

  it("Free trials: only the server starts a buyer's trial; only the agency owner marks a plan trial", async () => {
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    for (const q of [
      sql`select app.product_trial_days(gen_random_uuid(), 'x@y.test')`,
      sql`select app.set_subscription_trial(gen_random_uuid(), 7)`,
      sql`select * from app.subscription_trial_info(gen_random_uuid())`,
      sql`select app.subscription_trial_started(${ids.subA1}, 'razorpay', 'sub_x', gen_random_uuid(), now())`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
    }
    expect(await withService(t.admin, (tx) => tx.execute(sql`select app.subscription_trial_started(${ids.subA1}, 'razorpay', 'sub_none', null, now()) as id`))).toEqual([{ id: null }]);
    const trial = sql`select app.set_agency_trial(${ids.agencyA}, 14)`;
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(trial)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(trial)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(trial)))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.execute(trial)); // no pending checkout: changes nothing
  });

  it("Plan changes: only payments.manage (or the server for the member portal) asks; only the server sends and applies", async () => {
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    for (const q of [
      sql`select app.student_change_plan(${ids.subA1}, gen_random_uuid(), gen_random_uuid(), gen_random_uuid())`,
      sql`select * from app.plan_change_claim(gen_random_uuid())`,
      sql`select app.plan_change_result(gen_random_uuid(), true, null)`,
      sql`select app.apply_due_plan_change(${ids.subA1}, 'razorpay', 'sub_x', null)`,
      sql`select app.apply_plan_change(gen_random_uuid())`,
      sql`select app.agency_plan_changed('razorpay', 'sub_x', 'pro', true)`,
      sql`select app.apply_agency_pending_plan('razorpay', 'sub_x')`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
    }
    const ask = sql`select app.request_plan_change(gen_random_uuid(), gen_random_uuid())`;
    expect(await pgError(anon((tx) => tx.execute(ask)))).toBe("42501");
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(ask)))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.execute(sql`select app.subscription_plan_options(gen_random_uuid()) as o`))).toEqual([{ o: [] }]);
  });

  it("Paid bookings: the slot is held until the order is paid; only the server links, confirms or releases holds", async () => {
    const { paymentAccounts, products, calendars, appointments } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    await as(ids.ownerA, (tx) => tx.insert(paymentAccounts).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, provider: "razorpay", publicKey: "rzp_test_y", encryptedSecret: "sealed", encryptedWebhookSecret: "wh", keyHint: "wxyz" }));
    const [product] = await as(ids.ownerA, (tx) => tx.insert(products).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, name: "Strategy call", amount: 99900 }).returning());
    // A calendar can only point at a product of its own account.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(calendars).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "X", productId: product!.id })))).toBe("23503");
    const [cal] = await as(ids.ownerA, (tx) => tx.insert(calendars).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, name: "Paid call", minNoticeMinutes: 0, productId: product!.id }).returning());
    const at = new Date(Date.now() + 2 * 86_400_000);
    at.setUTCHours(9, 0, 0, 0);
    const book = (startsAt: Date, contact: object = { email: "payer@example.com", first_name: "Pia" }) =>
      anon((tx) => tx.execute<{ id: string }>(sql`select app.book_appointment(${cal!.id}, ${startsAt.toISOString()}::timestamptz, ${JSON.stringify(contact)}::jsonb, '') as id`));
    expect(await pgError(book(at, { phone: "+91 90000 22222" }))).toBe("P0005"); // the checkout needs an email
    const held = (await book(at))[0]!.id;
    const [h] = await t.admin.select().from(appointments).where(eq(appointments.id, held));
    expect(h!.status).toBe("pending_payment");
    // The held time is busy and can't be taken.
    expect(await anon((tx) => tx.execute(sql`select * from app.calendar_busy(${cal!.id}, now(), now() + interval '7 days')`))).toHaveLength(1);
    expect(await pgError(book(at, { email: "other@example.com" }))).toBe("23P01");
    const price = await service((tx) => tx.execute<{ amount: number }>(sql`select * from app.calendar_booking_price(${cal!.id})`));
    expect(price[0]!.amount).toBe(99900);
    // Only the server prices, links, confirms or releases.
    for (const q of [
      sql`select * from app.calendar_booking_price(${cal!.id})`,
      sql`select app.link_booking_order(${held}, gen_random_uuid())`,
      sql`select app.cancel_booking_hold(${held})`,
      sql`select app.order_booking(gen_random_uuid())`,
      sql`select app.release_booking_holds()`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
    }
    // The status check still applies.
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(appointments).set({ status: "bogus" }).where(eq(appointments.id, held))))).toBe("23514");

    const orderId = "6f1d1b8e-2222-4c4c-9a9a-000000000001";
    await service((tx) => tx.execute(sql`select app.create_order(${orderId}, ${product!.id}, 'plink_bk1', ${JSON.stringify({ name: "Pia", email: "payer@example.com" })}::jsonb)`));
    const link = () => service((tx) => tx.execute<{ ok: boolean }>(sql`select app.link_booking_order(${held}, ${orderId}) as ok`));
    expect((await link())[0]!.ok).toBe(true);
    expect((await link())[0]!.ok).toBe(false); // already linked
    expect((await service((tx) => tx.execute<{ id: string | null }>(sql`select app.order_booking(${orderId}) as id`)))[0]!.id).toBeNull(); // not paid yet
    await service((tx) => tx.execute(sql`select app.mark_order_paid(${ids.subA2}, 'razorpay', 'plink_bk1', 'pay_bk1')`));
    const [paid] = await t.admin.select().from(appointments).where(eq(appointments.id, held));
    expect(paid).toMatchObject({ status: "booked", orderId });
    expect((await service((tx) => tx.execute<{ id: string }>(sql`select app.order_booking(${orderId}) as id`)))[0]!.id).toBe(held);

    // A hold not paid within 30 minutes is released by the tick.
    const later = new Date(at.getTime() + 2 * 3_600_000);
    const stale = (await book(later))[0]!.id;
    expect((await service((tx) => tx.execute<{ n: number }>(sql`select app.release_booking_holds() as n`)))[0]!.n).toBe(0);
    await t.admin.update(appointments).set({ createdAt: new Date(Date.now() - 31 * 60_000) }).where(eq(appointments.id, stale));
    expect((await service((tx) => tx.execute<{ n: number }>(sql`select app.release_booking_holds() as n`)))[0]!.n).toBe(1);
    expect((await t.admin.select().from(appointments).where(eq(appointments.id, stale)))[0]!.status).toBe("cancelled");
    await book(later); // the time is free again

    // Payment that can't be taken refuses bookings rather than booking them free.
    await as(ids.ownerA, (tx) => tx.update(products).set({ status: "archived" }).where(eq(products.id, product!.id)));
    expect(await pgError(book(new Date(at.getTime() + 4 * 3_600_000)))).toBe("P0004");
    expect(await service((tx) => tx.execute(sql`select * from app.calendar_booking_price(${cal!.id})`))).toHaveLength(0);
  });

  it("Agency GST: owners keep their billing details; ASR's details are the platform owner's; agency invoices only come from the database", async () => {
    const { agencyBillingProfiles, agencyInvoices, platformTaxProfile } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const bp = { agencyId: ids.agencyA, legalName: "Agency A Pvt Ltd", stateCode: "29", gstin: "29AAGCB7383J1Z4", address: "Bengaluru" };
    for (const who of [ids.clientAdmin, ids.clientUser, ids.ownerB]) expect(await pgError(as(who, (tx) => tx.insert(agencyBillingProfiles).values(bp)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.insert(agencyBillingProfiles).values(bp)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(agencyBillingProfiles).values({ ...bp, stateCode: "27" })))).toBe("23514"); // state must match the GSTIN
    await as(ids.ownerA, (tx) => tx.insert(agencyBillingProfiles).values(bp));
    expect(await as(ids.ownerB, (tx) => tx.select().from(agencyBillingProfiles))).toEqual([]);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(agencyBillingProfiles))).toEqual([]);

    // ASR's own details: nobody but the platform owner (the agency owner can't, either).
    const tp = { gstin: "27AAPFU0939F1ZV", legalName: "ASR", address: "Pune", invoicePrefix: "ASR" };
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(platformTaxProfile).values(tp)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.select().from(platformTaxProfile)))).toBe("42501");
    await t.admin.insert(platformTaxProfile).values(tp);
    expect(await as(ids.ownerA, (tx) => tx.select().from(platformTaxProfile))).toEqual([]);

    // Issuing: only app_service, and only for a known subscription.
    await t.admin.execute(sql`insert into agency_subscriptions (agency_id, provider, plan, provider_subscription_id, status) values (${ids.agencyA}, 'razorpay', 'pro', 'sub_rls_gst', 'active')`);
    const issue = sql`select app.issue_agency_invoice('razorpay', 'sub_rls_gst', 'pay_rlsgst01', 118000, 'INR') as id`;
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(issue)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(issue)))).toBe("42501");
    const [r] = await service((tx) => tx.execute<{ id: string }>(issue));
    const [inv] = await as(ids.ownerA, (tx) => tx.select().from(agencyInvoices));
    expect(inv).toMatchObject({ id: r!.id, placeOfSupply: "29", igst: 18000, cgst: 0, total: 118000 });
    expect(await as(ids.ownerB, (tx) => tx.select().from(agencyInvoices))).toEqual([]);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(agencyInvoices))).toEqual([]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(agencyInvoices).set({ total: 1 })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(agencyInvoices).values({ ...inv!, id: crypto.randomUUID(), seq: 2, providerPaymentId: "pay_forged" })))).toBe("42501");
    await t.admin.execute(sql`update agency_subscriptions set status = 'cancelled' where provider_subscription_id = 'sub_rls_gst'`);
  });
});

describe("agency billing", () => {
  it("owners start a subscription; only the server applies verified events, which set the plan", async () => {
    const { agencySubscriptions } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const begin = (user: string, sub: string) => as(user, (tx) => tx.execute(sql`select app.begin_agency_subscription(${ids.agencyA}, 'razorpay', 'starter', ${sub})`));
    expect(await pgError(begin(ids.clientAdmin, "sub_1"))).toBe("42501");
    await begin(ids.ownerA, "sub_1");
    expect(await as(ids.ownerA, (tx) => tx.select().from(agencySubscriptions))).toEqual([expect.objectContaining({ status: "pending", plan: "starter" })]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(agencySubscriptions))).toEqual([]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(agencySubscriptions).set({ status: "active" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.apply_billing_event('razorpay', 'sub_1', 'active', null)`)))).toBe("42501");

    const apply = (status: string, sub = "sub_1") => service((tx) => tx.execute<{ id: string | null }>(sql`select app.apply_billing_event('razorpay', ${sub}, ${status}, now() + interval '30 days') as id`));
    expect((await apply("active"))[0]!.id).toBe(ids.agencyA);
    const plan = async () => (await t.admin.select({ plan: agencies.plan }).from(agencies).where(eq(agencies.id, ids.agencyA)))[0]!.plan;
    expect(await plan()).toBe("starter");
    expect(await pgError(begin(ids.ownerA, "sub_2"))).toBe("23505"); // no second subscription while active
    expect((await apply("active", "sub_unknown"))[0]!.id).toBeNull();
    await apply("past_due");
    expect(await plan()).toBe("starter"); // grace period
    await apply("cancelled");
    expect(await plan()).toBe("free");
    // Stripe-style: the first event creates the record from checkout metadata.
    await service((tx) => tx.execute(sql`select app.apply_billing_event('stripe', 'sub_S1', 'active', null, ${ids.agencyA}, 'pro')`));
    expect(await plan()).toBe("pro");
    await t.admin.update(agencies).set({ plan: "unlimited" }).where(eq(agencies.id, ids.agencyA));
  });
});

describe("calendar connections", () => {
  it("managers connect; tokens are never readable through the API; only the server reads them", async () => {
    const { calendars, calendarConnections } = await import("../src/schema");
    const [cal] = await t.admin.select().from(calendars).limit(1);
    const values = { agencyId: cal!.agencyId, subAccountId: cal!.subAccountId, calendarId: cal!.id, provider: "google", accountEmail: "dr@example.com", encryptedRefreshToken: "v1.sealed" };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(calendarConnections).values(values)))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.insert(calendarConnections).values(values));
    expect(await as(ids.clientAdmin, (tx) => tx.select({ email: calendarConnections.accountEmail }).from(calendarConnections))).toEqual([{ email: "dr@example.com" }]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.select().from(calendarConnections)))).toBe("42501"); // token columns
    expect(await as(ids.ownerB, (tx) => tx.select({ id: calendarConnections.id }).from(calendarConnections))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.get_calendar_connection(${cal!.id})`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select * from app.get_calendar_connection(${cal!.id})`)))).toBe("42501");
    const [row] = await withService(t.admin, (tx) => tx.execute<{ encrypted_refresh_token: string }>(sql`select * from app.get_calendar_connection(${cal!.id})`));
    expect(row!.encrypted_refresh_token).toBe("v1.sealed");
  });
});

describe("conversations", () => {
  it("users send as themselves; inbound and receipts only through the server; secrets hidden", async () => {
    const { messagingChannels, conversations, messages } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(messagingChannels).values({ ...base, kind: "whatsapp", address: "+91 90000 00000", encryptedSecret: "v1.x" })))).toBe("42501");
    const [ch] = await as(ids.clientAdmin, (tx) => tx.insert(messagingChannels).values({ ...base, kind: "whatsapp", address: "+91 90000 00000", encryptedSecret: "v1.x", verifyToken: "vt" }).returning({ id: messagingChannels.id }));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.select().from(messagingChannels)))).toBe("42501");

    // Inbound WhatsApp: matches Asha by phone digits (she has none yet → new contact), once only.
    const inbound = () => service((tx) => tx.execute<{ id: string | null }>(sql`select app.record_inbound_message(${ch!.id}, '919811122233', 'Ravi Kumar', 'Hi, is Saturday free?', 'wamid.1') as id`));
    expect((await inbound())[0]!.id).not.toBeNull();
    expect((await inbound())[0]!.id).toBeNull();
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.record_inbound_message(${ch!.id}, '91981', 'x', 'y', 'z')`)))).toBe("42501");
    const [conv] = await as(ids.clientAdmin, (tx) => tx.select().from(conversations));
    expect(conv).toMatchObject({ unreadCount: 1, lastMessagePreview: "Hi, is Saturday free?" });
    expect(conv!.lastInboundWhatsappAt).not.toBeNull();
    const [ravi] = await t.admin.select().from(contacts).where(eq(contacts.id, conv!.contactId));
    expect(ravi).toMatchObject({ phone: "+919811122233", firstName: "Ravi", lastName: "Kumar", source: "WhatsApp" });

    // Users can send outbound messages as themselves, not fake inbound ones or other senders.
    const msg = { ...base, conversationId: conv!.id, channel: "whatsapp", body: "Yes, 11am works." };
    await as(ids.clientAdmin, (tx) => tx.insert(messages).values({ ...msg, direction: "outbound", status: "queued", sentBy: ids.clientAdmin }));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(messages).values({ ...msg, direction: "inbound", status: "received", sentBy: ids.clientAdmin })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(messages).values({ ...msg, direction: "outbound", sentBy: ids.ownerA })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(messages).set({ status: "read" })))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select({ id: messages.id }).from(messages))).toEqual([]);

    // Receipts move forward only.
    const [out] = await t.admin.select().from(messages).where(eq(messages.direction, "outbound"));
    await service((tx) => tx.execute(sql`select app.set_message_status(${out!.id}, 'sent', 'wamid.out1', null)`));
    await service((tx) => tx.execute(sql`select app.update_message_status('whatsapp', 'wamid.out1', 'read', null)`));
    await service((tx) => tx.execute(sql`select app.update_message_status('whatsapp', 'wamid.out1', 'delivered', null)`));
    expect((await t.admin.select().from(messages).where(eq(messages.id, out!.id)))[0]!.status).toBe("read");
  });
});

describe("automations", () => {
  it("events enroll contacts once; only the server claims and advances; users only read", async () => {
    const { workflows, workflowEnrollments, workflowEvents } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(workflows).values({ ...base, name: "x" })))).toBe("42501");
    const [wf] = await as(ids.clientAdmin, (tx) =>
      tx.insert(workflows).values({ ...base, name: "VIP welcome", status: "active", trigger: { type: "tag_added", tag: "VIP" }, steps: [{ id: "s1", type: "add_tag", tag: "welcomed" }] }).returning(),
    );
    const [c] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Tara", tags: ["lead"] }).returning());
    await as(ids.ownerA, (tx) => tx.update(contacts).set({ tags: ["lead", "vip"] }).where(eq(contacts.id, c!.id)));
    await as(ids.ownerA, (tx) => tx.update(contacts).set({ tags: ["lead"] }).where(eq(contacts.id, c!.id)));
    await as(ids.ownerA, (tx) => tx.update(contacts).set({ tags: ["lead", "vip"] }).where(eq(contacts.id, c!.id))); // re-added while still enrolled
    const enrolled = await as(ids.clientAdmin, (tx) => tx.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf!.id)));
    expect(enrolled).toHaveLength(1);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(workflowEnrollments).set({ status: "completed" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select * from app.claim_due_enrollments(10)`)))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select().from(workflowEnrollments))).toEqual([]);

    const claimed = await service((tx) => tx.execute<{ id: string; steps: unknown[]; contact: { first_name: string }; location_name: string }>(sql`select * from app.claim_due_enrollments(10)`));
    expect(claimed.find((r) => r.id === enrolled[0]!.id)).toMatchObject({ contact: { first_name: "Tara" } });
    expect((await service((tx) => tx.execute(sql`select * from app.claim_due_enrollments(10)`))).length).toBe(0); // leased
    await service((tx) => tx.execute(sql`select app.workflow_set_tags(${enrolled[0]!.id}, '{welcomed}', '{lead}')`));
    await service((tx) => tx.execute(sql`select app.advance_enrollment(${enrolled[0]!.id}, 1, 'completed', null, null, 'completed', 'done')`));
    const [tara] = await t.admin.select().from(contacts).where(eq(contacts.id, c!.id));
    expect(tara!.tags.sort()).toEqual(["vip", "welcomed"]);
    const events = await as(ids.clientAdmin, (tx) => tx.select({ kind: workflowEvents.kind }).from(workflowEvents).where(eq(workflowEvents.workflowId, wf!.id)));
    expect(events.map((e) => e.kind).sort()).toEqual(["completed", "enrolled"]);
    // Managers can stop a run; users can't.
    await as(ids.ownerA, (tx) => tx.update(contacts).set({ tags: ["x"] }).where(eq(contacts.id, c!.id)));
    await as(ids.ownerA, (tx) => tx.update(contacts).set({ tags: ["x", "VIP"] }).where(eq(contacts.id, c!.id)));
    const [again] = await as(ids.clientAdmin, (tx) => tx.select().from(workflowEnrollments).where(and(eq(workflowEnrollments.workflowId, wf!.id), eq(workflowEnrollments.status, "active"))));
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(sql`select app.cancel_enrollment(${again!.id})`)))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.execute(sql`select app.cancel_enrollment(${again!.id})`));
    await t.admin.update(workflows).set({ status: "paused" }).where(eq(workflows.id, wf!.id));
  });

  it("deleting needs Delete automations (automations.delete): admins have it; taken away, they still edit but can't delete", async () => {
    const { workflows, memberships } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [wf] = await as(ids.clientAdmin, (tx) => tx.insert(workflows).values({ ...base, name: "Old promo" }).returning());
    const del = (userId: string) => as(userId, (tx) => tx.delete(workflows).where(eq(workflows.id, wf!.id)).returning({ id: workflows.id }));
    expect(await del(ids.clientUser)).toEqual([]);
    expect(await del(ids.ownerB)).toEqual([]);
    const [m] = await t.admin.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, ids.clientAdmin), eq(memberships.subAccountId, ids.subA1)));
    await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'automations.delete', 'deny')
      on conflict (membership_id, permission_key) do update set effect = 'deny'`);
    expect(await as(ids.clientAdmin, (tx) => tx.update(workflows).set({ name: "Old promo (off)" }).where(eq(workflows.id, wf!.id)).returning({ name: workflows.name }))).toEqual([{ name: "Old promo (off)" }]);
    expect(await del(ids.clientAdmin)).toEqual([]);
    await t.admin.execute(sql`delete from public.membership_overrides where membership_id = ${m!.id} and permission_key = 'automations.delete'`);
    expect(await del(ids.clientAdmin)).toEqual([{ id: wf!.id }]);
    const [audit] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'workflows' and entity_id = ${wf!.id} and action = 'delete'`);
    expect(audit!.n).toBe(1);
  });
});

describe("broadcasts", () => {
  it("managers start them; recipients snapshot the audience minus unsubscribes; only the server sends", async () => {
    const { broadcasts, broadcastRecipients } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    await as(ids.ownerA, (tx) => tx.insert(contacts).values([
      { ...base, firstName: "B1", email: "b1@example.com", tags: ["Newsletter"] },
      { ...base, firstName: "B2", email: "b2@example.com", tags: ["newsletter", "vip-skip"] },
      { ...base, firstName: "B3", email: "b3@example.com", tags: ["newsletter"], unsubscribedAt: new Date() },
      { ...base, firstName: "B4", tags: ["newsletter"] },
    ]));
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(broadcasts).values({ ...base, name: "x" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(broadcasts).values({ ...base, name: "x", status: "sent" })))).toBe("42501");
    const [b] = await as(ids.clientAdmin, (tx) => tx.insert(broadcasts).values({ ...base, name: "Diwali offer", subject: "Hi {{contact.first_name}}", body: "Offer!", audience: { tags: ["newsletter"], excludeTags: ["vip-skip"] } }).returning());
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(broadcasts).set({ status: "sent" }).where(eq(broadcasts.id, b!.id))))).toBe("42501");
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(sql`select app.start_broadcast(${b!.id}, 'https://app.test', null)`)))).toBe("42501");
    const [started] = await as(ids.clientAdmin, (tx) => tx.execute<{ n: number }>(sql`select app.start_broadcast(${b!.id}, 'https://app.test', null) as n`));
    expect(started!.n).toBe(1); // only B1: B2 excluded, B3 unsubscribed, B4 no email
    expect(await as(ids.clientAdmin, (tx) => tx.update(broadcasts).set({ name: "late edit" }).where(eq(broadcasts.id, b!.id)).returning())).toEqual([]); // sending: locked
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select * from app.claim_broadcast_batch(10)`)))).toBe("42501");
    const batch = await service((tx) => tx.execute<{ id: string; email: string; origin: string }>(sql`select * from app.claim_broadcast_batch(10)`));
    expect(batch.map((r) => r.email)).toEqual(["b1@example.com"]);
    await service((tx) => tx.execute(sql`select app.broadcast_queue_message(${batch[0]!.id}, 'Hi B1', 'Offer!', null)`));
    await service((tx) => tx.execute(sql`select app.finish_broadcast_recipient(${batch[0]!.id}, 'sent', null)`));
    const [done] = await as(ids.clientAdmin, (tx) => tx.select().from(broadcasts).where(eq(broadcasts.id, b!.id)));
    expect(done).toMatchObject({ status: "sent", recipients: 1, sentCount: 1 });
    expect(await as(ids.ownerB, (tx) => tx.select().from(broadcastRecipients))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.unsubscribe_contact(${batch[0]!.id})`)))).toBe("42501");
  });
});

describe("courses", () => {
  it("admins build; students see only unlocked lessons of published courses they're enrolled in; payment grants access", async () => {
    const { courses, courseModules, courseLessons, courseEnrollments, lessonProgress, products, orders } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(courses).values({ ...base, title: "x" })))).toBe("42501");
    const [course] = await as(ids.clientAdmin, (tx) => tx.insert(courses).values({ ...base, title: "Fertility basics", status: "published" }).returning());
    const [m1] = await as(ids.clientAdmin, (tx) => tx.insert(courseModules).values({ ...base, courseId: course!.id, title: "Week 1", position: 0 }).returning());
    const [m2] = await as(ids.clientAdmin, (tx) => tx.insert(courseModules).values({ ...base, courseId: course!.id, title: "Week 2", position: 1, dripDays: 7 }).returning());
    const [l1] = await as(ids.clientAdmin, (tx) => tx.insert(courseLessons).values({ ...base, courseId: course!.id, moduleId: m1!.id, title: "Welcome", videoUrl: "https://youtu.be/abc" }).returning());
    const [l2] = await as(ids.clientAdmin, (tx) => tx.insert(courseLessons).values({ ...base, courseId: course!.id, moduleId: m2!.id, title: "Nutrition", body: "secret" }).returning());
    const [stu] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Stu", email: "stu@example.com" }).returning());

    const lookup = () => service((tx) => tx.execute<{ contact_id: string }>(sql`select * from app.student_lookup(${ids.subA1}, 'STU@example.com')`));
    expect(await lookup()).toEqual([]); // no access yet
    // Paying for a product linked to the course grants access.
    const [product] = await as(ids.clientAdmin, (tx) => tx.insert(products).values({ ...base, name: "Course", amount: 99900, courseId: course!.id }).returning());
    await t.admin.insert(orders).values({ id: "6f1d1b8e-3333-4c4c-9a9a-000000000003", ...base, productId: product!.id, productName: "Course", contactId: stu!.id, amount: 99900, currency: "INR", provider: "razorpay", providerRef: "plink_C" });
    await t.admin.update(orders).set({ status: "paid" }).where(eq(orders.providerRef, "plink_C"));
    expect((await lookup())[0]!.contact_id).toBe(stu!.id);
    const [enr] = await as(ids.clientAdmin, (tx) => tx.select().from(courseEnrollments).where(eq(courseEnrollments.contactId, stu!.id)));
    expect(enr).toMatchObject({ source: "payment", status: "active" });

    const outline = await service((tx) => tx.execute<{ c: { modules: { unlocked: boolean; lessons: { title: string }[] }[] } }>(sql`select app.student_course(${ids.subA1}, ${stu!.id}, ${course!.id}) as c`));
    expect(outline[0]!.c.modules.map((m) => m.unlocked)).toEqual([true, false]);
    expect(JSON.stringify(outline[0]!.c)).not.toContain("secret");
    const lesson = (id: string) => service((tx) => tx.execute<{ l: { title: string } | null }>(sql`select app.student_lesson(${ids.subA1}, ${stu!.id}, ${id}) as l`));
    expect((await lesson(l1!.id))[0]!.l).toMatchObject({ title: "Welcome" });
    expect((await lesson(l2!.id))[0]!.l).toBeNull(); // drip-locked
    expect((await service((tx) => tx.execute<{ ok: boolean }>(sql`select app.student_set_progress(${ids.subA1}, ${stu!.id}, ${l2!.id}, true) as ok`)))[0]!.ok).toBe(false);
    await service((tx) => tx.execute(sql`select app.student_set_progress(${ids.subA1}, ${stu!.id}, ${l1!.id}, true)`));
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(lessonProgress))).toHaveLength(1);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(lessonProgress).values({ ...base, enrollmentId: enr!.id, lessonId: l2!.id })))).toBe("42501");
    // Another tenant can't read it; anon and users can't call portal functions.
    expect(await as(ids.ownerB, (tx) => tx.select().from(courses))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_home(${ids.subA1}, ${stu!.id})`)))).toBe("42501");
    // Revoked or unpublished → no access.
    await as(ids.clientAdmin, (tx) => tx.update(courseEnrollments).set({ status: "revoked" }).where(eq(courseEnrollments.id, enr!.id)));
    expect((await lesson(l1!.id))[0]!.l).toBeNull();
  });

  it("quiz attempts are written only by the portal's grader; the team reads them; answers never reach students", async () => {
    const { courses, courseModules, courseLessons, courseEnrollments, quizAttempts } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const quiz = { passPercent: 100, required: true, questions: [{ id: "q1", prompt: "Pick B", options: ["A", "B"], correct: [1] }] };
    const [course] = await as(ids.clientAdmin, (tx) => tx.insert(courses).values({ ...base, title: "Quiz course", status: "published" }).returning());
    const [m] = await as(ids.clientAdmin, (tx) => tx.insert(courseModules).values({ ...base, courseId: course!.id, title: "Week 1", position: 0 }).returning());
    const [l] = await as(ids.clientAdmin, (tx) => tx.insert(courseLessons).values({ ...base, courseId: course!.id, moduleId: m!.id, title: "Quiz lesson", quiz }).returning());
    const [stu] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Quinn", email: "quinn@example.com" }).returning());
    const [enr] = await as(ids.clientAdmin, (tx) => tx.insert(courseEnrollments).values({ ...base, courseId: course!.id, contactId: stu!.id }).returning());

    const lesson = await service((tx) => tx.execute<{ l: { quiz: unknown } }>(sql`select app.student_lesson(${ids.subA1}, ${stu!.id}, ${l!.id}) as l`));
    expect(JSON.stringify(lesson[0]!.l.quiz)).not.toContain("correct");
    const submit = (answers: object) => service((tx) => tx.execute<{ r: { passed: boolean } | null }>(sql`select app.student_submit_quiz(${ids.subA1}, ${stu!.id}, ${l!.id}, ${JSON.stringify(answers)}::jsonb) as r`)).then((r) => r[0]!.r);
    expect(await submit({ q1: [0] })).toMatchObject({ passed: false });
    expect(await submit({ q1: [1] })).toMatchObject({ passed: true });
    // Another account's id can't be used to submit.
    expect(await service((tx) => tx.execute<{ r: unknown }>(sql`select app.student_submit_quiz(${ids.subB1}, ${stu!.id}, ${l!.id}, '{}'::jsonb) as r`)).then((r) => r[0]!.r)).toBeNull();

    expect(await as(ids.clientAdmin, (tx) => tx.select().from(quizAttempts).where(eq(quizAttempts.lessonId, l!.id)))).toHaveLength(2);
    expect(await as(ids.ownerB, (tx) => tx.select().from(quizAttempts))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(quizAttempts).values({ ...base, enrollmentId: enr!.id, lessonId: l!.id, score: 100, passed: true, answers: {} })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(quizAttempts).set({ score: 100 })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(quizAttempts)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.select().from(quizAttempts)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_submit_quiz(${ids.subA1}, ${stu!.id}, ${l!.id}, '{}'::jsonb)`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_quiz('{}'::jsonb, ${enr!.id}, ${l!.id})`)))).toBe("42501");
    // Audited.
    const [audit] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'quiz_attempts'`);
    expect(audit!.n).toBeGreaterThanOrEqual(2);
  });

  it("assignment answers are written only by the portal; the team reads them and changes only the review", async () => {
    const { courses, courseModules, courseLessons, courseEnrollments, assignmentSubmissions, lessonProgress } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [course] = await as(ids.clientAdmin, (tx) => tx.insert(courses).values({ ...base, title: "Assignment course", status: "published" }).returning());
    const [m] = await as(ids.clientAdmin, (tx) => tx.insert(courseModules).values({ ...base, courseId: course!.id, title: "Week 1", position: 0 }).returning());
    const [l] = await as(ids.clientAdmin, (tx) =>
      tx.insert(courseLessons).values({ ...base, courseId: course!.id, moduleId: m!.id, title: "Assignment lesson", assignment: { prompt: "Write a plan", required: true } }).returning(),
    );
    const [stu] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Asha", email: "asha.assign@example.com" }).returning());
    const [enr] = await as(ids.clientAdmin, (tx) => tx.insert(courseEnrollments).values({ ...base, courseId: course!.id, contactId: stu!.id }).returning());

    const submit = (sub: string, answer: string) =>
      service((tx) => tx.execute<{ r: string | null }>(sql`select app.student_submit_assignment(${sub}, ${stu!.id}, ${l!.id}, ${answer}) as r`)).then((r) => r[0]!.r);
    expect(await submit(ids.subB1, "Wrong account")).toBeNull();
    expect(await submit(ids.subA1, "My plan")).toBe("submitted");
    const [row] = await as(ids.clientAdmin, (tx) => tx.select().from(assignmentSubmissions).where(eq(assignmentSubmissions.lessonId, l!.id)));
    expect(row).toMatchObject({ answer: "My plan", status: "submitted", enrollmentId: enr!.id });
    expect(await as(ids.ownerB, (tx) => tx.select().from(assignmentSubmissions))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(assignmentSubmissions)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(assignmentSubmissions).values({ ...base, enrollmentId: enr!.id, lessonId: l!.id, answer: "x" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(assignmentSubmissions).set({ answer: "forged" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(assignmentSubmissions)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_submit_assignment(${ids.subA1}, ${stu!.id}, ${l!.id}, 'x')`)))).toBe("42501");
    // 1009: the hand-in with files is the portal's too, the file check is internal, and nobody signed in edits files.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_submit_assignment(${ids.subA1}::uuid, ${stu!.id}::uuid, ${l!.id}::uuid, 'x'::text, '[]'::jsonb)`)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.student_submit_assignment(${ids.subA1}::uuid, ${stu!.id}::uuid, ${l!.id}::uuid, 'x'::text, '[]'::jsonb)`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.assignment_file_ok('{}'::jsonb, ${ids.subA1}::uuid, ${stu!.id}::uuid)`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(assignmentSubmissions).set({ files: [] })))).toBe("42501");
    // 1150: the alert trigger and the runner's {{assignment.*}} aren't callable by anyone signed in or signed out.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.workflow_assignment_context(gen_random_uuid())`)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.workflow_assignment_context(gen_random_uuid())`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.assignment_activity()`)))).toBe("42501");
    // Another agency can't review it; a review can't put it back to "waiting".
    expect(await as(ids.ownerB, (tx) => tx.update(assignmentSubmissions).set({ status: "approved" }).returning())).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(assignmentSubmissions).set({ status: "submitted", feedback: "x" }).where(eq(assignmentSubmissions.id, row!.id))))).toBe("23514");
    // Approving records the reviewer and completes the lesson.
    await as(ids.clientAdmin, (tx) => tx.update(assignmentSubmissions).set({ status: "approved", feedback: "Great" }).where(eq(assignmentSubmissions.id, row!.id)));
    const [after] = await t.admin.select().from(assignmentSubmissions).where(eq(assignmentSubmissions.id, row!.id));
    expect(after).toMatchObject({ status: "approved", reviewedBy: ids.clientAdmin, answer: "My plan" });
    expect(await t.admin.select().from(lessonProgress).where(eq(lessonProgress.enrollmentId, enr!.id))).toHaveLength(1);
    const [audit] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'assignment_submissions'`);
    expect(audit!.n).toBeGreaterThanOrEqual(2);
  });

  it("poll votes are written only by the portal; the team reads them and only closes the poll", async () => {
    const { communities, communityChannels, communityMembers, communityPosts, communityPollVotes } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [c] = await t.admin.insert(communities).values({ ...base, name: "Poll circle", status: "published", kind: "group" }).returning();
    const [ch] = await t.admin.insert(communityChannels).values({ ...base, communityId: c!.id, name: "General" }).returning();
    const [stu] = await t.admin.insert(contacts).values({ ...base, firstName: "Asha", email: "asha.poll@example.com" }).returning();
    await t.admin.insert(communityMembers).values({ ...base, communityId: c!.id, contactId: stu!.id });
    const [post] = await as(ids.clientAdmin, (tx) =>
      tx.insert(communityPosts).values({ ...base, communityId: c!.id, channelId: ch!.id, authorUserId: ids.clientAdmin, body: "Which day?", pollOptions: [" Monday ", "Friday"] }).returning(),
    );
    expect(post!.pollOptions).toEqual(["Monday", "Friday"]);

    const vote = (sub: string, choice: number) =>
      service((tx) => tx.execute<{ r: boolean | null }>(sql`select app.community_poll_vote(${sub}, ${stu!.id}, ${post!.id}, ${choice}) as r`)).then((r) => r[0]!.r);
    expect(await vote(ids.subB1, 0)).toBeNull();
    expect(await vote(ids.subA1, 1)).toBe(true);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(communityPollVotes))).toEqual([expect.objectContaining({ postId: post!.id, choice: 1 })]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(communityPollVotes))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(communityPollVotes)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityPollVotes).values({ ...base, postId: post!.id, contactId: stu!.id, choice: 0 })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(communityPollVotes).set({ choice: 0 })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(communityPollVotes)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.community_poll_vote(${ids.subA1}, ${stu!.id}, ${post!.id}, 0)`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.community_polls(${ids.subA1}, ${stu!.id}, array[${post!.id}]::uuid[])`)))).toBe("42501");
    // The team can close it but not change the answers; another agency can't close it.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(communityPosts).set({ pollOptions: ["A", "B"] }).where(eq(communityPosts.id, post!.id))))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.update(communityPosts).set({ pollClosedAt: new Date() }).returning())).toEqual([]);
    await as(ids.clientAdmin, (tx) => tx.update(communityPosts).set({ pollClosedAt: new Date() }).where(eq(communityPosts.id, post!.id)));
    expect(await pgError(vote(ids.subA1, 0))).toBe("55000");
    // Bad answers are refused.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityPosts).values({ ...base, communityId: c!.id, channelId: ch!.id, authorUserId: ids.clientAdmin, body: "x", pollOptions: ["Same", "same"] })))).toBe("22023");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityPosts).values({ ...base, communityId: c!.id, channelId: ch!.id, authorUserId: ids.clientAdmin, body: "x", pollOptions: ["Only"] })))).toBe("23514");
  });

  it("free preview lessons are opened only by the server for the account's own contacts", async () => {
    const { courses, courseModules, courseLessons } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [course] = await t.admin.insert(courses).values({ ...base, title: "Preview course", status: "published" }).returning();
    const [m] = await t.admin.insert(courseModules).values({ ...base, courseId: course!.id, title: "Week 1", position: 0 }).returning();
    const [l] = await t.admin.insert(courseLessons).values({ ...base, courseId: course!.id, moduleId: m!.id, title: "Free one", freePreview: true }).returning();
    const [stu] = await t.admin.insert(contacts).values({ ...base, firstName: "Asha", email: "asha.preview@example.com" }).returning();
    const open = (sub: string) =>
      service((tx) => tx.execute<{ p: { lesson: { id: string } | null } | null }>(sql`select app.student_course_preview(${sub}, ${stu!.id}, ${course!.id}, ${l!.id}) as p`)).then((r) => r[0]!.p);
    expect((await open(ids.subA1))?.lesson?.id).toBe(l!.id);
    expect(await open(ids.subB1)).toBeNull();
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_course_preview(${ids.subA1}, ${stu!.id}, ${course!.id}, ${l!.id})`)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.student_course_preview(${ids.subA1}, ${stu!.id}, ${course!.id}, ${l!.id})`)))).toBe("42501");
    // Whether a lesson is open (drip and lessons in order) is asked only by the server.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_lesson_open(${l!.id}, ${l!.id})`)))).toBe("42501");
    // Unlocking a course by community level is the portal server's too.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_unlock_course(${ids.subA1}, ${stu!.id}, ${course!.id})`)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.student_unlock_course(${ids.subA1}, ${stu!.id}, ${course!.id})`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_level_unlocks(${ids.subA1}, ${stu!.id})`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_points(${ids.subA1}, ${stu!.id})`)))).toBe("42501");
  });

  it("certificates are issued only by the database, read by the team, and checked publicly by code", async () => {
    const { courses, courseModules, courseLessons, courseEnrollments, courseCertificates } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [course] = await as(ids.clientAdmin, (tx) => tx.insert(courses).values({ ...base, title: "Cert course", status: "published", certificateEnabled: true }).returning());
    const [m] = await as(ids.clientAdmin, (tx) => tx.insert(courseModules).values({ ...base, courseId: course!.id, title: "Week 1", position: 0 }).returning());
    const [l] = await as(ids.clientAdmin, (tx) => tx.insert(courseLessons).values({ ...base, courseId: course!.id, moduleId: m!.id, title: "Only lesson" }).returning());
    const [stu] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Cera", lastName: "Tify", email: "cera@example.com", phone: "+919800000099" }).returning());
    const [enr] = await as(ids.clientAdmin, (tx) => tx.insert(courseEnrollments).values({ ...base, courseId: course!.id, contactId: stu!.id }).returning());

    // The team can't issue or change certificates.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(courseCertificates).values({ ...base, courseId: course!.id, enrollmentId: enr!.id, code: "0123456789ABCDEF" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.issue_course_certificate(${enr!.id})`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_certificate(${ids.subA1}, ${stu!.id}, ${course!.id})`)))).toBe("42501");

    await service((tx) => tx.execute(sql`select app.student_set_progress(${ids.subA1}, ${stu!.id}, ${l!.id}, true)`));
    const [cert] = await as(ids.clientAdmin, (tx) => tx.select().from(courseCertificates).where(eq(courseCertificates.enrollmentId, enr!.id)));
    expect(cert!.code).toMatch(/^[0-9A-F]{16}$/);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(courseCertificates).set({ code: "FFFFFFFFFFFFFFFF" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(courseCertificates)))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select().from(courseCertificates))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(courseCertificates)))).toBe("42501");

    // Anyone can check it by code; it never shows contact details.
    const pub = await anon((tx) => tx.execute<{ c: Record<string, unknown> | null }>(sql`select app.get_certificate(${cert!.code.toLowerCase()}) as c`));
    expect(pub[0]!.c).toMatchObject({ name: "Cera Tify", course_title: "Cert course" });
    expect(JSON.stringify(pub[0]!.c)).not.toMatch(/cera@example.com|9800000099/);
    const [audit] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'course_certificates' and entity_id = ${cert!.id}`);
    expect(audit!.n).toBe(1);
    // Trigger functions aren't callable.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.on_lesson_progress_certificate()`)))).toBe("42501");
  });

  it("lesson comments: students post through the portal, the team replies as itself, others see nothing", async () => {
    const { courses, courseModules, courseLessons, courseEnrollments, lessonComments } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [course] = await as(ids.clientAdmin, (tx) => tx.insert(courses).values({ ...base, title: "Comment course", status: "published" }).returning());
    const [m] = await as(ids.clientAdmin, (tx) => tx.insert(courseModules).values({ ...base, courseId: course!.id, title: "Week 1", position: 0 }).returning());
    const [l] = await as(ids.clientAdmin, (tx) => tx.insert(courseLessons).values({ ...base, courseId: course!.id, moduleId: m!.id, title: "Lesson" }).returning());
    const [stu] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Coma", lastName: "Mentor", email: "coma@example.com" }).returning());
    await as(ids.clientAdmin, (tx) => tx.insert(courseEnrollments).values({ ...base, courseId: course!.id, contactId: stu!.id }));

    const post = await service((tx) => tx.execute<{ id: string }>(sql`select app.student_add_lesson_comment(${ids.subA1}, ${stu!.id}, ${l!.id}, null, 'Hello') as id`));
    const commentId = post[0]!.id;
    expect(commentId).toBeTruthy();
    // The team can't post as a student, as someone else, or reply to a reply.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(lessonComments).values({ ...base, lessonId: l!.id, authorContactId: stu!.id, body: "fake" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(lessonComments).values({ ...base, lessonId: l!.id, authorUserId: ids.ownerA, body: "fake" })))).toBe("42501");
    const [reply] = await as(ids.clientAdmin, (tx) => tx.insert(lessonComments).values({ ...base, lessonId: l!.id, parentId: commentId, authorUserId: ids.clientAdmin, body: "Hi!" }).returning());
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(lessonComments).values({ ...base, lessonId: l!.id, parentId: reply!.id, authorUserId: ids.clientAdmin, body: "nested" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(lessonComments).set({ body: "edited" })))).toBe("42501");
    // A lesson in another agency's account can't be used.
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(lessonComments).values({ agencyId: ids.agencyB, subAccountId: ids.subB1, lessonId: l!.id, authorUserId: ids.ownerB, body: "x" })))).toBeDefined();
    expect(await as(ids.ownerB, (tx) => tx.select().from(lessonComments))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(lessonComments)))).toBe("42501");
    // Portal functions aren't callable by signed-in users or visitors.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_add_lesson_comment(${ids.subA1}, ${stu!.id}, ${l!.id}, null, 'x')`)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.student_lesson_comments(${ids.subA1}, ${stu!.id}, ${l!.id})`)))).toBe("42501");
    const feed = await service((tx) => tx.execute<{ c: { replies: unknown[] }[] }>(sql`select app.student_lesson_comments(${ids.subA1}, ${stu!.id}, ${l!.id}) as c`));
    expect(feed[0]!.c[0]!.replies).toHaveLength(1);
    expect(JSON.stringify(feed[0]!.c)).not.toContain("coma@example.com");
    // Removing is audited.
    await as(ids.clientAdmin, (tx) => tx.delete(lessonComments).where(eq(lessonComments.id, commentId)));
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(lessonComments).where(eq(lessonComments.lessonId, l!.id)))).toEqual([]);
    const [audit] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'lesson_comments' and action = 'delete'`);
    expect(audit!.n).toBe(2);
  });

  it("course bundles: the team links courses in its own account; access follows the bundle; others see nothing", async () => {
    const { courses, courseEnrollments, courseBundleItems } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [bundle] = await as(ids.clientAdmin, (tx) => tx.insert(courses).values({ ...base, title: "Bundle", status: "published" }).returning());
    const [inner] = await as(ids.clientAdmin, (tx) => tx.insert(courses).values({ ...base, title: "Inner", status: "published" }).returning());
    await as(ids.clientAdmin, (tx) => tx.insert(courseBundleItems).values({ ...base, bundleId: bundle!.id, courseId: inner!.id }));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(courseBundleItems).values({ ...base, bundleId: inner!.id, courseId: bundle!.id })))).toBe("23514");
    // Other people see nothing, and a bundle can't reach into another client account (even of the same agency).
    expect(await as(ids.ownerB, (tx) => tx.select().from(courseBundleItems))).toEqual([]);
    const [otherCourse] = await t.admin.insert(courses).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, title: "Other account" }).returning();
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(courseBundleItems).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, bundleId: otherCourse!.id, courseId: inner!.id })))).toBe("23503");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(courseBundleItems).values({ ...base, bundleId: bundle!.id, courseId: otherCourse!.id })))).toBe("23503");
    expect(await pgError(anon((tx) => tx.select().from(courseBundleItems)))).toBe("42501");
    // Enrolling in the bundle grants the inner course, even though the team only wrote the bundle's enrolment.
    const [stu] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Bun", email: "bun@example.com" }).returning());
    await as(ids.clientAdmin, (tx) => tx.insert(courseEnrollments).values({ ...base, courseId: bundle!.id, contactId: stu!.id }));
    const rows = await as(ids.clientAdmin, (tx) => tx.select({ courseId: courseEnrollments.courseId, source: courseEnrollments.source }).from(courseEnrollments).where(eq(courseEnrollments.contactId, stu!.id)));
    expect(rows).toContainEqual({ courseId: inner!.id, source: "bundle" });
    // The portal list is for the server only.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_bundles(${ids.subA1})`)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.student_bundles(${ids.subA1})`)))).toBe("42501");
    const list = await service((tx) => tx.execute<{ b: Record<string, string[]> }>(sql`select app.student_bundles(${ids.subA1}) as b`));
    expect(list[0]!.b[bundle!.id]).toEqual([inner!.id]);
    const [audit] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'course_bundle_items' and action = 'insert'`);
    expect(audit!.n).toBe(1);
  });
});

describe("community", () => {
  it("member notifications: worked out by the server only; marking them read isn't audited", async () => {
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const [stu] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, firstName: "Noti", email: "noti@example.com" }).returning());
    for (const fn of [sql`select app.student_notifications(${ids.subA1}, ${stu!.id})`, sql`select app.student_mark_notifications_read(${ids.subA1}, ${stu!.id})`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(fn)))).toBe("42501");
      expect(await pgError(anon((tx) => tx.execute(fn)))).toBe("42501");
    }
    const [before] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'member_profiles'`);
    await service((tx) => tx.execute(sql`select app.student_mark_notifications_read(${ids.subA1}, ${stu!.id})`));
    await service((tx) => tx.execute(sql`select app.student_mark_notifications_read(${ids.subA1}, ${stu!.id})`));
    // A contact from another account can't be marked through this account.
    await service((tx) => tx.execute(sql`select app.student_mark_notifications_read(${ids.subA2}, ${stu!.id})`));
    const rows = await t.admin.execute<{ sub_account_id: string; seen: boolean }>(sql`select sub_account_id, notifications_seen_at is not null as seen from public.member_profiles where contact_id = ${stu!.id}`);
    expect(rows).toEqual([{ sub_account_id: ids.subA1, seen: true }]);
    const [after] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'member_profiles'`);
    expect(after!.n - before!.n).toBe(1); // the profile row's creation only
    const res = await service((tx) => tx.execute<{ n: { unread: number; items: unknown[] } }>(sql`select app.student_notifications(${ids.subA1}, ${stu!.id}) as n`));
    expect(res[0]!.n).toMatchObject({ unread: 0, items: [] });
  });

  it("reputation: the team reads requests with the module, sends with its own permission; contacts answer only through the link functions", async () => {
    const { reputationRequests, reputationSettings } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [c] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Rita", email: "rita@example.com" }).returning());
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(reputationSettings).values({ ...base, reviewUrl: "http://example.com" })))).toBe("23514");
    await as(ids.clientAdmin, (tx) => tx.insert(reputationSettings).values({ ...base, reviewUrl: "https://g.page/r/x/review" }));
    const token = "tok_" + "a".repeat(30);
    // Requests are sent as yourself, in your own account, for that account's contacts.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(reputationRequests).values({ ...base, contactId: c!.id, channel: "email", token, sentBy: ids.ownerA })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(reputationRequests).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, contactId: c!.id, channel: "email", token, sentBy: ids.ownerA })))).toBe("23503");
    const [req] = await as(ids.clientAdmin, (tx) => tx.insert(reputationRequests).values({ ...base, contactId: c!.id, channel: "email", token, sentBy: ids.clientAdmin }).returning());
    // Nobody edits the answers directly; other agencies and anon see nothing.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(reputationRequests).set({ rating: 5 }).where(sql`id = ${req!.id}`)))).toBe("42501");
    expect((await t.admin.select().from(reputationRequests).where(sql`id = ${req!.id}`))[0]!.rating).toBeNull();
    expect(await as(ids.ownerB, (tx) => tx.select().from(reputationRequests))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(reputationSettings))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(reputationRequests)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.select().from(reputationSettings)))).toBe("42501");
    // The link functions: anon may call them, and they only touch that one request.
    const opened = await anon((tx) => tx.execute<{ r: { business: string; rating: number | null } }>(sql`select app.reputation_open(${token}) as r`));
    expect(opened[0]!.r).toMatchObject({ rating: null, has_review_url: true });
    expect(await pgError(anon((tx) => tx.execute(sql`select app.reputation_rate(${token}, 0, '')`)))).toBe("22023");
    await anon((tx) => tx.execute(sql`select app.reputation_rate(${token}, 4, 'Lovely staff')`));
    const link = await anon((tx) => tx.execute<{ u: string }>(sql`select app.reputation_review_link(${token}) as u`));
    expect(link[0]!.u).toBe("https://g.page/r/x/review");
    const [after] = await t.admin.select().from(reputationRequests).where(sql`id = ${req!.id}`);
    expect(after).toMatchObject({ rating: 4, feedback: "Lovely staff" });
    expect(after!.updatedAt.getTime()).toBeGreaterThan(req!.updatedAt.getTime());
    // The rating is audited; opening and clicking aren't.
    const audit = await t.admin.execute<{ action: string }>(sql`select action from public.audit_log where entity_type = 'reputation_requests' and entity_id = ${req!.id} order by created_at`);
    expect(audit.map((a) => a.action)).toEqual(["insert", "update"]);
  });

  it("reviews widget: contacts allow their words once; the team shows only allowed reviews (shown_at only); visitors get shown ones", async () => {
    const { reputationRequests } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [c] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Asha", lastName: "rao", email: "asha.rw@example.com" }).returning());
    const mk = async (token: string) => (await as(ids.clientAdmin, (tx) => tx.insert(reputationRequests).values({ ...base, contactId: c!.id, channel: "email", token, sentBy: ids.clientAdmin }).returning()))[0]!;
    const yes = await mk("rw_yes_" + "a".repeat(25));
    const no = await mk("rw_no_" + "b".repeat(26));
    // Words only after rating, once; the first answer counts.
    expect(await pgError(anon((tx) => tx.execute(sql`select app.reputation_testimonial(${yes.token}, '  ', true)`)))).toBe("22023");
    await anon((tx) => tx.execute(sql`select app.reputation_testimonial(${yes.token}, 'Too early', true)`));
    expect((await t.admin.select().from(reputationRequests).where(sql`id = ${yes.id}`))[0]!.testimonial).toBeNull();
    await anon((tx) => tx.execute(sql`select app.reputation_rate(${yes.token}, 5, '')`));
    await anon((tx) => tx.execute(sql`select app.reputation_testimonial(${yes.token}, 'Wonderful team', true)`));
    await anon((tx) => tx.execute(sql`select app.reputation_testimonial(${yes.token}, 'Changed my mind', false)`));
    await anon((tx) => tx.execute(sql`select app.reputation_rate(${no.token}, 4, '')`));
    await anon((tx) => tx.execute(sql`select app.reputation_testimonial(${no.token}, 'Keep this private', false)`));
    const opened = await anon((tx) => tx.execute<{ r: { has_testimonial: boolean; public_ok: boolean } }>(sql`select app.reputation_open(${yes.token}) as r`));
    expect(opened[0]!.r).toMatchObject({ has_testimonial: true, public_ok: true });
    expect((await t.admin.select().from(reputationRequests).where(sql`id = ${yes.id}`))[0]).toMatchObject({ testimonial: "Wonderful team", publicOk: true });
    // The team changes only shown_at, with "Change review settings", and only for reviews the customer allowed.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(reputationRequests).set({ testimonial: "Edited" }).where(sql`id = ${yes.id}`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(reputationRequests).set({ shownAt: new Date() }).where(sql`id = ${no.id}`)))).toBe("23514");
    expect(await as(ids.ownerB, (tx) => tx.update(reputationRequests).set({ shownAt: new Date() }).where(sql`id = ${yes.id}`).returning())).toEqual([]);
    await as(ids.clientAdmin, (tx) => tx.update(reputationRequests).set({ shownAt: new Date() }).where(sql`id = ${yes.id}`));
    // Visitors see the shown review with first name and initial, nothing else; other accounts and unknown ids give nothing.
    const pub = await anon((tx) => tx.execute<{ r: { business: string; reviews: { name: string; rating: number; text: string }[] } | null }>(sql`select app.public_reviews(${ids.subA1}::uuid, 10) as r`));
    expect(pub[0]!.r!.reviews).toEqual([expect.objectContaining({ name: "Asha R.", rating: 5, text: "Wonderful team" })]);
    expect(Object.keys(pub[0]!.r!.reviews[0]!).sort()).toEqual(["date", "name", "rating", "text"]);
    const none = await anon((tx) => tx.execute<{ r: { reviews: unknown[] } | null }>(sql`select app.public_reviews(${ids.subB1}::uuid, 10) as r`));
    expect(none[0]!.r?.reviews ?? []).toEqual([]);
    const unknown = await anon((tx) => tx.execute<{ r: unknown }>(sql`select app.public_reviews(gen_random_uuid(), 10) as r`));
    expect(unknown[0]!.r).toBeNull();
    // The words, the permission and showing are audited.
    const audit = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'reputation_requests' and entity_id = ${yes.id} and action = 'update'`);
    expect(audit[0]!.n).toBe(3);
  });

  it("community post images: plain https links only, and shown to members through the portal functions", async () => {
    const { communities, communityChannels, communityPosts } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [cm] = await as(ids.clientAdmin, (tx) => tx.insert(communities).values({ ...base, name: "Pictures", status: "published" }).returning());
    const [ch] = await as(ids.clientAdmin, (tx) => tx.insert(communityChannels).values({ ...base, communityId: cm!.id, name: "general" }).returning());
    const post = (imageUrl: string) => as(ids.clientAdmin, (tx) => tx.insert(communityPosts).values({ ...base, communityId: cm!.id, channelId: ch!.id, authorUserId: ids.clientAdmin, body: "x", imageUrl }).returning());
    for (const bad of ["http://example.com/a.png", "javascript:alert(1)", "https://x.com/a b.png", 'https://x.com/"><script>', `https://x.com/${"a".repeat(1000)}`]) {
      expect(await pgError(post(bad))).toBe("23514");
    }
    const [ok] = await post("https://cdn.example.com/a.png");
    expect(ok!.imageUrl).toBe("https://cdn.example.com/a.png");
    // The feed and single-post functions carry it (still server-only).
    const fn = sql`select app.community_post(${ids.subA1}, ${ids.subA1}, ${ok!.id})`;
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(fn)))).toBe("42501");
    const def = await t.admin.execute<{ d: string }>(sql`select string_agg(pg_get_functiondef(p.oid), ' ') as d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname in ('community_feed_page_v2', 'community_post_card', 'community_post')`);
    // The feed carries it twice since Community Phase 1 (its posts, through community_post_card since Phase 2, and
    // the channel's pinned post), the single post once.
    expect(def[0]!.d.match(/'image_url', p\.image_url/g)).toHaveLength(3);
  });

  it("community events: moderators manage them in their own account; members read them through the portal only", async () => {
    const { communities, communityEvents } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [cm] = await as(ids.clientAdmin, (tx) => tx.insert(communities).values({ ...base, name: "Events circle", status: "published" }).returning());
    const startsAt = new Date(Date.now() + 3_600_000);
    const [ev] = await as(ids.clientAdmin, (tx) => tx.insert(communityEvents).values({ ...base, communityId: cm!.id, title: "Live call", startsAt }).returning());
    expect(ev!.durationMinutes).toBe(60);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityEvents).values({ ...base, communityId: cm!.id, title: "Too short", startsAt, durationMinutes: 1 })))).toBe("23514");
    // Another account (even of the same agency) can't hang events on this community.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(communityEvents).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, communityId: cm!.id, title: "x", startsAt })))).toBe("23503");
    expect(await as(ids.ownerB, (tx) => tx.select().from(communityEvents))).toEqual([]);
    expect(await pgError(anon((tx) => tx.select().from(communityEvents)))).toBe("42501");
    // The portal function is for the server only.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_events(${ids.subA1}, ${ids.subA1})`)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.student_events(${ids.subA1}, ${ids.subA1})`)))).toBe("42501");
    const res = await service((tx) => tx.execute<{ e: { events: unknown[] } }>(sql`select app.student_events(${ids.subA1}, ${ids.subA1}) as e`));
    expect(res[0]!.e.events).toEqual([]);
    // Edits keep updated_at fresh and are audited.
    await as(ids.clientAdmin, (tx) => tx.update(communityEvents).set({ title: "Live call (moved)" }).where(eq(communityEvents.id, ev!.id)));
    const [after] = await as(ids.clientAdmin, (tx) => tx.select().from(communityEvents).where(eq(communityEvents.id, ev!.id)));
    expect(after!.updatedAt.getTime()).toBeGreaterThanOrEqual(ev!.updatedAt.getTime());
    const [audit] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'community_events'`);
    expect(audit!.n).toBe(2);
    // Reminder emails: only the jobs runner (app_service) finds and records them; nobody writes the table directly.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(communityEvents).set({ reminders: ["2d"] }).where(eq(communityEvents.id, ev!.id))))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(communityEvents).set({ origin: "javascript:alert(1)" }).where(eq(communityEvents.id, ev!.id))))).toBe("23514");
    for (const q of [sql`select * from app.community_event_reminders_due(10)`, sql`select app.community_event_mark_reminder(${ev!.id}, ${ids.subA1}, '1h')`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
    }
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`insert into public.community_event_reminders (agency_id, sub_account_id, event_id, contact_id, kind) values (${ids.agencyA}, ${ids.subA1}, ${ev!.id}, ${ids.subA1}, '1h')`)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select * from public.community_event_reminders`)))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.execute(sql`select * from public.community_event_reminders`))).toEqual([]);
    // Which events the reminders were finished for (1533): the account's team reads it, only the server writes it.
    await t.admin.execute(sql`insert into public.community_event_reminder_checks (agency_id, sub_account_id, event_id, kind, occurs_at) values (${ids.agencyA}, ${ids.subA1}, ${ev!.id}, '1h', now())`);
    const checks = sql`select event_id from public.community_event_reminder_checks`;
    expect(await as(ids.clientAdmin, (tx) => tx.execute(checks))).toEqual([{ event_id: ev!.id }]);
    expect(await as(ids.ownerB, (tx) => tx.execute(checks))).toEqual([]);
    expect(await pgError(anon((tx) => tx.execute(checks)))).toBe("42501");
    for (const q of [sql`insert into public.community_event_reminder_checks (agency_id, sub_account_id, event_id, kind, occurs_at) values (${ids.agencyA}, ${ids.subA1}, ${ev!.id}, '1d', now())`, sql`update public.community_event_reminder_checks set checked_at = now()`, sql`delete from public.community_event_reminder_checks`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    }
    // An account's id with another agency's: refused by the composite foreign key.
    expect(await pgError(t.admin.execute(sql`insert into public.community_event_reminder_checks (agency_id, sub_account_id, event_id, kind, occurs_at) values (${ids.agencyB}, ${ids.subA1}, ${ev!.id}, '1d', now())`))).toBe("23503");
  });

  it("module unlock notices: the team reads them; only the jobs runner finds and records them", async () => {
    const { courses, courseModules, courseLessons, courseEnrollments } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [course] = await as(ids.clientAdmin, (tx) => tx.insert(courses).values({ ...base, title: "Drip course", status: "published" }).returning());
    expect(course!.unlockEmails).toBe(true);
    const [m] = await as(ids.clientAdmin, (tx) => tx.insert(courseModules).values({ ...base, courseId: course!.id, title: "Week 2", position: 0, dripDays: 7 }).returning());
    await as(ids.clientAdmin, (tx) => tx.insert(courseLessons).values({ ...base, courseId: course!.id, moduleId: m!.id, title: "Week 2 lesson" }));
    const [stu] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Uma", email: "uma@example.com" }).returning());
    const [enr] = await as(ids.clientAdmin, (tx) => tx.insert(courseEnrollments).values({ ...base, courseId: course!.id, contactId: stu!.id }).returning());
    await t.admin.execute(sql`update public.course_enrollments set enrolled_at = now() - interval '7 days 1 hour' where id = ${enr!.id}`);
    for (const q of [sql`select * from app.module_unlocks_due(10)`, sql`select app.module_unlock_mark(${enr!.id}, ${m!.id})`, sql`select app.student_save_notify_unlocks(${ids.subA1}, ${stu!.id}, false)`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
    }
    const due = await service((tx) => tx.execute<{ enrollment_id: string }>(sql`select * from app.module_unlocks_due(500)`));
    expect(due.map((r) => r.enrollment_id)).toContain(enr!.id);
    expect(await service((tx) => tx.execute(sql`select app.module_unlock_mark(${enr!.id}, ${m!.id}) as ok`))).toEqual([{ ok: true }]);
    expect(await as(ids.clientAdmin, (tx) => tx.execute(sql`select module_id from public.module_unlock_notices where enrollment_id = ${enr!.id}`))).toEqual([{ module_id: m!.id }]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`insert into public.module_unlock_notices (agency_id, sub_account_id, enrollment_id, module_id) values (${ids.agencyA}, ${ids.subA1}, ${enr!.id}, ${m!.id})`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`delete from public.module_unlock_notices`)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select * from public.module_unlock_notices`)))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.execute(sql`select * from public.module_unlock_notices`))).toEqual([]);
    // Deleting the course removes its notices (audited).
    await as(ids.clientAdmin, (tx) => tx.delete(courses).where(eq(courses.id, course!.id)));
    const [audit] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'module_unlock_notices' and action = 'delete'`);
    expect(audit!.n).toBe(1);
  });

  it("scheduled community posts: the team's own account only, posted as yourself or a teammate, only the jobs runner posts them", async () => {
    const { communities, communityChannels, communityScheduledPosts, subAccountMembers } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [cm] = await as(ids.clientAdmin, (tx) => tx.insert(communities).values({ ...base, name: "Scheduled circle", status: "published" }).returning());
    const [ch] = await as(ids.clientAdmin, (tx) => tx.insert(communityChannels).values({ ...base, communityId: cm!.id, name: "General" }).returning());
    const publishAt = new Date(Date.now() + 3_600_000);
    const row = { ...base, communityId: cm!.id, channelId: ch!.id, body: "Soon", publishAt };
    const [sp] = await as(ids.clientAdmin, (tx) => tx.insert(communityScheduledPosts).values({ ...row, authorUserId: ids.clientAdmin }).returning());
    // Only as yourself (owners and admins also as someone on the team: 1496, community-post-as.test.ts), only in your
    // account, only with the Community module.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityScheduledPosts).values({ ...row, authorUserId: ids.ownerB })))).toBe("42501");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(communityScheduledPosts).values({ ...row, authorUserId: ids.clientUser })))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.select().from(communityScheduledPosts))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(communityScheduledPosts))).toEqual([]);
    // Posts, comments and the rest belong to their community's account (they used to only check the account on the row).
    const { communityPosts: cp, communityComments: cc } = await import("../src/schema");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(cp).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, communityId: cm!.id, channelId: ch!.id, authorUserId: ids.ownerA, body: "x" })))).toBe("23503");
    const [p0] = await as(ids.clientAdmin, (tx) => tx.insert(cp).values({ ...base, communityId: cm!.id, channelId: ch!.id, authorUserId: ids.clientAdmin, body: "y" }).returning());
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(cc).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, postId: p0!.id, authorUserId: ids.ownerA, body: "x" })))).toBe("23503");
    await as(ids.clientAdmin, (tx) => tx.delete(cp).where(eq(cp.id, p0!.id)));
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(communityScheduledPosts).values({ ...row, subAccountId: ids.subA2, authorUserId: ids.ownerA })))).toBe("23503");
    expect(await pgError(anon((tx) => tx.select().from(communityScheduledPosts)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityScheduledPosts).values({ ...row, body: "", authorUserId: ids.clientAdmin })))).toBe("23514");
    // A teammate given the Community module (which includes moderating, as for posts) sees and manages them.
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "community"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect((await as(ids.clientUser, (tx) => tx.select().from(communityScheduledPosts))).map((r) => r.id)).toEqual([sp!.id]);
    const [mine] = await as(ids.clientUser, (tx) => tx.insert(communityScheduledPosts).values({ ...row, authorUserId: ids.clientUser }).returning());
    expect(await as(ids.clientUser, (tx) => tx.delete(communityScheduledPosts).where(eq(communityScheduledPosts.id, mine!.id)).returning())).toHaveLength(1);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    // Edits keep updated_at fresh and everything is audited.
    await as(ids.clientAdmin, (tx) => tx.update(communityScheduledPosts).set({ body: "Soon (edited)" }).where(eq(communityScheduledPosts.id, sp!.id)));
    const [after] = await t.admin.select().from(communityScheduledPosts).where(eq(communityScheduledPosts.id, sp!.id));
    expect(after!.updatedAt.getTime()).toBeGreaterThanOrEqual(sp!.updatedAt.getTime());
    const [audit] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'community_scheduled_posts'`);
    expect(audit!.n).toBe(4);
    // Posting them is for the jobs runner only.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.community_publish_due(10)`)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(sql`select app.community_publish_due(10)`)))).toBe("42501");
    await t.admin.update(communityScheduledPosts).set({ publishAt: new Date(Date.now() - 60_000) }).where(eq(communityScheduledPosts.id, sp!.id));
    const [r] = await service((tx) => tx.execute<{ n: number }>(sql`select app.community_publish_due(10) as n`));
    expect(r!.n).toBe(1);
    const [posted] = await t.admin.execute<{ author_user_id: string; body: string }>(sql`select author_user_id, body from public.community_posts where community_id = ${cm!.id}`);
    expect(posted).toEqual({ author_user_id: ids.clientAdmin, body: "Soon (edited)" });
    expect(await t.admin.select().from(communityScheduledPosts)).toEqual([]);
  });

  it("pending community posts: only the portal's server function writes them; the team sees and decides in its own account", async () => {
    const { communities, communityChannels, communityMembers, communityPendingPosts, contacts } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [cm] = await as(ids.clientAdmin, (tx) => tx.insert(communities).values({ ...base, name: "Checked circle", status: "published", postApproval: true }).returning());
    const [ch] = await as(ids.clientAdmin, (tx) => tx.insert(communityChannels).values({ ...base, communityId: cm!.id, name: "General" }).returning());
    const [who] = await as(ids.clientAdmin, (tx) => tx.insert(contacts).values({ ...base, firstName: "Waiting" }).returning());
    await t.admin.insert(communityMembers).values({ ...base, communityId: cm!.id, contactId: who!.id });
    const row = { ...base, communityId: cm!.id, channelId: ch!.id, authorContactId: who!.id, body: "Let me in" };
    // Nobody signed in writes them, even the account's admin; anon can't read.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityPendingPosts).values(row)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.select().from(communityPendingPosts)))).toBe("42501");
    // The portal's functions are for the server only.
    const submit = sql`select app.community_submit_post(${ids.subA1}::uuid, ${who!.id}::uuid, ${ch!.id}::uuid, 'T', 'Hello', null) as r`;
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(submit)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(submit)))).toBe("42501");
    for (const f of [sql`app.student_pending_posts(${ids.subA1}::uuid, ${who!.id}::uuid, ${cm!.id}::uuid)`, sql`app.community_delete_own_pending(${ids.subA1}::uuid, ${who!.id}::uuid, ${who!.id}::uuid)`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select ${f}`)))).toBe("42501");
    }
    const [rRow] = await service((tx) => tx.execute<{ r: { id: string; pending: boolean } }>(submit));
    const r = rRow!.r;
    expect(r.pending).toBe(true);
    // The old function can't skip the queue.
    const [directRow] = await service((tx) => tx.execute<{ id: string | null }>(sql`select app.community_create_post(${ids.subA1}::uuid, ${who!.id}::uuid, ${ch!.id}::uuid, 'T', 'Skip', null) as id`));
    const direct = directRow!.id;
    expect(direct).toBeNull();
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(communityPendingPosts).set({ body: "edited" }).where(eq(communityPendingPosts.id, r.id))))).toBe("42501");
    // Other accounts and teammates without the module see nothing, can't decline and can't approve.
    expect(await as(ids.ownerB, (tx) => tx.select().from(communityPendingPosts))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(communityPendingPosts))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.delete(communityPendingPosts).where(eq(communityPendingPosts.id, r.id)).returning())).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.delete(communityPendingPosts).where(eq(communityPendingPosts.id, r.id)).returning())).toEqual([]);
    const approve = sql`select app.community_approve_post(${ids.subA1}::uuid, ${r.id}::uuid) as id`;
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(approve)))).toBe("42501");
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(approve)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(approve)))).toBe("42501");
    // The account's admin sees it and approves it: it becomes the member's post.
    expect((await as(ids.clientAdmin, (tx) => tx.select().from(communityPendingPosts))).map((x) => x.id)).toEqual([r.id]);
    const [postIdRow] = await as(ids.clientAdmin, (tx) => tx.execute<{ id: string }>(approve));
    const postId = postIdRow!.id;
    const [posted] = await t.admin.execute<{ author_contact_id: string; body: string }>(sql`select author_contact_id, body from public.community_posts where id = ${postId}`);
    expect(posted).toEqual({ author_contact_id: who!.id, body: "Hello" });
    // Approving the same one again does nothing; declining is a delete under RLS. All of it is audited.
    const [againRow] = await as(ids.clientAdmin, (tx) => tx.execute<{ id: string | null }>(approve));
    const again = againRow!.id;
    expect(again).toBeNull();
    const [r2Row] = await service((tx) => tx.execute<{ r: { id: string } }>(submit));
    const r2 = r2Row!.r;
    expect(await as(ids.clientAdmin, (tx) => tx.delete(communityPendingPosts).where(eq(communityPendingPosts.id, r2.id)).returning())).toHaveLength(1);
    const [audit] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'community_pending_posts'`);
    expect(audit!.n).toBe(4);
    // A pending post belongs to its community's account.
    expect(await pgError(t.admin.insert(communityPendingPosts).values({ ...row, subAccountId: ids.subA2 }))).toBe("23503");
  });

  it("group join requests: only the portal's server functions write them; the team sees and decides in its own account", async () => {
    const { communities, communityJoinRequests, communityMembers, contacts, courseEnrollments, courses } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [grp] = await as(ids.clientAdmin, (tx) => tx.insert(communities).values({ ...base, name: "Ask circle", status: "published", joinMode: "request", joinQuestions: ["Why?"] }).returning());
    // Only groups without a course (and the main community, from the About page: 0989) can be joined this way.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communities).values({ ...base, name: "Course-ish", courseId: crypto.randomUUID(), joinMode: "open" })))).toBe("23514");
    // A contact with portal access (a published course).
    const [who] = await as(ids.clientAdmin, (tx) => tx.insert(contacts).values({ ...base, firstName: "Asker" }).returning());
    const [co] = await as(ids.clientAdmin, (tx) => tx.insert(courses).values({ ...base, title: "Join access", status: "published" }).returning());
    await t.admin.insert(courseEnrollments).values({ ...base, courseId: co!.id, contactId: who!.id });
    const row = { ...base, communityId: grp!.id, contactId: who!.id };
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityJoinRequests).values(row)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.select().from(communityJoinRequests)))).toBe("42501");
    const join = sql`select app.student_join_group(${ids.subA1}::uuid, ${who!.id}::uuid, ${grp!.id}::uuid, array['Because']) as r`;
    for (const q of [join, sql`select app.student_join_info(${ids.subA1}::uuid, ${who!.id}::uuid, ${grp!.id}::uuid)`, sql`select app.student_cancel_join(${ids.subA1}::uuid, ${who!.id}::uuid, ${grp!.id}::uuid)`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
    }
    const [res] = await service((tx) => tx.execute<{ r: string }>(join));
    expect(res!.r).toBe("requested");
    const [req] = await t.admin.select().from(communityJoinRequests).where(eq(communityJoinRequests.contactId, who!.id));
    expect(req).toMatchObject({ questions: ["Why?"], answers: ["Because"] });
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(communityJoinRequests).set({ answers: ["edited"] }).where(eq(communityJoinRequests.id, req!.id))))).toBe("42501");
    // Other accounts and teammates without the module see nothing and can't decide.
    expect(await as(ids.ownerB, (tx) => tx.select().from(communityJoinRequests))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(communityJoinRequests))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.delete(communityJoinRequests).where(eq(communityJoinRequests.id, req!.id)).returning())).toEqual([]);
    const approve = sql`select app.community_approve_join(${ids.subA1}::uuid, ${req!.id}::uuid) as id`;
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(approve)))).toBe("42501");
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(approve)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.execute(approve)))).toBe("42501");
    // The admin approves: a member of the group.
    const [ok] = await as(ids.clientAdmin, (tx) => tx.execute<{ id: string }>(approve));
    expect(ok!.id).toBe(who!.id);
    const [m] = await t.admin.select().from(communityMembers).where(and(eq(communityMembers.communityId, grp!.id), eq(communityMembers.contactId, who!.id)));
    expect(m).toMatchObject({ contactId: who!.id, status: "active", source: "join" });
    const [audit] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'community_join_requests'`);
    expect(audit!.n).toBe(2);
    // A request belongs to its group's account.
    expect(await pgError(t.admin.insert(communityJoinRequests).values({ ...row, subAccountId: ids.subA2 }))).toBe("23503");
  });

  it("member chat: private to the two members; nobody signed in reads or writes it; only the server's portal functions", async () => {
    const { communities, contacts } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [a, b] = await as(ids.clientAdmin, (tx) => tx.insert(contacts).values([{ ...base, firstName: "Chat A" }, { ...base, firstName: "Chat B" }]).returning());
    const [lo, hi] = [a!.id, b!.id].sort();
    // Only the main community can turn it on.
    const [grp] = await as(ids.clientAdmin, (tx) => tx.insert(communities).values({ ...base, name: "Chat group", kind: "group" }).returning());
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(communities).set({ memberChat: true }).where(eq(communities.id, grp!.id))))).toBe("23514");
    // The tables: no policies at all, so even the account's admin and the agency owner can't read or write them.
    for (const who of [ids.clientAdmin, ids.ownerA]) {
      for (const q of [sql`select * from public.member_chats`, sql`select * from public.member_chat_messages`, sql`select * from public.member_blocks`]) {
        expect(await pgError(as(who, (tx) => tx.execute(q)))).toBe("42501");
      }
    }
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`insert into public.member_chats (agency_id, sub_account_id, contact_a, contact_b) values (${ids.agencyA}, ${ids.subA1}, ${lo}, ${hi})`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`insert into public.member_blocks (agency_id, sub_account_id, contact_id, blocked_contact_id) values (${ids.agencyA}, ${ids.subA1}, ${a!.id}, ${b!.id})`)))).toBe("42501");
    for (const q of [sql`select * from public.member_chats`, sql`select * from public.member_chat_messages`, sql`select * from public.member_blocks`]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
    }
    // The portal functions are for the server only (after it checks the signed student session).
    const fns = [
      sql`select app.student_chats(${ids.subA1}, ${a!.id})`,
      sql`select app.student_chat_unread(${ids.subA1}, ${a!.id})`,
      sql`select app.student_chat(${ids.subA1}, ${a!.id}, ${b!.id})`,
      sql`select app.student_send_chat(${ids.subA1}, ${a!.id}, ${b!.id}, 'hi')`,
      sql`select app.student_block_member(${ids.subA1}, ${a!.id}, ${b!.id}, true)`,
      sql`select app.member_chat_notice(${ids.subA1})`,
      sql`select app.member_can_chat(${ids.subA1}, ${a!.id}, ${b!.id})`,
      sql`select app.member_chat_on(${ids.subA1})`,
    ];
    for (const q of fns) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
    }
    // Off by default: the server's portal call reports it off.
    const [r] = await service((tx) => tx.execute<{ u: number | null }>(sql`select app.student_chat_unread(${ids.subA1}, ${a!.id}) as u`));
    expect(r!.u).toBeNull();
  });

  it("members post, comment and like through the portal; the team posts as itself; counters stay in step", async () => {
    const { communities, communityChannels, communityMembers, communityPosts, communityComments, communityLikes } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(communities).values({ ...base, name: "x" })))).toBe("42501");
    const [cm] = await as(ids.clientAdmin, (tx) => tx.insert(communities).values({ ...base, name: "Mums Circle", status: "published" }).returning());
    const [general] = await as(ids.clientAdmin, (tx) => tx.insert(communityChannels).values({ ...base, communityId: cm!.id, name: "General" }).returning());
    const [news] = await as(ids.clientAdmin, (tx) => tx.insert(communityChannels).values({ ...base, communityId: cm!.id, name: "Announcements", teamOnly: true }).returning());
    const [mem] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Meena", lastName: "Rao", email: "meena.c@example.com" }).returning());
    const [out] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Out", email: "out@example.com" }).returning());
    await as(ids.clientAdmin, (tx) => tx.insert(communityMembers).values({ ...base, communityId: cm!.id, contactId: mem!.id }));
    expect((await service((tx) => tx.execute<{ contact_id: string }>(sql`select * from app.student_lookup(${ids.subA1}, 'meena.c@example.com')`)))[0]!.contact_id).toBe(mem!.id);

    // Team posts as themselves only.
    const [teamPost] = await as(ids.clientAdmin, (tx) => tx.insert(communityPosts).values({ ...base, communityId: cm!.id, channelId: news!.id, authorUserId: ids.clientAdmin, body: "Welcome!" }).returning());
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityPosts).values({ ...base, communityId: cm!.id, channelId: general!.id, authorContactId: mem!.id, body: "fake" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(communityPosts).set({ likeCount: 99 })))).toBe("42501");

    const call = <T>(q: ReturnType<typeof sql>) => service((tx) => tx.execute<{ r: T }>(sql`select ${q} as r`)).then((rows) => rows[0]!.r);
    expect(await call(sql`app.community_create_post(${ids.subA1}, ${mem!.id}, ${news!.id}, null, 'hi')`)).toBeNull(); // team-only channel
    expect(await call(sql`app.community_create_post(${ids.subA1}, ${out!.id}, ${general!.id}, null, 'hi')`)).toBeNull(); // not a member
    const postId = await call<string>(sql`app.community_create_post(${ids.subA1}, ${mem!.id}, ${general!.id}, 'First week', 'Hello everyone!')`);
    await call(sql`app.community_add_comment(${ids.subA1}, ${mem!.id}, ${teamPost!.id}, 'Thank you!')`);
    expect(await call(sql`app.community_toggle_like(${ids.subA1}, ${mem!.id}, ${teamPost!.id})`)).toBe(true);
    const feed = await call<{ posts: { id: string; like_count: number; comment_count: number; liked: boolean; author: { name: string; team: boolean } }[] }>(sql`app.community_feed(${ids.subA1}, ${mem!.id}, ${cm!.id}, null, 20)`);
    const tp = feed.posts.find((p) => p.id === teamPost!.id)!;
    expect(tp).toMatchObject({ like_count: 1, comment_count: 1, liked: true, author: { team: true } });
    expect(feed.posts.find((p) => p.id === postId)!.author).toMatchObject({ name: "Meena R", team: false });
    expect(await call(sql`app.community_feed(${ids.subA1}, ${out!.id}, ${cm!.id}, null, 20)`)).toBeNull();
    expect(await call(sql`app.community_toggle_like(${ids.subA1}, ${mem!.id}, ${teamPost!.id})`)).toBe(false);
    expect((await t.admin.select().from(communityPosts).where(eq(communityPosts.id, teamPost!.id)))[0]!.likeCount).toBe(0);
    // 1151: members edit their own posts and comments through the portal's functions only.
    expect(await call(sql`app.community_edit_own_post(${ids.subA1}, ${out!.id}, ${postId}, null, 'x')`)).toBeNull();
    expect(await call(sql`app.community_edit_own_post(${ids.subA1}, ${mem!.id}, ${postId}, 'First week', 'Hello all!')`)).toBe("saved");
    expect((await t.admin.select().from(communityPosts).where(eq(communityPosts.id, postId)))[0]!.editedAt).toBeInstanceOf(Date);
    const [ownComment] = await t.admin.select().from(communityComments).where(eq(communityComments.postId, teamPost!.id));
    expect(await call(sql`app.community_edit_own_comment(${ids.subA1}, ${out!.id}, ${ownComment!.id}, 'x')`)).toBeNull();
    expect(await call(sql`app.community_edit_own_comment(${ids.subA1}, ${mem!.id}, ${ownComment!.id}, 'Thanks!')`)).toBe("saved");
    for (const fn of [sql`app.community_edit_own_post(${ids.subA1}::uuid, ${mem!.id}::uuid, ${postId}::uuid, null::text, 'x'::text)`, sql`app.community_edit_own_comment(${ids.subA1}::uuid, ${mem!.id}::uuid, ${ownComment!.id}::uuid, 'x'::text)`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select ${fn}`)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select ${fn}`)))).toBe("42501");
    }
    // 1152: likes on comments go through the portal's function only; the team reads them in its own account.
    const { communityCommentLikes } = await import("../src/schema");
    expect(await call(sql`app.community_toggle_comment_like(${ids.subA1}, ${out!.id}, ${ownComment!.id})`)).toBeNull();
    expect(await call(sql`app.community_toggle_comment_like(${ids.subA1}, ${mem!.id}, ${ownComment!.id})`)).toBe(true);
    expect((await t.admin.select().from(communityComments).where(eq(communityComments.id, ownComment!.id)))[0]!.likeCount).toBe(1);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(communityCommentLikes))).toHaveLength(1);
    expect(await as(ids.ownerB, (tx) => tx.select().from(communityCommentLikes))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityCommentLikes).values({ ...base, commentId: ownComment!.id, contactId: out!.id })))).toBe("42501");
    expect(await as(ids.clientAdmin, (tx) => tx.delete(communityCommentLikes).returning())).toEqual([]);
    for (const fn of [sql`app.community_toggle_comment_like(${ids.subA1}::uuid, ${mem!.id}::uuid, ${ownComment!.id}::uuid)`, sql`app.community_comment_like_counts()`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select ${fn}`)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select ${fn}`)))).toBe("42501");
    }
    // 1153: members reply through the portal's function, the team with its own insert (RLS); the database keeps a reply
    // on the answered comment's post, one level deep.
    const reply = await call<string>(sql`app.community_reply_comment(${ids.subA1}, ${mem!.id}, ${ownComment!.id}, 'Same here')`);
    expect((await t.admin.select().from(communityComments).where(eq(communityComments.id, reply)))[0]!.parentId).toBe(ownComment!.id);
    expect(await call(sql`app.community_reply_comment(${ids.subA1}, ${out!.id}, ${ownComment!.id}, 'Hi')`)).toBeNull();
    expect(await call(sql`app.community_reply_comment(${ids.subB1}, ${mem!.id}, ${ownComment!.id}, 'Hi')`)).toBeNull();
    const [teamReply] = await as(ids.clientAdmin, (tx) =>
      tx.insert(communityComments).values({ ...base, postId: teamPost!.id, parentId: reply, authorUserId: ids.clientAdmin, body: "Thanks both" }).returning(),
    );
    expect(teamReply!.parentId).toBe(ownComment!.id);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityComments).values({ ...base, postId, parentId: ownComment!.id, authorUserId: ids.clientAdmin, body: "x" })))).toBe("22023");
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(communityComments).values({ agencyId: ids.agencyB, subAccountId: ids.subB1, postId: teamPost!.id, parentId: ownComment!.id, authorUserId: ids.ownerB, body: "x" })))).not.toBeNull();
    for (const fn of [sql`app.community_reply_comment(${ids.subA1}::uuid, ${mem!.id}::uuid, ${ownComment!.id}::uuid, 'x'::text)`, sql`app.community_comment_thread()`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select ${fn}`)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select ${fn}`)))).toBe("42501");
    }
    // 1154: follows are written only by the portal's function; the team reads them in its own account.
    const { communityPostFollows } = await import("../src/schema");
    expect(await call(sql`app.community_follow_post(${ids.subA1}, ${out!.id}, ${teamPost!.id}, true)`)).toBeNull();
    expect(await call(sql`app.community_follow_post(${ids.subB1}, ${mem!.id}, ${teamPost!.id}, true)`)).toBeNull();
    expect(await call(sql`app.community_follow_post(${ids.subA1}, ${mem!.id}, ${teamPost!.id}, false)`)).toBe(false);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(communityPostFollows))).toHaveLength(1);
    expect(await as(ids.ownerB, (tx) => tx.select().from(communityPostFollows))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityPostFollows).values({ ...base, postId: teamPost!.id, contactId: out!.id, following: true })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(communityPostFollows).set({ following: true })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(communityPostFollows)))).toBe("42501");
    const fn = sql`app.community_follow_post(${ids.subA1}::uuid, ${mem!.id}::uuid, ${teamPost!.id}::uuid, true)`;
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select ${fn}`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select ${fn}`)))).toBe("42501");
    expect(await call(sql`app.community_delete_own(${ids.subA1}, ${out!.id}, 'post', ${postId})`)).toBe(false);
    expect(await call(sql`app.community_delete_own(${ids.subA1}, ${mem!.id}, 'post', ${postId})`)).toBe(true);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(communityLikes).values({ ...base, postId: teamPost!.id, contactId: mem!.id })))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select().from(communityComments))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.community_feed(${ids.subA1}, ${mem!.id}, ${cm!.id}, null, 20)`)))).toBe("42501");
  });
});

describe("community groups", () => {
  it("a course's group follows enrollment; the general community opens to anyone with access; locked items stay locked", async () => {
    const { communities, courses, courseEnrollments } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const call = <T>(q: ReturnType<typeof sql>) => service((tx) => tx.execute<{ r: T }>(sql`select ${q} as r`)).then((rows) => rows[0]!.r);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [course] = await as(ids.clientAdmin, (tx) => tx.insert(courses).values({ ...base, title: "Groups course", status: "published" }).returning());
    const [group] = await as(ids.clientAdmin, (tx) => tx.select().from(communities).where(eq(communities.courseId, course!.id)));
    expect(group).toMatchObject({ kind: "group", status: "published", name: "Groups course" });
    const generalId = await call<string>(sql`app.ensure_general_community(${ids.subA1})`);
    const [stu] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Gita", email: "gita.g@example.com" }).returning());

    // Locked: no access to the group or the general community.
    expect(await call(sql`app.community_feed(${ids.subA1}, ${stu!.id}, ${group!.id}, null, 20)`)).toBeNull();
    expect(await call(sql`app.community_feed(${ids.subA1}, ${stu!.id}, ${generalId}, null, 20)`)).toBeNull();
    // Another account's portal can't open it either.
    expect(await call(sql`app.community_feed(${ids.subB1}, ${stu!.id}, ${group!.id}, null, 20)`)).toBeNull();

    const [en] = await as(ids.clientAdmin, (tx) => tx.insert(courseEnrollments).values({ ...base, courseId: course!.id, contactId: stu!.id }).returning());
    expect(await call(sql`app.community_feed(${ids.subA1}, ${stu!.id}, ${group!.id}, null, 20)`)).not.toBeNull();
    expect(await call(sql`app.community_feed(${ids.subA1}, ${stu!.id}, ${generalId}, null, 20)`)).not.toBeNull();
    await as(ids.clientAdmin, (tx) => tx.update(courseEnrollments).set({ status: "revoked" }).where(eq(courseEnrollments.id, en!.id)));
    expect(await call(sql`app.community_feed(${ids.subA1}, ${stu!.id}, ${group!.id}, null, 20)`)).toBeNull();

    // The general community can't be tied to a course; staff in other agencies can't see any of it.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(communities).set({ courseId: course!.id }).where(eq(communities.id, generalId))))).toBe("23514");
    expect(await as(ids.ownerB, (tx) => tx.select().from(communities).where(eq(communities.subAccountId, ids.subA1)))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_space(${ids.subA1}, ${stu!.id})`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.ensure_general_community(${ids.subA1})`)))).toBe("42501");
  });
});

describe("member profiles", () => {
  it("members write their own profile only through the portal; the team with the community module can read it", async () => {
    const { courses, courseEnrollments, memberProfiles } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const call = <T>(q: ReturnType<typeof sql>) => service((tx) => tx.execute<{ r: T }>(sql`select ${q} as r`)).then((rows) => rows[0]!.r);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [course] = await as(ids.clientAdmin, (tx) => tx.insert(courses).values({ ...base, title: "Profiles course", status: "published" }).returning());
    const [stu] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Hema", lastName: "Iyer", email: "hema.i@example.com" }).returning());
    const [outsider] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Out", email: "out.x@example.com" }).returning());

    // No access, no profile; with access, saved through the portal function.
    expect(await call(sql`app.student_save_profile(${ids.subA1}, ${outsider!.id}, 'hi', null, true, true)`)).toBe(false);
    await as(ids.clientAdmin, (tx) => tx.insert(courseEnrollments).values({ ...base, courseId: course!.id, contactId: stu!.id }));
    expect(await call(sql`app.student_save_profile(${ids.subA1}, ${stu!.id}, 'Yoga teacher', 'https://hema.in', true, false)`)).toBe(true);
    // Another account's portal can't write it.
    expect(await call(sql`app.student_save_profile(${ids.subB1}, ${stu!.id}, 'x', null, true, true)`)).toBe(false);

    expect(await as(ids.clientAdmin, (tx) => tx.select().from(memberProfiles).where(eq(memberProfiles.contactId, stu!.id)))).toEqual([expect.objectContaining({ bio: "Yoga teacher", notifyAnnouncements: false })]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(memberProfiles).where(eq(memberProfiles.contactId, stu!.id)))).toEqual([]);
    const noCommunity = await t.createUser("no-community@example.com");
    await as(ids.ownerA, (tx) => tx.insert(subAccountMembers).values({ ...base, userId: noCommunity, role: "user", modules: ["contacts"] }));
    expect(await as(noCommunity, (tx) => tx.select().from(memberProfiles))).toEqual([]);

    // Nobody writes the table directly, and only the server can call the portal functions.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(memberProfiles).set({ bio: "edited" }).where(eq(memberProfiles.contactId, stu!.id))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(memberProfiles).values({ ...base, contactId: outsider!.id, bio: "x" })))).toBe("42501");
    for (const q of [
      sql`select app.student_save_profile(${ids.subA1}, ${stu!.id}, 'x', null, true, true)`,
      sql`select app.student_leaderboard(${ids.subA1}, ${stu!.id}, 'all')`,
      sql`select app.student_members(${ids.subA1}, ${stu!.id}, null, 10)`,
      sql`select app.community_reply_notice(gen_random_uuid())`,
    ]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    }
    // The directory shows the name members see, never emails.
    const dir = await call<{ members: Record<string, unknown>[] }>(sql`app.student_members(${ids.subA1}, ${stu!.id}, 'Hema', 10)`);
    expect(dir.members.find((m) => m.contact_id === stu!.id)).toMatchObject({ name: "Hema I", bio: "Yoga teacher" });
    expect(JSON.stringify(dir)).not.toContain("@example.com");
  });
});

describe("projects", () => {
  it("the team runs the board; the client sees it and ticks only their own tasks; internal notes stay with the team", async () => {
    const { projects, projectNotes, projectPhases, projectTasks } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const portalClient = await t.createUser("portal-client@example.com");
    await as(ids.ownerA, (tx) => tx.insert(subAccountMembers).values({ ...base, userId: portalClient, role: "user", modules: ["onboarding"] }));

    // Without the projects module nobody can create one.
    expect(await pgError(as(portalClient, (tx) => tx.insert(projects).values({ ...base, name: "x" })))).toBe("42501");
    const [project] = await as(ids.ownerA, (tx) => tx.insert(projects).values({ ...base, name: "Webinar funnel", funnelType: "free_webinar" }).returning());
    await as(ids.ownerA, (tx) => tx.insert(projectNotes).values({ ...base, projectId: project!.id, notes: "Client is price sensitive" }));
    const [phase] = await as(ids.ownerA, (tx) => tx.insert(projectPhases).values({ ...base, projectId: project!.id, name: "Onboarding", dueAfter: "onboarding", dueDays: 3 }).returning());
    const [clientTask, teamTask] = await as(ids.ownerA, (tx) =>
      tx
        .insert(projectTasks)
        .values([
          { ...base, projectId: project!.id, phaseId: phase!.id, name: "Fill in the worksheet", owner: "client", isOnboarding: true },
          { ...base, projectId: project!.id, phaseId: phase!.id, name: "Market research", owner: "team", position: 1 },
        ])
        .returning(),
    );
    // A due rule needs both parts.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(projectPhases).values({ ...base, projectId: project!.id, name: "Bad", dueAfter: "approval" })))).toBe("23514");

    // The client reads the board but not the notes, and can't edit it directly.
    expect(await as(portalClient, (tx) => tx.select().from(projectTasks))).toHaveLength(2);
    expect(await as(portalClient, (tx) => tx.select().from(projectNotes))).toEqual([]);
    expect(await as(portalClient, (tx) => tx.update(projectTasks).set({ done: true }).returning())).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(projects))).toEqual([]); // no onboarding/projects module

    // Ticking through the function: client tasks only; completion time and person are recorded.
    await as(portalClient, (tx) => tx.execute(sql`select app.set_client_task(${clientTask!.id}, true)`));
    expect(await pgError(as(portalClient, (tx) => tx.execute(sql`select app.set_client_task(${teamTask!.id}, true)`)))).toBe("42501");
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(sql`select app.set_client_task(${clientTask!.id}, true)`)))).toBe("P0002");
    const [ticked] = await t.admin.select().from(projectTasks).where(eq(projectTasks.id, clientTask!.id));
    expect(ticked).toMatchObject({ done: true, completedBy: portalClient });
    expect(ticked!.completedAt).toBeInstanceOf(Date);
    await as(ids.ownerA, (tx) => tx.update(projectTasks).set({ name: "Fill in the On-Boarding Worksheet" }).where(eq(projectTasks.id, clientTask!.id)));
    expect((await t.admin.select().from(projectTasks).where(eq(projectTasks.id, clientTask!.id)))[0]!.completedAt).toEqual(ticked!.completedAt);
    await as(portalClient, (tx) => tx.execute(sql`select app.set_client_task(${clientTask!.id}, false)`));
    expect((await t.admin.select().from(projectTasks).where(eq(projectTasks.id, clientTask!.id)))[0]).toMatchObject({ done: false, completedAt: null, completedBy: null });

    // Other agencies see nothing; anon can't call the function.
    expect(await as(ids.ownerB, (tx) => tx.select().from(projectTasks))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.set_client_task(${clientTask!.id}, true)`)))).toBe("42501");
  });

  it("the client's own admin holds Projects but is the client side: reads the board, can't change it or read the notes (0915)", async () => {
    const { projects, projectNotes, projectPhases, projectTasks } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [project] = await as(ids.ownerA, (tx) => tx.insert(projects).values({ ...base, name: "Team side" }).returning());
    await as(ids.ownerA, (tx) => tx.insert(projectNotes).values({ ...base, projectId: project!.id, notes: "Team only" }));
    const [phase] = await as(ids.ownerA, (tx) => tx.insert(projectPhases).values({ ...base, projectId: project!.id, name: "Onboarding" }).returning());
    const [step] = await as(ids.ownerA, (tx) => tx.insert(projectTasks).values({ ...base, projectId: project!.id, phaseId: phase!.id, name: "Logo", owner: "client", isOnboarding: true }).returning());
    const mine = eq(projectTasks.projectId, project!.id);

    expect(await as(ids.clientAdmin, (tx) => tx.select().from(projectTasks).where(mine))).toHaveLength(1);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(projectNotes).where(eq(projectNotes.projectId, project!.id)))).toEqual([]);
    expect(await as(ids.clientAdmin, (tx) => tx.update(projects).set({ status: "launched" }).where(eq(projects.id, project!.id)).returning())).toEqual([]);
    expect(await as(ids.clientAdmin, (tx) => tx.update(projectTasks).set({ done: true }).where(mine).returning())).toEqual([]);
    expect(await as(ids.clientAdmin, (tx) => tx.delete(projectPhases).where(eq(projectPhases.projectId, project!.id)).returning())).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(projects).values({ ...base, name: "Mine" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.set_funnel_type(${ids.subA1}, null)`)))).toBe("42501");
    // They still tick their own steps through the function.
    await as(ids.clientAdmin, (tx) => tx.execute(sql`select app.set_client_task(${step!.id}, true)`));
    expect((await t.admin.select().from(projectTasks).where(eq(projectTasks.id, step!.id)))[0]!.done).toBe(true);
    // The agency team still runs it.
    expect(await as(ids.ownerA, (tx) => tx.update(projects).set({ status: "in_progress" }).where(eq(projects.id, project!.id)).returning())).toHaveLength(1);

    // The agency's own (internal) account has no client: its admin is the team.
    await t.admin.execute(sql`update public.sub_accounts set kind = 'internal' where id = ${ids.subA1}`);
    try {
      expect(await as(ids.clientAdmin, (tx) => tx.update(projects).set({ status: "on_hold" }).where(eq(projects.id, project!.id)).returning())).toHaveLength(1);
      expect(await as(ids.clientAdmin, (tx) => tx.select().from(projectNotes).where(eq(projectNotes.projectId, project!.id)))).toHaveLength(1);
    } finally {
      await t.admin.execute(sql`update public.sub_accounts set kind = 'client' where id = ${ids.subA1}`);
    }
    await t.admin.delete(projects).where(eq(projects.id, project!.id));
  });
});

describe("project update reads", () => {
  it("each person sees and writes only their own read time", async () => {
    const { projects, projectUpdateReads } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [project] = await as(ids.ownerA, (tx) => tx.insert(projects).values({ ...base, name: "Reads" }).returning());
    await as(ids.clientAdmin, (tx) => tx.insert(projectUpdateReads).values({ ...base, projectId: project!.id, userId: ids.clientAdmin }));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(projectUpdateReads).values({ ...base, projectId: project!.id, userId: ids.ownerA })))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.select().from(projectUpdateReads))).toEqual([]);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(projectUpdateReads))).toHaveLength(1);
    // Without the onboarding or projects module, nothing.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(projectUpdateReads).values({ ...base, projectId: project!.id, userId: ids.clientUser })))).toBe("42501");
  });
});

describe("webinar polls and questions", () => {
  it("only the server records votes and questions; the team reads them and may only answer or hide", async () => {
    const { webinars, webinarRegistrations, webinarPollVotes, webinarQuestions } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [w] = await as(ids.clientAdmin, (tx) => tx.insert(webinars).values({ ...base, title: "Class" }).returning());
    const [c] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Vee", email: "vee@example.com" }).returning());
    const [r] = await t.admin.insert(webinarRegistrations).values({ ...base, webinarId: w!.id, contactId: c!.id, sessionAt: new Date() }).returning();
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(webinarPollVotes).values({ ...base, webinarId: w!.id, registrationId: r!.id, pollId: "p1", choice: 0 })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(webinarQuestions).values({ ...base, webinarId: w!.id, registrationId: r!.id, sessionAt: new Date(), body: "fake" })))).toBe("42501");
    const [q] = await t.admin.insert(webinarQuestions).values({ ...base, webinarId: w!.id, registrationId: r!.id, sessionAt: new Date(), body: "Real question" }).returning();
    await as(ids.clientAdmin, (tx) => tx.update(webinarQuestions).set({ answer: "Answer", hidden: true }).where(eq(webinarQuestions.id, q!.id)));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(webinarQuestions).set({ body: "edited" }).where(eq(webinarQuestions.id, q!.id))))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.select().from(webinarQuestions))).toEqual([]); // no webinars module
    expect(await as(ids.ownerB, (tx) => tx.select().from(webinarQuestions))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.webinar_vote(${r!.id}, 'p1', 0)`)))).toBe("42501");
  });
});

describe("webinar watch sessions", () => {
  it("only the server records watch time; the team with the webinars module reads it", async () => {
    const { webinars, webinarRegistrations, webinarWatchSessions } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [w] = await as(ids.clientAdmin, (tx) => tx.insert(webinars).values({ ...base, title: "Watched class" }).returning());
    const [c] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Wen", email: "wen@example.com" }).returning());
    const [r] = await t.admin.insert(webinarRegistrations).values({ ...base, webinarId: w!.id, contactId: c!.id, sessionAt: new Date() }).returning();
    const session = { ...base, webinarId: w!.id, registrationId: r!.id, contactId: c!.id, clientId: crypto.randomUUID() };
    // Nobody signed in can write sessions or fake beats.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(webinarWatchSessions).values(session)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.webinar_watch(${r!.id}, gen_random_uuid(), 'beat', 30, 0, 0)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.webinar_watch_finalize(10)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.webinar_sync_watch_fields(${r!.id})`)))).toBe("42501");
    // The server can; the team reads, but can't edit or delete.
    await withService(t.admin, (tx) => tx.execute(sql`select app.webinar_watch(${r!.id}, ${session.clientId}::uuid, 'play', 0, 0, 0)`));
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(webinarWatchSessions))).toHaveLength(1);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(webinarWatchSessions).set({ watchedSeconds: 9999 })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(webinarWatchSessions)))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.select().from(webinarWatchSessions))).toEqual([]); // no webinars module
    expect(await as(ids.ownerB, (tx) => tx.select().from(webinarWatchSessions))).toEqual([]);
    expect(await withAnon(t.admin, (tx) => tx.select().from(webinarWatchSessions)).catch(() => [])).toEqual([]);
  });
});

describe("paid VSL watch progress", () => {
  it("only the server records watch time and unlocks the button; the team with funnels reads it", async () => {
    const { vslWatchProgress } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const content = { theme: { primaryColor: "#000000", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [{ id: "v1", type: "vsl_watch", unlockMinutes: 1, unlockTag: "vsl-unlocked" }] };
    const [pg] = await as(ids.clientAdmin, (tx) => tx.insert(pages).values({ ...base, title: "Watch", slug: "vsl-watch-rls", content }).returning());
    await t.admin.update(pages).set({ publishedContent: content }).where(eq(pages.id, pg!.id));
    const [c] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Vee", email: `vsl-viewer-${Date.now()}@example.com` }).returning());
    // Nobody signed in can write progress or fake beats.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(vslWatchProgress).values({ ...base, pageId: pg!.id, contactId: c!.id, watchedSeconds: 999 })))).toBe("42501");
    for (const call of [sql`select app.vsl_watch(${pg!.id}, ${c!.id}, 60, 0)`, sql`select app.vsl_watch_open(${pg!.id}, ${c!.id}, null)`, sql`select app.workflow_vsl_watch(gen_random_uuid())`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(call)))).toBe("42501");
    }
    // The next step after paying and the live-domain lookups are the server's (docs/PAYMENTS.md "After paying: the next
    // step"); the team's funnel_live_host answers only for a funnel it can open.
    for (const call of [
      sql`select app.payment_next_step('o', gen_random_uuid())`,
      sql`select app.page_live_host(${ids.subA1}::uuid, 'vsl-watch-rls')`,
      sql`select app.product_live_host(${ids.subA1}::uuid, gen_random_uuid())`,
      sql`select app.funnel_host(gen_random_uuid())`,
    ]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(call)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(call)))).toBe("42501");
    }
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.funnel_live_host(gen_random_uuid())`)))).toBe("42501");
    const [fA] = await t.admin.execute<{ id: string }>(sql`insert into funnels (agency_id, sub_account_id, name, type) values (${ids.agencyA}, ${ids.subA1}, ${`RLS live host ${Date.now()}`}, 'lead_gen') returning id`);
    const [dA] = await t.admin.execute<{ id: string }>(sql`insert into domains (agency_id, sub_account_id, hostname, status) values (${ids.agencyA}, ${ids.subA1}, ${`rls-live-${Date.now()}.example.com`}, 'active') returning id`);
    await t.admin.execute(sql`insert into funnel_steps (agency_id, sub_account_id, funnel_id, position, key, name, kind, page_id) values (${ids.agencyA}, ${ids.subA1}, ${fA!.id}, 0, 'watch', 'Watch', 'page', ${pg!.id})`);
    const liveHost = (user: string) => as(user, (tx) => tx.execute<{ h: string | null }>(sql`select app.funnel_live_host(${fA!.id}::uuid) as h`)).then((x) => x[0]!.h);
    expect(await liveHost(ids.ownerA)).toMatch(/^(a\.example\.com|rls-live-\d+\.example\.com)$/);
    expect(await liveHost(ids.ownerB)).toBeNull();
    await t.admin.execute(sql`delete from funnels where id = ${fA!.id}`);
    await t.admin.execute(sql`delete from domains where id = ${dA!.id}`);
    // The server can; beats are capped by the time since the last one, and the minute unlocks once (tag added once).
    const beat = () => withService(t.admin, (tx) => tx.execute<{ r: { watched: number; unlocked: boolean } }>(sql`select app.vsl_watch(${pg!.id}, ${c!.id}, 60, 42) as r`)).then((x) => x[0]!.r);
    expect((await beat()).watched).toBeLessThanOrEqual(35);
    expect(await withService(t.admin, (tx) => tx.execute(sql`select app.vsl_watch(${pg!.id}, ${crypto.randomUUID()}::uuid, 60, 0) as r`)).then((x) => x[0]!.r)).toBeNull();
    await t.admin.update(vslWatchProgress).set({ lastBeatAt: new Date(Date.now() - 120_000) }).where(eq(vslWatchProgress.pageId, pg!.id));
    expect((await beat()).unlocked).toBe(true);
    await t.admin.update(vslWatchProgress).set({ lastBeatAt: new Date(Date.now() - 120_000) }).where(eq(vslWatchProgress.pageId, pg!.id));
    await beat();
    const [after] = await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, c!.id));
    expect(after!.tags.filter((x) => x === "vsl-unlocked")).toHaveLength(1);
    // The team reads it but can't edit or delete; other modules, other agencies and visitors see nothing.
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(vslWatchProgress))).toHaveLength(1);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(vslWatchProgress).set({ watchedSeconds: 9999 })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(vslWatchProgress)))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.select().from(vslWatchProgress))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(vslWatchProgress))).toEqual([]);
    expect(await withAnon(t.admin, (tx) => tx.select().from(vslWatchProgress)).catch(() => [])).toEqual([]);
  });
});

describe("lesson video positions", () => {
  it("only the student portal saves where a student is in a video; the team with courses reads it", async () => {
    const { courses, courseModules, courseLessons, courseEnrollments, lessonVideoPositions } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [course] = await as(ids.clientAdmin, (tx) => tx.insert(courses).values({ ...base, title: "Resume course", status: "published" }).returning());
    const [m] = await as(ids.clientAdmin, (tx) => tx.insert(courseModules).values({ ...base, courseId: course!.id, title: "One", position: 0 }).returning());
    const [l] = await as(ids.clientAdmin, (tx) => tx.insert(courseLessons).values({ ...base, courseId: course!.id, moduleId: m!.id, title: "Intro", videoUrl: "https://youtu.be/abc" }).returning());
    const [c] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ ...base, firstName: "Rae", email: "rae@example.com" }).returning());
    const [e] = await as(ids.clientAdmin, (tx) => tx.insert(courseEnrollments).values({ ...base, courseId: course!.id, contactId: c!.id }).returning());
    const row = { ...base, enrollmentId: e!.id, lessonId: l!.id, positionSeconds: 90, durationSeconds: 600 };
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(lessonVideoPositions).values(row)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_save_video_position(${ids.subA1}, ${c!.id}, ${l!.id}, 90, 600)`)))).toBe("42501");
    expect(await withService(t.admin, (tx) => tx.execute<{ ok: boolean }>(sql`select app.student_save_video_position(${ids.subA1}, ${c!.id}, ${l!.id}, 90, 600) as ok`))).toEqual([{ ok: true }]);
    // Another account's lesson id with this account: nothing.
    expect(await withService(t.admin, (tx) => tx.execute<{ ok: boolean }>(sql`select app.student_save_video_position(${ids.subB1}, ${c!.id}, ${l!.id}, 90, 600) as ok`))).toEqual([{ ok: false }]);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(lessonVideoPositions))).toHaveLength(1);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(lessonVideoPositions).set({ positionSeconds: 1 })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(lessonVideoPositions)))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select().from(lessonVideoPositions))).toEqual([]);
    expect(await withAnon(t.admin, (tx) => tx.select().from(lessonVideoPositions)).catch(() => [])).toEqual([]);
  });
});

describe("live webinar messages", () => {
  it("the team posts as itself only, can only pin, highlight or hide, and attendees' rows come from the server", async () => {
    const { webinars, webinarLiveMessages } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [w] = await as(ids.clientAdmin, (tx) => tx.insert(webinars).values({ ...base, title: "Live", kind: "live" }).returning());
    const at = new Date();
    const [m] = await as(ids.clientAdmin, (tx) => tx.insert(webinarLiveMessages).values({ ...base, webinarId: w!.id, sessionAt: at, authorUserId: ids.clientAdmin, authorName: "Host", body: "Hi" }).returning());
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(webinarLiveMessages).values({ ...base, webinarId: w!.id, sessionAt: at, authorUserId: ids.ownerA, authorName: "Fake", body: "x" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(webinarLiveMessages).set({ body: "edited" }).where(eq(webinarLiveMessages.id, m!.id))))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.update(webinarLiveMessages).set({ pinned: true }).where(eq(webinarLiveMessages.id, m!.id)));
    expect(await as(ids.clientUser, (tx) => tx.select().from(webinarLiveMessages))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(webinarLiveMessages))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.webinar_live_feed(${m!.id}, null)`)))).toBe("42501");
    // The realtime ping is quiet where Realtime isn't installed (tests, local).
    await t.admin.update(webinars).set({ liveState: { status: "live" } }).where(eq(webinars.id, w!.id));
  });
});

describe("youtube connections", () => {
  it("admins connect; the module can see the channel; nobody reads the tokens; tokens only reach admins through the function", async () => {
    const { youtubeConnections } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(youtubeConnections).values({ ...base, channelId: "UC1", channelTitle: "x", encryptedRefreshToken: "v1.x" })))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.insert(youtubeConnections).values({ ...base, channelId: "UC1", channelTitle: "Clinic", encryptedRefreshToken: "v1.secret" }));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select encrypted_refresh_token from youtube_connections`)))).toBe("42501");
    expect((await as(ids.clientAdmin, (tx) => tx.execute<{ encrypted_refresh_token: string }>(sql`select * from app.get_youtube_connection(${ids.subA1})`)))[0]!.encrypted_refresh_token).toBe("v1.secret");
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(sql`select * from app.get_youtube_connection(${ids.subA1})`)))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select({ id: youtubeConnections.id }).from(youtubeConnections))).toEqual([]);
  });
});

describe("whatsapp (QR) logins", () => {
  it("nobody reads or writes the WhatsApp login through the API; only the worker's server functions do", async () => {
    const { messagingChannels, whatsappQrAuth } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [ch] = await as(ids.clientAdmin, (tx) => tx.insert(messagingChannels).values({ ...base, kind: "whatsapp_qr", address: "Not linked yet", encryptedSecret: "v1.x", settings: { status: "connecting" } }).returning({ id: messagingChannels.id }));
    await service((tx) => tx.execute(sql`select app.wa_auth_write(${ch!.id}, '{"creds":"v1.c","pre-key-1":"v1.k"}'::jsonb)`));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.select().from(whatsappQrAuth)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(whatsappQrAuth).values({ ...base, channelId: ch!.id, key: "creds", encryptedValue: "v1.fake" })))).toBe("42501");
    for (const call of [sql`select * from app.wa_auth_read(${ch!.id}, array['creds'])`, sql`select app.wa_qr_set_state(${ch!.id}, 'connected', '+91', null)`, sql`select * from app.wa_qr_channels()`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(call)))).toBe("42501");
    }
    const read = () => service((tx) => tx.execute<{ key: string }>(sql`select key from app.wa_auth_read(${ch!.id}, array['creds','pre-key-1','pre-key-2']) order by key`));
    expect((await read()).map((r) => r.key)).toEqual(["creds", "pre-key-1"]);
    await service((tx) => tx.execute(sql`select app.wa_auth_write(${ch!.id}, '{"pre-key-1":null}'::jsonb)`));
    expect((await read()).map((r) => r.key)).toEqual(["creds"]);
    await service((tx) => tx.execute(sql`select app.wa_qr_set_state(${ch!.id}, 'connected', '+919800000000', null)`));
    expect((await service((tx) => tx.execute<{ id: string; status: string }>(sql`select * from app.wa_qr_channels()`))).find((r) => r.id === ch!.id)?.status).toBe("connected");

    // Copies of sent messages (for recipients' retry requests) are pruned after 7 days, unaudited; login keys stay.
    await service((tx) => tx.execute(sql`select app.wa_auth_write(${ch!.id}, '{"sent-msg-OLD":"v1.o","sent-msg-NEW":"v1.n","pre-key-9":"v1.k"}'::jsonb)`));
    await t.admin.execute(sql`update whatsapp_qr_auth set updated_at = now() - interval '8 days' where channel_id = ${ch!.id} and key in ('sent-msg-OLD', 'pre-key-9')`);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.wa_sent_prune(7)`)))).toBe("42501");
    expect(await pgError(service((tx) => tx.execute(sql`select app.wa_sent_prune(0)`)))).toBe("P0001");
    const audits = async () => (await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'whatsapp_qr_auth' and sub_account_id = ${ids.subA1}`))[0]!.n;
    const auditsBefore = await audits();
    const [pruned] = await service((tx) => tx.execute<{ n: number }>(sql`select app.wa_sent_prune(7) as n`));
    expect(pruned!.n).toBeGreaterThanOrEqual(1);
    const keys = () => service((tx) => tx.execute<{ key: string }>(sql`select key from app.wa_auth_read(${ch!.id}, array['sent-msg-OLD','sent-msg-NEW','pre-key-9','creds']) order by key`)).then((r) => r.map((x) => x.key));
    expect(await keys()).toEqual(["creds", "pre-key-9", "sent-msg-NEW"]);
    expect(await audits()).toBe(auditsBefore);
    // Removing a login key is still audited.
    await service((tx) => tx.execute(sql`select app.wa_auth_write(${ch!.id}, '{"pre-key-9":null}'::jsonb)`));
    expect(await audits()).toBe(auditsBefore + 1);
    // Removing the channel removes the login.
    await as(ids.clientAdmin, (tx) => tx.delete(messagingChannels).where(eq(messagingChannels.id, ch!.id)));
    expect(await t.admin.select().from(whatsappQrAuth)).toEqual([]);
  });
});

describe("whatsapp templates", () => {
  it("admins write drafts; the team reads; only the server sets Meta's review result", async () => {
    const { whatsappTemplates } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(whatsappTemplates).values({ ...base, name: "hello", body: "Hi" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(whatsappTemplates).values({ ...base, name: "fake", body: "Hi", status: "approved" })))).toBe("42501");
    const [tpl] = await as(ids.clientAdmin, (tx) => tx.insert(whatsappTemplates).values({ ...base, name: "hello", body: "Hi {{1}}" }).returning({ id: whatsappTemplates.id }));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(whatsappTemplates).set({ status: "approved" }).where(eq(whatsappTemplates.id, tpl!.id))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.wa_template_submitted(${tpl!.id}, '1', 'approved')`)))).toBe("42501");
    await service((tx) => tx.execute(sql`select app.wa_template_submitted(${tpl!.id}, '77', 'pending')`));
    // Submitted: no more edits by the team.
    expect(await as(ids.clientAdmin, (tx) => tx.update(whatsappTemplates).set({ body: "changed" }).where(eq(whatsappTemplates.id, tpl!.id)).returning({ id: whatsappTemplates.id }))).toEqual([]);
    await service((tx) => tx.execute(sql`select app.wa_template_status(${ids.subA1}, '77', 'hello', 'en', 'approved', null)`));
    expect((await as(ids.clientAdmin, (tx) => tx.select().from(whatsappTemplates)))[0]).toMatchObject({ status: "approved", metaId: "77", body: "Hi {{1}}" });
    expect(await as(ids.clientUser, (tx) => tx.select().from(whatsappTemplates))).toEqual([]); // no Conversations or Automations module
    expect(await as(ids.ownerB, (tx) => tx.select({ id: whatsappTemplates.id }).from(whatsappTemplates))).toEqual([]);
    expect(await pgError(as(ids.clientUser, (tx) => tx.delete(whatsappTemplates).where(eq(whatsappTemplates.id, tpl!.id))))).toBeUndefined();
    expect(await t.admin.select({ id: whatsappTemplates.id }).from(whatsappTemplates)).toHaveLength(1); // users can't delete
  });

  it("template folders: read with the templates, written by account admins; any template moves only through app.wa_template_set_folder", async () => {
    const { whatsappTemplateFolders, whatsappTemplates } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const move = (user: string, sub: string, tpl: string, folder: string | null) =>
      as(user, (tx) => tx.execute<{ n: number }>(sql`select app.wa_template_set_folder(${sub}::uuid, ${`{${tpl}}`}::uuid[], ${folder}::uuid) as n`));
    // The client user has only "contacts": no folders for them, and they can't add one.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(whatsappTemplateFolders).values({ ...base, name: "Nope" })))).toBe("42501");
    const [top] = await as(ids.clientAdmin, (tx) => tx.insert(whatsappTemplateFolders).values({ ...base, name: "Offers" }).returning());
    const [sub] = await as(ids.clientAdmin, (tx) => tx.insert(whatsappTemplateFolders).values({ ...base, parentId: top!.id, name: "Diwali" }).returning());
    expect(await as(ids.clientUser, (tx) => tx.select().from(whatsappTemplateFolders))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(whatsappTemplateFolders))).toEqual([]);
    expect((await as(ids.ownerA, (tx) => tx.select().from(whatsappTemplateFolders))).map((f) => f.name).sort()).toEqual(["Diwali", "Offers"]);
    // Not inside itself (or its own subfolder), and never under another account's folder.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(whatsappTemplateFolders).set({ parentId: sub!.id }).where(eq(whatsappTemplateFolders.id, top!.id))))).toBe("22023");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(whatsappTemplateFolders).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, parentId: top!.id, name: "Elsewhere" })))).toBe("23503");

    // The approved template from the test above: its row stays read-only, folder included; the function moves it.
    const [tpl] = await t.admin.select().from(whatsappTemplates).where(eq(whatsappTemplates.subAccountId, ids.subA1));
    expect(tpl).toMatchObject({ status: "approved", folderId: null });
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(whatsappTemplates).set({ folderId: sub!.id }).where(eq(whatsappTemplates.id, tpl!.id))))).toBe("42501");
    expect(await pgError(move(ids.clientUser, ids.subA1, tpl!.id, sub!.id))).toBe("42501");
    expect(await pgError(move(ids.ownerB, ids.subA1, tpl!.id, sub!.id))).toBe("42501");
    const [moved] = await move(ids.clientAdmin, ids.subA1, tpl!.id, sub!.id);
    expect(Number(moved!.n)).toBe(1);
    expect((await t.admin.select().from(whatsappTemplates).where(eq(whatsappTemplates.id, tpl!.id)))[0]).toMatchObject({ folderId: sub!.id, status: "approved", metaId: "77", body: "Hi {{1}}" });
    // Another account's id or folder does nothing / is refused.
    const [none] = await move(ids.ownerA, ids.subA2, tpl!.id, null);
    expect(Number(none!.n)).toBe(0);
    const [other] = await as(ids.ownerA, (tx) => tx.insert(whatsappTemplateFolders).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, name: "Other account" }).returning());
    expect(await pgError(move(ids.ownerA, ids.subA1, tpl!.id, other!.id))).toBe("22023");
    // A folder with templates in it can't simply be deleted (the app moves them up first).
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(whatsappTemplateFolders).where(eq(whatsappTemplateFolders.id, sub!.id))))).toBe("23503");
    await move(ids.clientAdmin, ids.subA1, tpl!.id, null);
    expect(await as(ids.clientAdmin, (tx) => tx.delete(whatsappTemplateFolders).where(eq(whatsappTemplateFolders.id, sub!.id)).returning({ id: whatsappTemplateFolders.id }))).toHaveLength(1);
    await t.admin.delete(whatsappTemplateFolders).where(sql`id in (${top!.id}, ${other!.id})`);
  });
});

describe("email templates", () => {
  it("people who send broadcasts or edit automations write them; senders read them; the account is fixed", async () => {
    const { emailTemplates } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1, design: { version: 1, blocks: [] } };
    // A client user with Contacts only can't write or read them.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(emailTemplates).values({ ...base, name: "Hi" })))).toBe("42501");
    const [tpl] = await as(ids.clientAdmin, (tx) => tx.insert(emailTemplates).values({ ...base, name: "Newsletter", subject: "News" }).returning({ id: emailTemplates.id }));
    expect(await as(ids.clientUser, (tx) => tx.select().from(emailTemplates))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(emailTemplates))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(emailTemplates)))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.select({ name: emailTemplates.name }).from(emailTemplates))).toEqual([{ name: "Newsletter" }]);
    // Names are unique per account; another account can't be written into.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(emailTemplates).values({ ...base, name: "Newsletter" })))).toBe("23505");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(emailTemplates).values({ ...base, subAccountId: ids.subA2, name: "Other" })))).toBe("42501");
    // Name, subject and design change; the account doesn't.
    await as(ids.clientAdmin, (tx) => tx.update(emailTemplates).set({ subject: "This month" }).where(eq(emailTemplates.id, tpl!.id)));
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(emailTemplates).set({ subAccountId: ids.subA2 }).where(eq(emailTemplates.id, tpl!.id))))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.delete(emailTemplates).where(eq(emailTemplates.id, tpl!.id)).returning({ id: emailTemplates.id }))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.delete(emailTemplates).where(eq(emailTemplates.id, tpl!.id)).returning({ id: emailTemplates.id }))).toEqual([]);
    expect(await t.admin.select({ subject: emailTemplates.subject }).from(emailTemplates)).toEqual([{ subject: "This month" }]);
    expect((await t.admin.select().from(auditLog).where(eq(auditLog.entityType, "email_templates"))).length).toBeGreaterThanOrEqual(2);
    await as(ids.clientAdmin, (tx) => tx.delete(emailTemplates).where(eq(emailTemplates.id, tpl!.id)));
    expect(await t.admin.select().from(emailTemplates)).toEqual([]);
  });
});

describe("user preferences", () => {
  it("each person reads and writes only their own settings", async () => {
    const { userPreferences } = await import("../src/schema");
    await as(ids.clientUser, (tx) => tx.insert(userPreferences).values({ userId: ids.clientUser, prefs: { theme: "dark" } }));
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(userPreferences).values({ userId: ids.ownerA, prefs: {} })))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.select().from(userPreferences))).toEqual([]);
    expect(await as(ids.ownerA, (tx) => tx.update(userPreferences).set({ prefs: {} }).where(eq(userPreferences.userId, ids.clientUser)).returning({ id: userPreferences.userId }))).toEqual([]);
    expect((await as(ids.clientUser, (tx) => tx.select().from(userPreferences)))[0]!.prefs).toEqual({ theme: "dark" });
  });
});

describe("meta ads", () => {
  // A self-managed client account: its own admins connect Meta (managed ones: the agency only, tested further down).
  beforeAll(async () => {
    await t.admin.execute(sql`update sub_accounts set management = 'self' where id = ${ids.subA1}::uuid`);
  });
  afterAll(async () => {
    await t.admin.execute(sql`update sub_accounts set management = 'managed' where id = ${ids.subA1}::uuid`);
  });
  it("agency owners save the agency token; links follow the account's admins; tokens are never readable", async () => {
    const { metaConnections, metaAdLinks, subAccountMembers } = await import("../src/schema");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaConnections).values({ agencyId: ids.agencyA, encryptedToken: "v1.x", tokenHint: "abcd" })))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.insert(metaConnections).values({ agencyId: ids.agencyA, encryptedToken: "v1.agency", tokenHint: "abcd" }));
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select encrypted_token from meta_connections`)))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select({ a: metaConnections.agencyId }).from(metaConnections))).toEqual([]);

    // The client's admin links an account with their own token; plain users can't.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(metaAdLinks).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, adAccountId: "act_12345" })))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.insert(metaAdLinks).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, encryptedToken: "v1.client", tokenHint: "wxyz" }));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select encrypted_token from meta_ad_links`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdLinks).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, adAccountId: "bad" })))).toBeDefined();

    // Credentials: the client's own token wins; only people with the module get them.
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(sql`select * from app.get_meta_credentials(${ids.subA1})`)))).toBe("42501");
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "meta_ads"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect((await as(ids.clientUser, (tx) => tx.execute<{ encrypted_token: string; source: string }>(sql`select * from app.get_meta_credentials(${ids.subA1})`)))[0]).toMatchObject({ encrypted_token: "v1.client", source: "client" });
    await as(ids.clientAdmin, (tx) => tx.update(metaAdLinks).set({ encryptedToken: null }).where(eq(metaAdLinks.subAccountId, ids.subA1)));
    expect((await as(ids.clientUser, (tx) => tx.execute<{ encrypted_token: string; source: string }>(sql`select * from app.get_meta_credentials(${ids.subA1})`)))[0]).toMatchObject({ encrypted_token: "v1.agency", source: "agency" });
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select * from app.get_agency_meta_credentials(${ids.agencyA})`)))).toBe("42501");
    expect((await as(ids.ownerA, (tx) => tx.execute<{ encrypted_token: string }>(sql`select * from app.get_agency_meta_credentials(${ids.agencyA})`)))[0]!.encrypted_token).toBe("v1.agency");
  });

  it("launch records: meta_ads.launch writes, the module reads, launched campaigns can't be deleted; the Facebook user is never readable", async () => {
    const { metaAdLaunches, subAccountMembers } = await import("../src/schema");
    const row = { agencyId: ids.agencyA, subAccountId: ids.subA1, adAccountId: "act_12345", name: "Spring", payload: {} };
    // A plain member with the module can read but not create; the account's admin can.
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "meta_ads"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(metaAdLaunches).values(row)))).toBe("42501");
    const [launch] = await as(ids.clientAdmin, (tx) => tx.insert(metaAdLaunches).values(row).returning());
    expect(await as(ids.clientUser, (tx) => tx.select({ id: metaAdLaunches.id }).from(metaAdLaunches))).toEqual([{ id: launch!.id }]);
    expect(await as(ids.clientUser, (tx) => tx.update(metaAdLaunches).set({ status: "active" }).where(eq(metaAdLaunches.id, launch!.id)).returning({ id: metaAdLaunches.id }))).toEqual([]);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect(await as(ids.clientUser, (tx) => tx.select().from(metaAdLaunches))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(metaAdLaunches))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(metaAdLaunches).values(row)))).toBe("42501");
    // Once it's in Meta, the record stays.
    await as(ids.clientAdmin, (tx) => tx.update(metaAdLaunches).set({ campaignId: "c1" }).where(eq(metaAdLaunches.id, launch!.id)));
    expect(await as(ids.clientAdmin, (tx) => tx.delete(metaAdLaunches).where(eq(metaAdLaunches.id, launch!.id)).returning({ id: metaAdLaunches.id }))).toEqual([]);
    await as(ids.clientAdmin, (tx) => tx.update(metaAdLaunches).set({ campaignId: null }).where(eq(metaAdLaunches.id, launch!.id)));
    expect(await as(ids.clientAdmin, (tx) => tx.delete(metaAdLaunches).where(eq(metaAdLaunches.id, launch!.id)).returning({ id: metaAdLaunches.id }))).toHaveLength(1);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdLaunches).values({ ...row, status: "bogus" })))).toBe("23514");
    // The Page identity is readable; the Facebook user who connected is not.
    await as(ids.clientAdmin, (tx) => tx.execute(sql`select page_id, page_name, instagram_user_id, token_source, token_expires_at from meta_ad_links`));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select meta_user_id from meta_ad_links`)))).toBe("42501");
  });

  it("linked ad accounts: admins link several, the module reads, other agencies see none; credentials follow each account's connection", async () => {
    const { metaAdAccounts, metaAdLinks, subAccountMembers } = await import("../src/schema");
    const row = (adAccountId: string, source = "agency") => ({ agencyId: ids.agencyA, subAccountId: ids.subA1, adAccountId, source });
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(metaAdAccounts).values(row("act_11111"))))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.insert(metaAdAccounts).values([row("act_11111"), row("act_22222", "client")]));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdAccounts).values(row("act_11111"))))).toBe("23505");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdAccounts).values(row("bad"))))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdAccounts).values({ ...row("act_33333"), source: "other" })))).toBe("23514");
    // The sub-account must belong to the agency on the row.
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(metaAdAccounts).values({ ...row("act_44444"), agencyId: ids.agencyB })))).toBeDefined();
    expect(await as(ids.ownerB, (tx) => tx.select().from(metaAdAccounts))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(metaAdAccounts))).toEqual([]);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "meta_ads"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect((await as(ids.clientUser, (tx) => tx.select({ a: metaAdAccounts.adAccountId }).from(metaAdAccounts))).map((r) => r.a).sort()).toEqual(["act_11111", "act_22222"]);
    expect(await as(ids.clientUser, (tx) => tx.delete(metaAdAccounts).returning({ id: metaAdAccounts.id }))).toEqual([]);

    // Each account's token: the client's own for 'client', the agency's for 'agency'; none for people without the module.
    await as(ids.clientAdmin, (tx) => tx.update(metaAdLinks).set({ encryptedToken: "v1.client", tokenHint: "wxyz", tokenSource: "facebook_login" }).where(eq(metaAdLinks.subAccountId, ids.subA1)));
    const creds = (source: string) => as(ids.clientUser, (tx) => tx.execute<{ encrypted_token: string; token_source: string | null }>(sql`select * from app.get_meta_account_credentials(${ids.subA1}, ${source})`));
    expect((await creds("client"))[0]).toMatchObject({ encrypted_token: "v1.client", token_source: "facebook_login" });
    expect((await creds("agency"))[0]).toMatchObject({ encrypted_token: "v1.agency", token_source: null });
    expect(await creds("other")).toHaveLength(0);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect(await pgError(creds("agency"))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select * from app.get_meta_account_credentials(${ids.subA1}, 'agency')`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.social_meta_user_disconnect('9001')`)))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.delete(metaAdAccounts).where(eq(metaAdAccounts.subAccountId, ids.subA1)));
  });

  it("daily insights: only the sync writes them (service role); Meta Ads or Reporting reads them; other agencies see none", async () => {
    const { metaAdAccounts, metaDailyInsights, metaInsightsSync, subAccountMembers } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const [acc] = await as(ids.clientAdmin, (tx) => tx.insert(metaAdAccounts).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, adAccountId: "act_55555", source: "agency", currency: "INR" }).returning({ id: metaAdAccounts.id }));
    // Due, with the agency's token; people can't ask for it.
    const due = await service((tx) => tx.execute<{ account_id: string; encrypted_token: string | null; backfill_done: boolean }>(sql`select * from app.meta_insights_due(10, array[${acc!.id}::uuid], 55)`));
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ account_id: acc!.id, encrypted_token: "v1.agency", backfill_done: false });
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select * from app.meta_insights_due(10, null, 55)`)))).toBe("42501");
    const rows = [
      { date: "2026-12-01", ad_id: "1001", ad_name: "A", campaign_id: "9", campaign_name: "C", spend: "120.50", impressions: "1000", meta_leads: "3", currency: "inr", actions: [{ action_type: "lead", value: "3" }] },
      { date: "2026-12-01", ad_id: "1001", spend: "999" }, // a duplicate is kept once
      { date: "2026-12-02", ad_id: "1002", spend: "abc", impressions: "-5" }, // junk numbers count as 0
      { date: "2025-01-01", ad_id: "1003", spend: "5" }, // outside the range: ignored
      { date: "2026-12-02", ad_id: "not-an-id", spend: "5" },
    ];
    const save = (r: unknown[], recent = true) => service((tx) => tx.execute<{ n: number }>(sql`select app.meta_insights_save(${acc!.id}::uuid, '2026-12-01', '2026-12-02', ${JSON.stringify(r)}::jsonb, ${recent}, '2026-12-01', false) as n`));
    expect(Number((await save(rows))[0]!.n)).toBe(2);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.meta_insights_save(${acc!.id}::uuid, '2026-12-01', '2026-12-02', '[]'::jsonb, true, null, false)`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaDailyInsights).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, adAccountId: "act_55555", date: "2026-12-03", adId: "1" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.meta_insights_fail(${acc!.id}::uuid, 'x', 5)`)))).toBe("42501");
    // Read: the module (or Reporting); not without either, not another agency.
    const read = (who: string) => as(who, (tx) => tx.select({ ad: metaDailyInsights.adId, spend: metaDailyInsights.spend, impressions: metaDailyInsights.impressions, currency: metaDailyInsights.currency }).from(metaDailyInsights).orderBy(metaDailyInsights.date));
    expect(await read(ids.clientAdmin)).toEqual([
      { ad: "1001", spend: "120.5000", impressions: 1000, currency: "INR" },
      { ad: "1002", spend: "0.0000", impressions: 0, currency: "INR" },
    ]);
    expect(await read(ids.ownerB)).toEqual([]);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect(await read(ids.clientUser)).toEqual([]);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "reporting"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect(await read(ids.clientUser)).toHaveLength(2);
    expect(await as(ids.clientUser, (tx) => tx.select({ synced: metaInsightsSync.syncedAt }).from(metaInsightsSync))).toHaveLength(1);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    // Saving the range again replaces its rows; the sync isn't audited row by row.
    const audited = async () => Number((await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'meta_daily_insights'`))[0]!.n);
    const before = await audited();
    await save([{ date: "2026-12-02", ad_id: "1004", spend: "7" }]);
    expect((await read(ids.clientAdmin)).map((r) => r.ad)).toEqual(["1004"]);
    expect(await audited()).toBe(before);
    // Fresh and backfilling: still due (backfill not done); a failure holds it back until retry_at.
    await service((tx) => tx.execute(sql`select app.meta_insights_fail(${acc!.id}::uuid, 'rate limited', 15)`));
    expect(await service((tx) => tx.execute(sql`select * from app.meta_insights_due(10, array[${acc!.id}::uuid], 55)`))).toHaveLength(0);
    // Unlinking the ad account removes its numbers and sync state.
    await as(ids.clientAdmin, (tx) => tx.delete(metaAdAccounts).where(eq(metaAdAccounts.id, acc!.id)));
    expect(await t.admin.select().from(metaDailyInsights)).toEqual([]);
    expect(await t.admin.select().from(metaInsightsSync)).toEqual([]);
  });

  it("ad creatives: only the sync writes them; Meta Ads or Reporting reads them; unlinking removes them", async () => {
    const { metaAdAccounts, metaAdCreatives, subAccountMembers } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const [acc] = await as(ids.clientAdmin, (tx) => tx.insert(metaAdAccounts).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, adAccountId: "act_66666", source: "agency", currency: "INR" }).returning({ id: metaAdAccounts.id }));
    const rows = [
      { ad_id: "701", ad_name: "Reel", campaign_id: "9", adset_id: "8", effective_status: "active", creative_id: "55", thumbnail_url: "https://scontent.example/t.jpg", image_url: "javascript:alert(1)", body: "Hello", title: "Join", call_to_action_type: "learn_more", object_type: "video", video_id: "77" },
      { ad_id: "701", ad_name: "duplicate" },
      { ad_id: "bad", ad_name: "no" },
    ];
    const save = (r: unknown[]) => service((tx) => tx.execute<{ n: number }>(sql`select app.meta_creatives_save(${acc!.id}::uuid, ${JSON.stringify(r)}::jsonb) as n`));
    expect(Number((await save(rows))[0]!.n)).toBe(1);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.meta_creatives_save(${acc!.id}::uuid, '[]'::jsonb)`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdCreatives).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, adAccountId: "act_66666", adId: "1" })))).toBe("42501");
    const read = (who: string) => as(who, (tx) => tx.select({ ad: metaAdCreatives.adId, status: metaAdCreatives.effectiveStatus, thumb: metaAdCreatives.thumbnailUrl, image: metaAdCreatives.imageUrl, cta: metaAdCreatives.callToActionType }).from(metaAdCreatives));
    expect(await read(ids.clientAdmin)).toEqual([{ ad: "701", status: "ACTIVE", thumb: "https://scontent.example/t.jpg", image: null, cta: "LEARN_MORE" }]);
    expect(await read(ids.ownerB)).toEqual([]);
    expect(await read(ids.clientUser)).toEqual([]); // Contacts only
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "reporting"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect(await read(ids.clientUser)).toHaveLength(1);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    // A later save without a picture keeps the last one; the status follows Meta.
    await save([{ ad_id: "701", effective_status: "PAUSED" }]);
    expect((await read(ids.clientAdmin))[0]).toMatchObject({ status: "PAUSED", thumb: "https://scontent.example/t.jpg" });
    await as(ids.clientAdmin, (tx) => tx.delete(metaAdAccounts).where(eq(metaAdAccounts.id, acc!.id)));
    expect(await t.admin.select().from(metaAdCreatives)).toEqual([]);
  });

  it("saved Meta Ads views: shared ones for the team (Meta Ads manage to change), personal ones for their owner only", async () => {
    const { metaAdsViews, subAccountMembers } = await import("../src/schema");
    const view = (o: Partial<typeof metaAdsViews.$inferInsert>) => ({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "View", cards: ["spend"], columns: ["spend"], ...o });
    // A shared view by the account's admin; one of their own.
    const [shared] = await as(ids.clientAdmin, (tx) => tx.insert(metaAdsViews).values(view({ name: "Team", isDefault: true, createdBy: ids.clientAdmin })).returning({ id: metaAdsViews.id }));
    await as(ids.clientAdmin, (tx) => tx.insert(metaAdsViews).values(view({ name: "Admin's", ownerId: ids.clientAdmin })));
    // Someone else's personal view, or a made-up author, is refused.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdsViews).values(view({ name: "x", ownerId: ids.clientUser }))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdsViews).values(view({ name: "x", createdBy: ids.ownerA }))))).toBe("42501");
    // One shared default per account.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdsViews).values(view({ name: "Second", isDefault: true }))))).toBe("23505");
    // Without the Meta Ads module: nothing to read, nothing to save.
    const names = (who: string) => as(who, async (tx) => (await tx.select({ name: metaAdsViews.name }).from(metaAdsViews)).map((r) => r.name).sort());
    expect(await names(ids.clientUser)).toEqual([]);
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(metaAdsViews).values(view({ name: "Mine", ownerId: ids.clientUser }))))).toBe("42501");
    // With it (but not "Connect and change Meta Ads"): the shared view and their own, never the admin's own.
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "meta_ads"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    await as(ids.clientUser, (tx) => tx.insert(metaAdsViews).values(view({ name: "Mine", ownerId: ids.clientUser, createdBy: ids.clientUser })));
    expect(await names(ids.clientUser)).toEqual(["Mine", "Team"]);
    expect(await names(ids.clientAdmin)).toEqual(["Admin's", "Team"]);
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(metaAdsViews).values(view({ name: "Shared by user" }))))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.update(metaAdsViews).set({ name: "Renamed" }).where(eq(metaAdsViews.id, shared!.id)).returning({ id: metaAdsViews.id }))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.delete(metaAdsViews).where(eq(metaAdsViews.id, shared!.id)).returning({ id: metaAdsViews.id }))).toEqual([]);
    // Their own view can't be handed to the team.
    expect(await pgError(as(ids.clientUser, (tx) => tx.update(metaAdsViews).set({ ownerId: null }).where(eq(metaAdsViews.name, "Mine"))))).toBe("42501");
    // Other agencies see none of it; anon has no access at all.
    expect(await names(ids.ownerB)).toEqual([]);
    const anonRead = await t.admin.execute<{ ok: boolean }>(sql`select has_table_privilege('anon', 'public.meta_ads_views', 'select') as ok`);
    expect(anonRead[0]!.ok).toBe(false);
    // Changes are audited.
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'meta_ads_views'`);
    expect(audited[0]!.n).toBeGreaterThan(0);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
  });

  it("Meta Ads custom metrics: shared ones for the team (Meta Ads manage to change), personal ones for their owner only", async () => {
    const { metaAdsCustomMetrics, subAccountMembers } = await import("../src/schema");
    const metric = (o: Partial<typeof metaAdsCustomMetrics.$inferInsert>) => ({ agencyId: ids.agencyA, subAccountId: ids.subA1, key: "cm_team0001", name: "Abandoned carts", formula: "meta_add_to_cart - meta_purchases", ...o });
    const [shared] = await as(ids.clientAdmin, (tx) => tx.insert(metaAdsCustomMetrics).values(metric({ createdBy: ids.clientAdmin })).returning({ id: metaAdsCustomMetrics.id }));
    await as(ids.clientAdmin, (tx) => tx.insert(metaAdsCustomMetrics).values(metric({ key: "cm_admin0001", name: "Admin's", ownerId: ids.clientAdmin })));
    // Keys are unique in the account and must look like cm_…; formats are the catalog's.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdsCustomMetrics).values(metric({ name: "Dup", ownerId: ids.clientAdmin }))))).toBe("23505");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdsCustomMetrics).values(metric({ key: "spend", ownerId: ids.clientAdmin }))))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdsCustomMetrics).values(metric({ key: "cm_badfmt01", format: "html", ownerId: ids.clientAdmin }))))).toBe("23514");
    // Someone else's personal metric, or a made-up author, is refused.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdsCustomMetrics).values(metric({ key: "cm_x0000001", ownerId: ids.clientUser }))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaAdsCustomMetrics).values(metric({ key: "cm_x0000002", createdBy: ids.ownerA }))))).toBe("42501");
    // Without the Meta Ads module: nothing to read, nothing to save.
    const names = (who: string) => as(who, async (tx) => (await tx.select({ name: metaAdsCustomMetrics.name }).from(metaAdsCustomMetrics)).map((r) => r.name).sort());
    expect(await names(ids.clientUser)).toEqual([]);
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(metaAdsCustomMetrics).values(metric({ key: "cm_user0001", name: "Mine", ownerId: ids.clientUser }))))).toBe("42501");
    // With it (but not "Connect and change Meta Ads"): the shared metric and their own, never the admin's own.
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "meta_ads"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    await as(ids.clientUser, (tx) => tx.insert(metaAdsCustomMetrics).values(metric({ key: "cm_user0001", name: "Mine", ownerId: ids.clientUser, createdBy: ids.clientUser })));
    expect(await names(ids.clientUser)).toEqual(["Abandoned carts", "Mine"]);
    expect(await names(ids.clientAdmin)).toEqual(["Abandoned carts", "Admin's"]);
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(metaAdsCustomMetrics).values(metric({ key: "cm_user0002", name: "Shared by user" }))))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.update(metaAdsCustomMetrics).set({ name: "Renamed" }).where(eq(metaAdsCustomMetrics.id, shared!.id)).returning({ id: metaAdsCustomMetrics.id }))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.delete(metaAdsCustomMetrics).where(eq(metaAdsCustomMetrics.id, shared!.id)).returning({ id: metaAdsCustomMetrics.id }))).toEqual([]);
    // Their own metric can't be handed to the team.
    expect(await pgError(as(ids.clientUser, (tx) => tx.update(metaAdsCustomMetrics).set({ ownerId: null }).where(eq(metaAdsCustomMetrics.name, "Mine"))))).toBe("42501");
    // Other agencies see none of it; anon has no access at all.
    expect(await names(ids.ownerB)).toEqual([]);
    const anon = await t.admin.execute<{ ok: boolean }>(sql`select has_table_privilege('anon', 'public.meta_ads_custom_metrics', 'select') or has_table_privilege('anon', 'public.meta_ads_custom_metrics', 'insert') as ok`);
    expect(anon[0]!.ok).toBe(false);
    // Changes are audited, and updated_at is kept.
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'meta_ads_custom_metrics'`);
    expect(audited[0]!.n).toBeGreaterThan(0);
    await as(ids.clientAdmin, (tx) => tx.update(metaAdsCustomMetrics).set({ formula: "meta_add_to_cart" }).where(eq(metaAdsCustomMetrics.id, shared!.id)));
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
  });
});

describe("google analytics", () => {
  it("agency owners connect Google; tokens are never readable; managed accounts: the agency links, self-managed: their admins", async () => {
    const { gaConnections, gaLinks, subAccountMembers } = await import("../src/schema");
    // Only the agency's GA people save the agency's Google connection; members see who connected, never the token.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(gaConnections).values({ agencyId: ids.agencyA, encryptedRefreshToken: "v1.x" })))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.insert(gaConnections).values({ agencyId: ids.agencyA, encryptedRefreshToken: "v1.agency", googleEmail: "ga@example.com" }));
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select encrypted_refresh_token from ga_connections`)))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.select({ e: gaConnections.googleEmail }).from(gaConnections))).toEqual([{ e: "ga@example.com" }]);
    expect(await as(ids.ownerB, (tx) => tx.select({ a: gaConnections.agencyId }).from(gaConnections))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(gaConnections).values({ agencyId: ids.agencyA, encryptedRefreshToken: "v1.y" })))).toBe("42501");
    const agencyCreds = (who: string) => as(who, (tx) => tx.execute<{ encrypted_refresh_token: string }>(sql`select * from app.get_agency_ga_credentials(${ids.agencyA})`));
    expect((await agencyCreds(ids.ownerA))[0]!.encrypted_refresh_token).toBe("v1.agency");
    expect(await pgError(agencyCreds(ids.clientAdmin))).toBe("42501");
    expect(await pgError(agencyCreds(ids.ownerB))).toBe("42501");

    // A managed client account: its admins can't link a property; the agency can.
    const link = { agencyId: ids.agencyA, subAccountId: ids.subA1, source: "agency", propertyId: "123456789", propertyName: "Clinic site", measurementId: "G-ABC1234XYZ" };
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(gaLinks).values(link)))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.insert(gaLinks).values(link));
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(gaLinks).values({ ...link, subAccountId: ids.subA2, propertyId: "abc" })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(gaLinks).values({ ...link, subAccountId: ids.subA2, measurementId: "UA-1234-1" })))).toBe("23514");
    // Only a client's own link keeps a token.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(gaLinks).values({ ...link, subAccountId: ids.subA2, encryptedRefreshToken: "v1.z" })))).toBe("23514");
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(gaLinks).values({ ...link, agencyId: ids.agencyB })))).toBeDefined();
    expect(await as(ids.ownerB, (tx) => tx.select({ id: gaLinks.id }).from(gaLinks))).toEqual([]);

    // Reading: Reporting (or the agency's GA people), never the token column.
    const read = (who: string) => as(who, (tx) => tx.select({ p: gaLinks.propertyId }).from(gaLinks).where(eq(gaLinks.subAccountId, ids.subA1)));
    expect(await read(ids.clientUser)).toEqual([]);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "reporting"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect(await read(ids.clientUser)).toEqual([{ p: "123456789" }]);
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(sql`select encrypted_refresh_token from ga_links`)))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.delete(gaLinks).returning({ id: gaLinks.id }))).toEqual([]);

    // A self-managed account: its own admins connect their Google account; plain users still can't.
    await t.admin.execute(sql`update sub_accounts set management = 'self' where id = ${ids.subA1}::uuid`);
    try {
      await as(ids.clientAdmin, (tx) => tx.update(gaLinks).set({ source: "client", encryptedRefreshToken: "v1.client", googleEmail: "me@example.com" }).where(eq(gaLinks.subAccountId, ids.subA1)));
      const clientCreds = (who: string) => as(who, (tx) => tx.execute<{ encrypted_refresh_token: string }>(sql`select * from app.get_client_ga_credentials(${ids.subA1})`));
      expect((await clientCreds(ids.clientAdmin))[0]!.encrypted_refresh_token).toBe("v1.client");
      expect(await pgError(clientCreds(ids.clientUser))).toBe("42501");
      expect(await pgError(clientCreds(ids.ownerB))).toBe("42501");
      expect(await pgError(as(ids.clientUser, (tx) => tx.update(gaLinks).set({ propertyName: "x" }).where(eq(gaLinks.subAccountId, ids.subA1)).returning({ id: gaLinks.id })))).toBeUndefined();
      expect((await t.admin.select({ n: gaLinks.propertyName }).from(gaLinks).where(eq(gaLinks.subAccountId, ids.subA1)))[0]!.n).toBe("Clinic site");
    } finally {
      await t.admin.execute(sql`update sub_accounts set management = 'managed' where id = ${ids.subA1}::uuid`);
    }
  });

  it("snapshots: only the sync writes them (service role); Reporting reads them; another property forgets the old numbers", async () => {
    const { gaLinks, gaDailyMetrics, gaSync, subAccountMembers } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    // Due, with the client's own token (it's linked as 'client' above); people can't ask for it.
    const due = await service((tx) => tx.execute<{ property_id: string; source: string; encrypted_refresh_token: string; backfill_done: boolean }>(sql`select * from app.ga_sync_due(10, array[${ids.subA1}::uuid], 55)`));
    expect(due).toEqual([expect.objectContaining({ property_id: "123456789", source: "client", encrypted_refresh_token: "v1.client", backfill_done: false })]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select * from app.ga_sync_due(10, null, 55)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.ga_sync_fail(${ids.subA1}::uuid, '123456789', 'x', 5)`)))).toBe("42501");

    const rows = [
      { date: "2026-12-01", kind: "total", sessions: 100, total_users: 80, new_users: 50, active_users: 75, engaged_sessions: 60, engagement_seconds: 4500.5, key_events: 4 },
      { date: "2026-12-01", kind: "total", sessions: 999 }, // a duplicate is kept once
      { date: "2026-12-02", kind: "location", dim1: "India", dim2: "Maharashtra", dim3: "Mumbai", sessions: "abc", key_events: -3 }, // junk numbers count as 0
      { date: "2025-01-01", kind: "total", sessions: 5 }, // outside the range: ignored
      { date: "2026-12-02", kind: "bogus", sessions: 5 }, // unknown breakdown: ignored
    ];
    const save = (property = "123456789") =>
      service((tx) => tx.execute<{ n: number }>(sql`select app.ga_sync_save(${ids.subA1}::uuid, ${property}, '2026-12-01', '2026-12-02', ${JSON.stringify(rows)}::jsonb, true, '2026-12-01', false) as n`));
    expect(Number((await save())[0]!.n)).toBe(2);
    expect(Number((await save("999"))[0]!.n)).toBe(0); // not the linked property
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.ga_sync_save(${ids.subA1}::uuid, '123456789', '2026-12-01', '2026-12-02', '[]'::jsonb, true, null, false)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(gaDailyMetrics).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, propertyId: "123456789", date: "2026-12-03", kind: "total" })))).toBe("42501");

    // Reporting reads them; other agencies and people without the module see none.
    const metrics = (who: string) => as(who, (tx) => tx.select({ kind: gaDailyMetrics.kind, s: gaDailyMetrics.sessions, k: gaDailyMetrics.keyEvents }).from(gaDailyMetrics).orderBy(gaDailyMetrics.kind));
    expect(await metrics(ids.clientUser)).toEqual([
      { kind: "location", s: 0, k: "0.00" },
      { kind: "total", s: 100, k: "4.00" },
    ]);
    expect(await metrics(ids.ownerB)).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select({ p: gaSync.propertyId }).from(gaSync))).toEqual([{ p: "123456789" }]);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect(await metrics(ids.clientUser)).toEqual([]);

    // A failure keeps the numbers and waits before trying again.
    await service((tx) => tx.execute(sql`select app.ga_sync_fail(${ids.subA1}::uuid, '123456789', 'quota', 15)`));
    expect(await service((tx) => tx.execute(sql`select * from app.ga_sync_due(10, array[${ids.subA1}::uuid], 55)`))).toHaveLength(0);
    expect((await t.admin.select({ e: gaSync.error }).from(gaSync).where(eq(gaSync.subAccountId, ids.subA1)))[0]!.e).toBe("quota");

    // Linking another property forgets the old one's numbers and sync state; unlinking (deleting) too.
    await as(ids.ownerA, (tx) => tx.update(gaLinks).set({ propertyId: "555", source: "agency", encryptedRefreshToken: null }).where(eq(gaLinks.subAccountId, ids.subA1)));
    expect(await t.admin.select().from(gaDailyMetrics).where(eq(gaDailyMetrics.subAccountId, ids.subA1))).toEqual([]);
    expect(await t.admin.select().from(gaSync).where(eq(gaSync.subAccountId, ids.subA1))).toEqual([]);
    const agencyDue = await service((tx) => tx.execute<{ property_id: string; encrypted_refresh_token: string }>(sql`select * from app.ga_sync_due(10, array[${ids.subA1}::uuid], 55)`));
    expect(agencyDue[0]).toMatchObject({ property_id: "555", encrypted_refresh_token: "v1.agency" });
    await as(ids.ownerA, (tx) => tx.delete(gaLinks).where(eq(gaLinks.subAccountId, ids.subA1)));
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type in ('ga_links', 'ga_connections')`);
    expect(audited[0]!.n).toBeGreaterThan(2);
  });

  it("published pages get the GA4 Measurement ID: the site's own, else the linked property's; only a G- id", async () => {
    const { gaLinks, siteTrackingSettings } = await import("../src/schema");
    const content = { theme: { primaryColor: "#000000", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [] };
    const [page] = await as(ids.ownerA, (tx) => tx.insert(pages).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, title: "GA", slug: "ga-page", content, publishedContent: content, publishedAt: new Date() }).returning());
    const ga4 = () => withAnon(t.admin, (tx) => tx.execute<{ t: { ga4_id: string | null } }>(sql`select app.published_page_tracking(${page!.id}::uuid) as t`)).then((r) => r[0]!.t.ga4_id);
    expect(await ga4()).toBeNull();
    await as(ids.ownerA, (tx) => tx.insert(gaLinks).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, source: "agency", propertyId: "777", measurementId: "G-LINKED123" }));
    expect(await ga4()).toBe("G-LINKED123");
    // The site's own ID wins; it needs no custom-code permission (the account's admins set it).
    await as(ids.ownerA, (tx) => tx.insert(siteTrackingSettings).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, ga4MeasurementId: "G-SITE4567" }));
    expect(await ga4()).toBe("G-SITE4567");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(siteTrackingSettings).set({ ga4MeasurementId: "G-x<script>" }).where(eq(siteTrackingSettings.subAccountId, ids.subA2))))).toBe("23514");
    await as(ids.ownerA, (tx) => tx.delete(siteTrackingSettings).where(eq(siteTrackingSettings.subAccountId, ids.subA2)));
    await as(ids.ownerA, (tx) => tx.delete(gaLinks).where(eq(gaLinks.subAccountId, ids.subA2)));
    await as(ids.ownerA, (tx) => tx.delete(pages).where(eq(pages.id, page!.id)));
  });
});

describe("microsoft clarity", () => {
  it("settings: the account's admins write; Reporting reads without the token; the sync's columns are the server's", async () => {
    const { claritySettings, claritySnapshots, subAccountMembers } = await import("../src/schema");
    const row = { agencyId: ids.agencyA, subAccountId: ids.subA1, projectId: "abcd1234ef", encryptedToken: "v1.sealed", tokenHint: "WXYZ", tokenKey: "a".repeat(64) };
    // Plain users and other agencies can't; a bad project id or a token without its hash is refused.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(claritySettings).values(row)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(claritySettings).values(row)))).toBeDefined();
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(claritySettings).values({ ...row, projectId: 'x"><script>' })))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(claritySettings).values({ ...row, tokenKey: null })))).toBe("23514");
    // An insert can't fake the sync's state.
    await as(ids.clientAdmin, (tx) => tx.insert(claritySettings).values({ ...row, syncedAt: new Date(), lastManualAt: new Date(), error: "x" }));
    expect((await t.admin.select().from(claritySettings).where(eq(claritySettings.subAccountId, ids.subA1)))[0]).toMatchObject({ syncedAt: null, lastManualAt: null, error: null });
    // Nobody signed in reads the token or its hash, nor updates the sync's columns.
    for (const col of [sql`encrypted_token`, sql`token_key`]) expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select ${col} from clarity_settings`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`update clarity_settings set last_manual_at = null`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`update clarity_settings set synced_at = now()`)))).toBe("42501");
    // Reporting reads the project; others don't.
    const read = (who: string) => as(who, (tx) => tx.select({ p: claritySettings.projectId, h: claritySettings.tokenHint }).from(claritySettings));
    expect(await read(ids.clientUser)).toEqual([]);
    expect(await read(ids.ownerB)).toEqual([]);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "reporting"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect(await read(ids.clientUser)).toEqual([{ p: "abcd1234ef", h: "WXYZ" }]);
    expect(await as(ids.clientUser, (tx) => tx.update(claritySettings).set({ enabled: false }).returning({ id: claritySettings.subAccountId }))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.delete(claritySettings).returning({ id: claritySettings.subAccountId }))).toEqual([]);

    // Snapshots: only the service role's functions write them; Reporting reads them; the call counts are nobody's.
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(claritySnapshots).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, projectId: "abcd1234ef", day: "2026-12-01", metrics: {} })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.clarity_sync_claim(${ids.subA1}::uuid, true)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from clarity_api_usage`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.clarity_sync_due(5)`)))).toBe("42501");
    const [claim] = await service((tx) => tx.execute<{ status: string; encrypted_token: string }>(sql`select * from app.clarity_sync_claim(${ids.subA1}::uuid, true)`));
    expect(claim).toMatchObject({ status: "ok", encrypted_token: "v1.sealed" });
    await service((tx) => tx.execute(sql`select app.clarity_sync_save(${ids.subA1}::uuid, 'abcd1234ef', '{"sessions":10}'::jsonb)`));
    const snaps = (who: string) => as(who, (tx) => tx.select({ p: claritySnapshots.projectId }).from(claritySnapshots));
    expect(await snaps(ids.clientUser)).toEqual([{ p: "abcd1234ef" }]);
    expect(await snaps(ids.ownerB)).toEqual([]);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect(await snaps(ids.clientUser)).toEqual([]);

    // Disconnecting (the agency can too) removes the numbers, and it's audited.
    await as(ids.ownerA, (tx) => tx.delete(claritySettings).where(eq(claritySettings.subAccountId, ids.subA1)));
    expect(await t.admin.select().from(claritySnapshots).where(eq(claritySnapshots.subAccountId, ids.subA1))).toEqual([]);
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'clarity_settings'`);
    expect(audited[0]!.n).toBeGreaterThanOrEqual(2);
  });
});

describe("oauth (MCP connector)", () => {
  it("people see and revoke only their own app approvals; codes and tokens only via the functions", async () => {
    const { oauthClients, oauthCodes, oauthTokens } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(oauthClients).values({ id: "mcp_x", name: "x", redirectUris: ["https://a.example/cb"] })))).toBe("42501");
    await service((tx) => tx.execute(sql`select app.oauth_register_client('mcp_rls', null, 'App', array['https://a.example/cb'])`));
    expect(await pgError(as(ids.ownerA, (tx) => tx.select().from(oauthClients)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.oauth_register_client('mcp_y', null, 'x', array['https://a.example/cb'])`)))).toBe("42501");
    // Approving creates a code only for the signed-in person and a registered redirect.
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.oauth_create_code('h1', 'mcp_rls', 'https://evil.example/cb', ${"a".repeat(43)}, 'mcp', null)`)))).toBe("22023");
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.oauth_create_code('h1', 'mcp_rls', 'https://a.example/cb', ${"a".repeat(43)}, 'mcp', null)`));
    expect(await pgError(as(ids.ownerA, (tx) => tx.select().from(oauthCodes)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.oauth_take_code('h1', 'mcp_rls', 'https://a.example/cb')`)))).toBe("42501");
    const [code] = await service((tx) => tx.execute<{ user_id: string }>(sql`select * from app.oauth_take_code('h1', 'mcp_rls', 'https://a.example/cb')`));
    expect(code!.user_id).toBe(ids.ownerA);
    expect(await service((tx) => tx.execute(sql`select * from app.oauth_take_code('h1', 'mcp_rls', 'https://a.example/cb')`))).toHaveLength(0); // once only
    await service((tx) => tx.execute(sql`select app.oauth_issue_tokens('mcp_rls', ${ids.ownerA}::uuid, 'ah', 'rh', now() + interval '1 hour', now() + interval '30 days', 'mcp')`));
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select access_hash from oauth_tokens`)))).toBe("42501");
    expect((await as(ids.ownerA, (tx) => tx.select({ id: oauthTokens.id }).from(oauthTokens))).length).toBe(1);
    expect(await as(ids.ownerB, (tx) => tx.select({ id: oauthTokens.id }).from(oauthTokens))).toEqual([]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.oauth_resolve_token('ah')`)))).toBe("42501");
    expect((await service((tx) => tx.execute<{ user_id: string }>(sql`select * from app.oauth_resolve_token('ah')`)))[0]!.user_id).toBe(ids.ownerA);
    expect(await as(ids.ownerB, (tx) => tx.update(oauthTokens).set({ revokedAt: new Date() }).returning({ id: oauthTokens.id }))).toEqual([]);
    await as(ids.ownerA, (tx) => tx.update(oauthTokens).set({ revokedAt: new Date() }));
    expect(await service((tx) => tx.execute(sql`select * from app.oauth_resolve_token('ah')`))).toHaveLength(0);
  });
});

describe("team workspace (boards, team chat, quick notes)", () => {
  it("boards are private to their owner and agency owners; chat and notes are team-only", async () => {
    const { agencyMembers, teamTasks, teamChatMessages, teamChatReads, teamNotes } = await import("../src/schema");
    const staff = await t.createUser("team-staff@example.com");
    await t.admin.insert(agencyMembers).values({ agencyId: ids.agencyA, userId: staff, role: "staff" });
    // Staff hands a task to the owner (without RETURNING), and adds one to their own board.
    await as(staff, (tx) => tx.insert(teamTasks).values({ agencyId: ids.agencyA, boardUserId: ids.ownerA, title: "For the owner", createdBy: staff }));
    const [own] = await as(staff, (tx) => tx.insert(teamTasks).values({ agencyId: ids.agencyA, boardUserId: staff, title: "Mine", createdBy: staff }).returning({ id: teamTasks.id }));
    expect(await pgError(as(staff, (tx) => tx.insert(teamTasks).values({ agencyId: ids.agencyA, boardUserId: ids.clientAdmin, title: "x", createdBy: staff })))).toBe("42501");
    expect(await pgError(as(staff, (tx) => tx.insert(teamTasks).values({ agencyId: ids.agencyA, boardUserId: staff, title: "x", createdBy: ids.ownerA })))).toBe("42501");
    expect((await as(staff, (tx) => tx.select({ title: teamTasks.title }).from(teamTasks))).map((r) => r.title)).toEqual(["Mine"]);
    expect((await as(ids.ownerA, (tx) => tx.select({ title: teamTasks.title }).from(teamTasks))).map((r) => r.title).sort()).toEqual(["For the owner", "Mine"]);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(teamTasks))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(teamTasks))).toEqual([]);
    // Handing over goes through the function (to agency members only).
    expect(await pgError(as(staff, (tx) => tx.execute(sql`select app.hand_team_task(${own!.id}, ${ids.clientAdmin})`)))).toBe("42501");
    expect((await as(ids.ownerB, (tx) => tx.execute<{ ok: boolean }>(sql`select app.hand_team_task(${own!.id}, ${ids.ownerB}) as ok`)))[0]!.ok).toBe(false);
    expect((await as(staff, (tx) => tx.execute<{ ok: boolean }>(sql`select app.hand_team_task(${own!.id}, ${ids.ownerA}) as ok`)))[0]!.ok).toBe(true);
    expect(await as(staff, (tx) => tx.select().from(teamTasks))).toEqual([]);

    // Team chat: agency members post as themselves; client users can't read or post.
    await as(staff, (tx) => tx.insert(teamChatMessages).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, authorUserId: staff, body: "Team only" }));
    expect(await pgError(as(staff, (tx) => tx.insert(teamChatMessages).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, authorUserId: ids.ownerA, body: "spoof" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(teamChatMessages).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, authorUserId: ids.clientAdmin, body: "hi" })))).toBe("42501");
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(teamChatMessages))).toEqual([]);
    expect(await pgError(as(staff, (tx) => tx.update(teamChatMessages).set({ body: "edited" })))).toBe("42501");
    await as(staff, (tx) => tx.insert(teamChatReads).values({ userId: staff, subAccountId: ids.subA1 }));
    expect(await pgError(as(staff, (tx) => tx.insert(teamChatReads).values({ userId: ids.ownerA, subAccountId: ids.subA1 })))).toBe("42501");

    // Quick notes: team-only.
    await as(staff, (tx) => tx.insert(teamNotes).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, title: "Logins", updatedBy: staff }));
    expect((await as(ids.ownerA, (tx) => tx.select().from(teamNotes))).length).toBe(1);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(teamNotes))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(teamNotes).values({ agencyId: ids.agencyA, subAccountId: ids.subA1 })))).toBe("42501");
  });

  it("an assigned project task is a card on the assignee's board, kept in step both ways", async () => {
    const { agencyMembers, teamTasks, projects, projectPhases, projectTasks } = await import("../src/schema");
    const staff = await t.createUser("card-staff@example.com");
    await t.admin.insert(agencyMembers).values({ agencyId: ids.agencyA, userId: staff, role: "staff" });
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [project] = await t.admin.insert(projects).values({ ...base, name: "Card project" }).returning({ id: projects.id });
    const [phase] = await t.admin.insert(projectPhases).values({ ...base, projectId: project!.id, name: "Build" }).returning({ id: projectPhases.id });
    const [task, other, clientTask] = await t.admin
      .insert(projectTasks)
      .values([
        { ...base, projectId: project!.id, phaseId: phase!.id, name: "Write the VSL", position: 0 },
        { ...base, projectId: project!.id, phaseId: phase!.id, name: "Edit the video", position: 1 },
        { ...base, projectId: project!.id, phaseId: phase!.id, name: "Send logins", position: 2, owner: "client" },
      ])
      .returning({ id: projectTasks.id });
    // This test's cards (the boards also hold the previous test's own tasks).
    const names = ["Write the VSL", "Write the VSL script", "Edit the video", "Send logins"];
    const cardsOf = (user: string) => t.admin.select().from(teamTasks).where(and(eq(teamTasks.boardUserId, user), eq(teamTasks.agencyId, ids.agencyA), inArray(teamTasks.title, names)));
    const assign = (id: string, user: string | null) => as(ids.ownerA, (tx) => tx.update(projectTasks).set({ assigneeId: user }).where(eq(projectTasks.id, id)));

    // Assigning puts a card in the assignee's To do; renaming follows; a client task never gets one.
    await assign(task!.id, staff);
    await t.admin.update(projectTasks).set({ assigneeId: staff }).where(eq(projectTasks.id, clientTask!.id));
    let [card] = await cardsOf(staff);
    expect(card).toMatchObject({ title: "Write the VSL", status: "todo", projectTaskId: task!.id, subAccountId: ids.subA1, createdBy: ids.ownerA });
    expect((await cardsOf(staff)).length).toBe(1);
    await as(ids.ownerA, (tx) => tx.update(projectTasks).set({ name: "Write the VSL script" }).where(eq(projectTasks.id, task!.id)));
    expect((await cardsOf(staff))[0]!.title).toBe("Write the VSL script");
    // The assignee sees it under RLS.
    expect((await as(staff, (tx) => tx.select({ id: teamTasks.id }).from(teamTasks))).map((r) => r.id)).toEqual([card!.id]);

    // Doing stays on the board; dragging into Done ticks the task (as the assignee), and unticking brings it back.
    await as(staff, (tx) => tx.update(teamTasks).set({ status: "doing" }).where(eq(teamTasks.id, card!.id)));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.board_set_project_task(${card!.id}, true)`)))).toBe("P0002");
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.board_set_project_task(${card!.id}, true)`)))).toBe("P0002");
    expect((await as(staff, (tx) => tx.execute<{ ok: boolean }>(sql`select app.board_set_project_task(${card!.id}, true) as ok`)))[0]!.ok).toBe(true);
    expect((await t.admin.select().from(projectTasks).where(eq(projectTasks.id, task!.id)))[0]).toMatchObject({ done: true, completedBy: staff });
    [card] = await cardsOf(staff);
    expect(card).toMatchObject({ status: "done", completedAt: expect.any(Date) });
    await as(ids.ownerA, (tx) => tx.update(projectTasks).set({ done: false }).where(eq(projectTasks.id, task!.id)));
    expect((await cardsOf(staff))[0]).toMatchObject({ status: "todo", completedAt: null });

    // Someone else's assigned task: only with the project rights (the owner), not as a colleague.
    await assign(other!.id, ids.ownerA);
    const [ownerCard] = await cardsOf(ids.ownerA);
    expect(ownerCard).toMatchObject({ title: "Edit the video", status: "todo" });
    expect(await pgError(as(staff, (tx) => tx.execute(sql`select app.board_set_project_task(${ownerCard!.id}, true)`)))).toBe("P0002");

    // Handing the card over reassigns the task; Unassign me removes the card.
    expect((await as(ids.ownerA, (tx) => tx.execute<{ ok: boolean }>(sql`select app.hand_team_task(${ownerCard!.id}, ${staff}) as ok`)))[0]!.ok).toBe(true);
    expect((await t.admin.select().from(projectTasks).where(eq(projectTasks.id, other!.id)))[0]!.assigneeId).toBe(staff);
    expect((await cardsOf(staff)).map((c) => c.title).sort()).toEqual(["Edit the video", "Write the VSL script"]);
    expect(await cardsOf(ids.ownerA)).toEqual([]);
    const editCard = (await cardsOf(staff)).find((c) => c.title === "Edit the video")!;
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.board_unassign_project_task(${editCard.id})`)))).toBe("P0002");
    await as(staff, (tx) => tx.execute(sql`select app.board_unassign_project_task(${editCard.id})`));
    expect((await t.admin.select().from(projectTasks).where(eq(projectTasks.id, other!.id)))[0]!.assigneeId).toBeNull();
    expect((await cardsOf(staff)).map((c) => c.title)).toEqual(["Write the VSL script"]);

    // Deleting a task removes its open card; a card already in Done stays as history, unlinked.
    await assign(other!.id, staff);
    await as(ids.ownerA, (tx) => tx.update(projectTasks).set({ done: true }).where(eq(projectTasks.id, task!.id)));
    await as(ids.ownerA, (tx) => tx.delete(projectTasks).where(inArray(projectTasks.id, [task!.id, other!.id])));
    expect((await cardsOf(staff)).map((c) => ({ title: c.title, status: c.status, projectTaskId: c.projectTaskId }))).toEqual([{ title: "Write the VSL script", status: "done", projectTaskId: null }]);
  });
});

describe("built-in email (SES)", () => {
  it("admins add and remove domains but only the server sets their status; settings and pauses are guarded; usage is read-only", async () => {
    const { sendingDomains, emailSettings, emailUsage } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };

    // Domains: users can't add; admins can't add one that's already "verified"; nobody updates status directly.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(sendingDomains).values({ ...base, domain: "client.example.com" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(sendingDomains).values({ ...base, domain: "fake.example.com", status: "verified" })))).toBe("42501");
    const [dom] = await as(ids.clientAdmin, (tx) => tx.insert(sendingDomains).values({ ...base, domain: "client.example.com" }).returning({ id: sendingDomains.id }));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(sendingDomains).set({ status: "verified" }).where(eq(sendingDomains.id, dom!.id))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.set_sending_domain_status(${dom!.id}, 'verified', null, null)`)))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.execute(sql`select app.set_sending_domain_tokens(${dom!.id}, '{a,b,c}', 'bounce.client.example.com')`));
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.set_sending_domain_tokens(${dom!.id}, '{x}', 'x')`)))).toBe("42501");
    await service((tx) => tx.execute(sql`select app.set_sending_domain_status(${dom!.id}, 'verified', 'SUCCESS', null)`));
    expect((await as(ids.clientAdmin, (tx) => tx.select().from(sendingDomains)))[0]).toMatchObject({ status: "verified", dkimTokens: ["a", "b", "c"] });
    expect(await as(ids.ownerB, (tx) => tx.select().from(sendingDomains))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(sendingDomains))).toEqual([]); // no Conversations module
    // The same domain can't be claimed by another account.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(sendingDomains).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, domain: "client.example.com" })))).toBe("23505");

    // Settings: created through the function; admins change the sender but not the alias or the pause.
    const [s] = await as(ids.clientAdmin, (tx) => tx.execute<{ fallback_local: string; provider: string }>(sql`select * from app.email_settings_for(${ids.subA1})`));
    expect(s).toMatchObject({ provider: "builtin_ses", fallback_local: expect.stringMatching(/^client-one-[0-9a-f]{6}$/) });
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(sql`select app.email_settings_for(${ids.subA1})`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(emailSettings).values({ ...base, fallbackLocal: "mine" })))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.update(emailSettings).set({ fromLocal: "hello", domainId: dom!.id, physicalAddress: "1 MG Road" }).where(eq(emailSettings.subAccountId, ids.subA1)));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(emailSettings).set({ fallbackLocal: "ceo" }).where(eq(emailSettings.subAccountId, ids.subA1))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(emailSettings).set({ pausedAt: null }).where(eq(emailSettings.subAccountId, ids.subA1))))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.update(emailSettings).set({ fromName: "x" }).where(eq(emailSettings.subAccountId, ids.subA1)).returning({ id: emailSettings.subAccountId }))).toEqual([]);
    // Only agency staff resume a pause.
    await t.admin.update(emailSettings).set({ pausedAt: new Date(), pauseReason: "test" }).where(eq(emailSettings.subAccountId, ids.subA1));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.resume_email_sending(${ids.subA1})`)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.resume_email_sending(${ids.subA1})`)))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.resume_email_sending(${ids.subA1})`));
    expect((await t.admin.select().from(emailSettings).where(eq(emailSettings.subAccountId, ids.subA1)))[0]).toMatchObject({ pausedAt: null, resumedAt: expect.any(Date) });
    // Removing the domain clears it from the settings (and only it).
    await as(ids.clientAdmin, (tx) => tx.delete(sendingDomains).where(eq(sendingDomains.id, dom!.id)));
    expect((await t.admin.select().from(emailSettings).where(eq(emailSettings.subAccountId, ids.subA1)))[0]).toMatchObject({ domainId: null, subAccountId: ids.subA1 });

    // Usage: written by the server, read by the agency and the account's admins.
    await service((tx) => tx.execute(sql`select app.email_count_sent(${ids.subA1})`));
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(emailUsage).values({ ...base, day: "2026-01-01", sent: 5 })))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.select({ sent: emailUsage.sent }).from(emailUsage))).toEqual([{ sent: 1 }]);
    expect(await as(ids.clientAdmin, (tx) => tx.select({ sent: emailUsage.sent }).from(emailUsage))).toEqual([{ sent: 1 }]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(emailUsage))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(emailUsage))).toEqual([]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.email_count_sent(${ids.subA1})`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.ses_event('x', 'Delivery', '{}', null, false)`)))).toBe("42501");
    // The mailbox's Sent-folder sync: server only.
    const nil = "00000000-0000-0000-0000-000000000000";
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.record_mailbox_sent_email(${nil}::uuid, '{a@b.in}', 's', 'b', '<m@x>', '{}', '[]')`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.set_mailbox_message_files(${nil}::uuid, '[]', null)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.set_imap_sent_state(${nil}::uuid, 'Sent', '1', 1)`)))).toBe("42501");
    // Inbound email (SES receiving): the server stores replies; the client's admins choose the reply settings.
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.record_ses_inbound(${ids.subA1}, null, 'a@b.in', null, 's', 'b', '<m@x>', '{}')`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.set_ses_inbound_files(${nil}::uuid, '[]', null)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.email_reply_target(${ids.subA1}, 'x@y.in')`)))).toBe("42501");
    // WhatsApp Embedded Signup: routing the app-level webhook and noting webhooks are server only.
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.whatsapp_embedded_channels('123', null)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.whatsapp_webhook_seen(${nil}::uuid, true)`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.whatsapp_embedded_channels('123', null)`)))).toBe("42501");
    expect(await service((tx) => tx.execute(sql`select * from app.whatsapp_embedded_channels('123', null)`))).toHaveLength(0);
    // Registering numbers later (Embedded Signup numbers whose /register failed at connect): server only.
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.whatsapp_set_registration(${nil}::uuid, '{}'::jsonb, null, null)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.whatsapp_registrations_due(5)`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.whatsapp_registrations_due(5)`)))).toBe("42501");
    expect(await service((tx) => tx.execute(sql`select * from app.whatsapp_registrations_due(5)`))).toHaveLength(0);
    await as(ids.clientAdmin, (tx) => tx.update(emailSettings).set({ inboundReplies: false, inboundForwardTo: "desk@a1.in", inboundCreateContacts: true }).where(eq(emailSettings.subAccountId, ids.subA1)));
    expect(await as(ids.ownerB, (tx) => tx.update(emailSettings).set({ inboundForwardTo: "evil@b.in" }).where(eq(emailSettings.subAccountId, ids.subA1)).returning())).toEqual([]);
    expect((await service((tx) => tx.execute(sql`select inbound_replies from app.email_reply_target(${ids.subA1}, 'x@y.in')`)))[0]).toMatchObject({ inbound_replies: false });
    expect((await as(ids.clientAdmin, (tx) => tx.select({ f: emailSettings.inboundForwardTo }).from(emailSettings).where(eq(emailSettings.subAccountId, ids.subA1))))[0]).toEqual({ f: "desk@a1.in" });
    await as(ids.clientAdmin, (tx) => tx.update(emailSettings).set({ inboundReplies: true, inboundForwardTo: null, inboundCreateContacts: false }).where(eq(emailSettings.subAccountId, ids.subA1)));
    // SES tenants: only the server reads and records them; admins can't change the columns either.
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.email_tenant_state(${ids.subA1})`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.email_tenant_record(${ids.subA1}, 'sa-x', '{arn}')`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(emailSettings).set({ sesTenant: "sa-x" }).where(eq(emailSettings.subAccountId, ids.subA1))))).toBe("42501");
    await service((tx) => tx.execute(sql`select app.email_tenant_record(${ids.subA1}, 'sa-1', '{arn:b,arn:a}')`));
    await service((tx) => tx.execute(sql`select app.email_tenant_record(${ids.subA1}, 'sa-1', '{arn:a,arn:c}')`));
    expect(await service((tx) => tx.execute(sql`select * from app.email_tenant_state(${ids.subA1})`))).toEqual([{ tenant: "sa-1", resources: ["arn:a", "arn:b", "arn:c"] }]);
    await service((tx) => tx.execute(sql`select app.email_tenant_record(${ids.subA1}, 'sa-2', '{arn:d}')`));
    expect(await service((tx) => tx.execute(sql`select * from app.email_tenant_state(${ids.subA1})`))).toEqual([{ tenant: "sa-2", resources: ["arn:d"] }]);
    await service((tx) => tx.execute(sql`select app.email_tenant_record(${ids.subA1}, null, null)`));
    expect(await service((tx) => tx.execute(sql`select * from app.email_tenant_state(${ids.subA1})`))).toEqual([{ tenant: null, resources: [] }]);

    // Monthly caps: the agency sets them (client plans access); the client account can't, nor can another agency.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.set_email_monthly_cap(${ids.subA1}, 5)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.set_email_monthly_cap(${ids.subA1}, 5)`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(emailSettings).set({ monthlyCap: 1_000_000 }).where(eq(emailSettings.subAccountId, ids.subA1))))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.set_email_monthly_cap(${ids.subA1}, 0)`)))).toBe("22023");
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.set_email_monthly_cap(${ids.subA1}, 500)`));
    expect((await as(ids.clientAdmin, (tx) => tx.select({ cap: emailSettings.monthlyCap }).from(emailSettings).where(eq(emailSettings.subAccountId, ids.subA1))))[0]?.cap).toBe(500);
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.set_email_monthly_cap(${ids.subA1}, null)`));
    // The sender reports the plan, this month's counts and the cap (server only).
    const [snd] = await service((tx) => tx.execute<{ plan: string; agency_month_sent: number; account_month_sent: number; monthly_cap: number | null }>(sql`select plan, agency_month_sent, account_month_sent, monthly_cap from app.email_sender(${ids.subA1}, 'x@example.com')`));
    expect(snd).toMatchObject({ plan: expect.any(String), monthly_cap: null });
    expect(snd!.agency_month_sent).toBeGreaterThanOrEqual(snd!.account_month_sent);
    // Per-agency email counts are for platform admins only.
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.platform_email_usage(current_date)`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.platform_email_usage(current_date)`)))).toBe("42501");
  });

  it("agency sending domains: the owner adds and picks them, the team sees them, client accounts only get the shared domain", async () => {
    const { agencySendingDomains, sendingDomains } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    // Client-account admins and other agencies can't add one; nobody adds one already verified or default.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(agencySendingDomains).values({ agencyId: ids.agencyA, domain: "mail.agency-a.example" })))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(agencySendingDomains).values({ agencyId: ids.agencyA, domain: "mail.agency-a.example" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(agencySendingDomains).values({ agencyId: ids.agencyA, domain: "x.agency-a.example", status: "verified" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(agencySendingDomains).values({ agencyId: ids.agencyA, domain: "x.agency-a.example", isDefault: true })))).toBe("42501");
    const [d] = await as(ids.ownerA, (tx) => tx.insert(agencySendingDomains).values({ agencyId: ids.agencyA, domain: "mail.agency-a.example" }).returning({ id: agencySendingDomains.id }));
    // The same domain can't also be a client account's (and the reverse).
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(sendingDomains).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, domain: "mail.agency-a.example" })))).toBe("23505");
    const [cd] = await as(ids.clientAdmin, (tx) => tx.insert(sendingDomains).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, domain: "client-owned.example" }).returning({ id: sendingDomains.id }));
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(agencySendingDomains).values({ agencyId: ids.agencyA, domain: "client-owned.example" })))).toBe("23505");
    await as(ids.clientAdmin, (tx) => tx.delete(sendingDomains).where(eq(sendingDomains.id, cd!.id)));
    // Status and the default change only through the functions.
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(agencySendingDomains).set({ status: "verified" }).where(eq(agencySendingDomains.id, d!.id))))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.set_agency_sending_domain_status(${d!.id}, 'verified', null, null)`)))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.set_agency_sending_domain_tokens(${d!.id}, '{a,b,c}', 'bounce.mail.agency-a.example')`));
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.set_agency_sending_domain_tokens(${d!.id}, '{x}', 'x')`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.set_agency_default_sending_domain(${ids.agencyA}, ${d!.id})`)))).toBe("22023"); // not verified yet
    await service((tx) => tx.execute(sql`select app.set_agency_sending_domain_status(${d!.id}, 'verified', 'SUCCESS', null)`));
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.set_agency_default_sending_domain(${ids.agencyA}, ${d!.id})`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.set_agency_default_sending_domain(${ids.agencyA}, ${d!.id})`)))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.set_agency_default_sending_domain(${ids.agencyA}, ${d!.id})`));
    // Agency B's owner can't point agency B at agency A's domain.
    expect(["22023", "42501"]).toContain(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.set_agency_default_sending_domain(${ids.agencyB}, ${d!.id})`))));
    // Who sees what: the agency team sees the rows; client accounts and other agencies don't.
    expect(await as(ids.ownerA, (tx) => tx.select({ isDefault: agencySendingDomains.isDefault, status: agencySendingDomains.status }).from(agencySendingDomains))).toEqual([{ isDefault: true, status: "verified" }]);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(agencySendingDomains))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(agencySendingDomains))).toEqual([]);
    // Client-account admins get only the shared domain name (with the Conversations module); the sender uses it.
    expect((await as(ids.clientAdmin, (tx) => tx.execute<{ d: string }>(sql`select app.email_shared_domain(${ids.subA1}) as d`)))[0]!.d).toBe("mail.agency-a.example");
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(sql`select app.email_shared_domain(${ids.subA1})`)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.email_shared_domain(${ids.subA1})`)))).toBe("42501");
    const [snd] = await service((tx) => tx.execute<{ shared_domain: string | null }>(sql`select * from app.email_sender(${ids.subA1}, 'x@example.com')`));
    expect(snd!.shared_domain).toBe("mail.agency-a.example");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.email_sender(${ids.subA1}, 'x@example.com')`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.agency_sending_domains_to_check(5)`)))).toBe("42501");
    // Clearing the default, then removing: other agencies can't delete it.
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.set_agency_default_sending_domain(${ids.agencyA}, null)`));
    expect((await as(ids.clientAdmin, (tx) => tx.execute<{ d: string | null }>(sql`select app.email_shared_domain(${ids.subA1}) as d`)))[0]!.d).toBeNull();
    expect(await as(ids.ownerB, (tx) => tx.delete(agencySendingDomains).where(eq(agencySendingDomains.id, d!.id)).returning({ id: agencySendingDomains.id }))).toEqual([]);
    await as(ids.ownerA, (tx) => tx.delete(agencySendingDomains).where(eq(agencySendingDomains.id, d!.id)));
    expect(await t.admin.select().from(agencySendingDomains)).toEqual([]);
  });

  it("email logos: the server reads a client account's logo and dark-mode logo; https only", async () => {
    const { taxProfiles } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const q = sql`select * from app.sub_account_email_logos(${ids.subA1}::uuid)`;
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(q)))).toBe("42501");
    // Only https links are stored.
    expect(await pgError(t.admin.insert(taxProfiles).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, invoicePrefix: "CT", logoUrlDark: "http://x.test/d.png" }))).toBe("23514");
    await t.admin
      .insert(taxProfiles)
      .values({ agencyId: ids.agencyA, subAccountId: ids.subA2, invoicePrefix: "CT", logoUrl: "https://cdn.test/a.png", logoUrlDark: "https://cdn.test/a-dark.png" })
      .onConflictDoUpdate({ target: taxProfiles.subAccountId, set: { logoUrl: "https://cdn.test/a.png", logoUrlDark: "https://cdn.test/a-dark.png" } });
    const [row] = await service((tx) => tx.execute<{ logo: string | null; logo_dark: string | null }>(sql`select * from app.sub_account_email_logos(${ids.subA2}::uuid)`));
    expect(row).toEqual({ logo: "https://cdn.test/a.png", logo_dark: "https://cdn.test/a-dark.png" });
    await t.admin.update(taxProfiles).set({ logoUrl: null, logoUrlDark: null }).where(eq(taxProfiles.subAccountId, ids.subA2));
  });

  it("branded sign-in emails: only a white-label agency (active app domain, not the platform's) with a verified default domain; the one a person works in or was invited by", async () => {
    const { agencySendingDomains, invitations, agencies } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    type Row = { agency_id: string; name: string; sending_domain: string | null; app_domain: string | null };
    const who = (userId: string | null, email: string, agencyId: string | null = null) =>
      service((tx) => tx.execute<Row>(sql`select * from app.auth_email_agency(${userId}::uuid, ${email}, ${agencyId}::uuid)`));
    const q = sql`select * from app.auth_email_agency(${ids.clientAdmin}::uuid, 'x@example.com', null)`;
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(q)))).toBe("42501");
    // Its own two agencies, each with a client account and a person in it (other tests move the shared ones around).
    const [x, y] = await t.admin.insert(agencies).values([{ name: "Auth X", slug: "auth-x" }, { name: "Auth Y", slug: "auth-y" }]).returning({ id: agencies.id });
    const [sx, sy] = await t.admin.insert(subAccounts).values([{ agencyId: x!.id, name: "X Client" }, { agencyId: y!.id, name: "Y Client" }]).returning({ id: subAccounts.id });
    const xPerson = await t.createUser("auth-email-x@example.com");
    const yPerson = await t.createUser("auth-email-y@example.com");
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: sx!.id, agencyId: x!.id, userId: xPerson, role: "user" },
      { subAccountId: sy!.id, agencyId: y!.id, userId: yPerson, role: "user" },
    ]);
    const brand = (id: string, b: Record<string, unknown>) => t.admin.update(agencies).set({ branding: b }).where(eq(agencies.id, id));
    // A logo alone doesn't brand: no app domain, no row (ASR Media Pro's email).
    await brand(x!.id, { logoUrl: "https://cdn.test/x.png", logoUrlDark: "https://cdn.test/x-dark.png" });
    const [dx] = await t.admin.insert(agencySendingDomains).values({ agencyId: x!.id, domain: "mail.auth-x.example", status: "verified", isDefault: true }).returning({ id: agencySendingDomains.id });
    expect(await who(xPerson, "auth-email-x@example.com")).toEqual([]);
    // A pending app domain doesn't count; an active one does (with the verified default domain).
    await brand(x!.id, { logoUrl: "https://cdn.test/x.png", logoUrlDark: "https://cdn.test/x-dark.png", appDomain: "App.Auth-X.example", appDomainStatus: "pending" });
    expect(await who(xPerson, "auth-email-x@example.com")).toEqual([]);
    await brand(x!.id, { logoUrl: "https://cdn.test/x.png", logoUrlDark: "https://cdn.test/x-dark.png", appDomain: "App.Auth-X.example", appDomainStatus: "active" });
    expect(await who(xPerson, "auth-email-x@example.com")).toMatchObject([
      { agency_id: x!.id, name: "Auth X", sending_domain: "mail.auth-x.example", app_domain: "app.auth-x.example", logo_url: "https://cdn.test/x.png", logo_url_dark: "https://cdn.test/x-dark.png" },
    ]);
    // White label without a verified default domain: no row (fully ASR's).
    await t.admin.update(agencySendingDomains).set({ status: "pending" }).where(eq(agencySendingDomains.id, dx!.id));
    expect(await who(xPerson, "auth-email-x@example.com")).toEqual([]);
    await t.admin.update(agencySendingDomains).set({ status: "verified" }).where(eq(agencySendingDomains.id, dx!.id));
    // Agency Y isn't white label: its person gets ASR's; nobody gets ASR's. The app domain's agency wins when given.
    expect(await who(yPerson, "auth-email-y@example.com")).toEqual([]);
    expect(await who(null, "stranger@example.com")).toEqual([]);
    expect(await who(yPerson, "auth-email-y@example.com", x!.id)).toMatchObject([{ agency_id: x!.id }]);
    expect(await who(xPerson, "auth-email-x@example.com", y!.id)).toEqual([]);
    // Someone invited by a white-label agency who hasn't signed up yet gets it.
    const invite = (agencyId: string, hash: string) => ({ agencyId, email: "Newbie@Example.com", agencyRole: "staff" as const, tokenHash: hash, expiresAt: new Date(Date.now() + 86_400_000) });
    await t.admin.insert(invitations).values(invite(x!.id, "auth-email-x"));
    expect(await who(null, "newbie@example.com")).toMatchObject([{ agency_id: x!.id }]);
    // Also invited by Y (not white label): X is still the only white-label one.
    await t.admin.insert(invitations).values(invite(y!.id, "auth-email-y"));
    expect(await who(null, "newbie@example.com")).toMatchObject([{ agency_id: x!.id }]);
    // Two white-label agencies: ambiguous, none (unless the app domain picks one).
    await brand(y!.id, { appDomain: "app.auth-y.example", appDomainStatus: "active" });
    const [dy] = await t.admin.insert(agencySendingDomains).values({ agencyId: y!.id, domain: "mail.auth-y.example", status: "verified", isDefault: true }).returning({ id: agencySendingDomains.id });
    expect(await who(null, "newbie@example.com")).toEqual([]);
    expect(await who(null, "newbie@example.com", y!.id)).toMatchObject([{ agency_id: y!.id, sending_domain: "mail.auth-y.example" }]);
    await t.admin.insert(invitations).values({ ...invite(y!.id, "auth-email-y2"), email: "auth-email-x@example.com" });
    expect(await who(xPerson, "auth-email-x@example.com")).toEqual([]);
    await t.admin.delete(invitations).where(sql`${invitations.tokenHash} like 'auth-email-%'`);
    await t.admin.delete(agencySendingDomains).where(eq(agencySendingDomains.id, dy!.id));
    // The platform's own agency never brands; only platform admins (not support staff) can mark it, and only one.
    await t.admin.update(agencies).set({ isPlatform: true }).where(eq(agencies.id, x!.id));
    expect(await who(xPerson, "auth-email-x@example.com")).toEqual([]);
    expect(await pgError(t.admin.update(agencies).set({ isPlatform: true }).where(eq(agencies.id, y!.id)))).toBe("23505");
    await t.admin.update(agencies).set({ isPlatform: false }).where(eq(agencies.id, x!.id));
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.set_platform_agency(${x!.id}::uuid, true)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(agencies).set({ isPlatform: true }).where(eq(agencies.id, ids.agencyA))))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.execute<{ id: string | null }>(sql`select app.platform_agency_id() as id`))).toEqual([{ id: null }]);
    const { platformAdmins } = await import("../src/schema");
    const pAdmin = await t.createUser("auth-email-padmin@example.com");
    const pSupport = await t.createUser("auth-email-psupport@example.com");
    await t.admin.insert(platformAdmins).values([{ userId: pAdmin, role: "admin" }, { userId: pSupport, role: "support" }]);
    expect(await pgError(as(pSupport, (tx) => tx.execute(sql`select app.set_platform_agency(${x!.id}::uuid, true)`)))).toBe("42501");
    await as(pAdmin, (tx) => tx.execute(sql`select app.set_platform_agency(${x!.id}::uuid, true)`));
    await as(pAdmin, (tx) => tx.execute(sql`select app.set_platform_agency(${y!.id}::uuid, true)`));
    expect((await t.admin.select({ id: agencies.id }).from(agencies).where(eq(agencies.isPlatform, true))).map((r) => r.id)).toEqual([y!.id]);
    expect(await as(pSupport, (tx) => tx.execute<{ id: string | null }>(sql`select app.platform_agency_id() as id`))).toEqual([{ id: y!.id }]);
    await as(pAdmin, (tx) => tx.execute(sql`select app.set_platform_agency(${y!.id}::uuid, false)`));
    expect(await as(pAdmin, (tx) => tx.execute<{ id: string | null }>(sql`select app.platform_agency_id() as id`))).toEqual([{ id: null }]);
    expect(await pgError(as(pAdmin, (tx) => tx.execute(sql`select app.set_platform_agency(gen_random_uuid(), true)`)))).toBe("P0002");
    await t.admin.delete(platformAdmins).where(sql`${platformAdmins.userId} in (${pAdmin}, ${pSupport})`);
    // An archived agency doesn't brand.
    await t.admin.update(agencies).set({ deletedAt: new Date() }).where(eq(agencies.id, x!.id));
    expect(await who(xPerson, "auth-email-x@example.com")).toEqual([]);
    await t.admin.delete(agencies).where(sql`${agencies.id} in (${x!.id}, ${y!.id})`);
  });

  it("agency email look: any agency's name, logos and colour for its invitations, people's sign-in emails and account notices, app domain or not", async () => {
    const { invitations, agencies } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    type Row = { agency_id: string; name: string; logo_url: string | null; primary_color: string | null; logo_url_dark: string | null };
    const tokenQ = sql`select * from app.invitation_email_brand('nope')`;
    const authQ = sql`select * from app.auth_email_brand(${ids.clientAdmin}::uuid, 'x@example.com', null)`;
    const subQ = sql`select * from app.sub_account_email_brands(array[${ids.subA1}]::uuid[])`;
    for (const q of [tokenQ, authQ, subQ]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(q)))).toBe("42501");
    }
    const [x, y] = await t.admin
      .insert(agencies)
      .values([
        { name: "Look X", slug: "look-x", branding: { logoUrl: "https://cdn.test/lx.png", logoUrlDark: "https://cdn.test/lx-dark.png", primaryColor: "#123456" } as Record<string, unknown> },
        { name: "Look Y", slug: "look-y" },
      ])
      .returning({ id: agencies.id });
    const [sx, sy] = await t.admin.insert(subAccounts).values([{ agencyId: x!.id, name: "LX Client" }, { agencyId: y!.id, name: "LY Client" }]).returning({ id: subAccounts.id });
    const xPerson = await t.createUser("look-x@example.com");
    await t.admin.insert(subAccountMembers).values({ subAccountId: sx!.id, agencyId: x!.id, userId: xPerson, role: "user" });
    const lookX = { agency_id: x!.id, name: "Look X", logo_url: "https://cdn.test/lx.png", logo_url_dark: "https://cdn.test/lx-dark.png", primary_color: "#123456" };
    // No app domain needed: the person's own agency.
    const who = (userId: string | null, email: string, agencyId: string | null = null) =>
      service((tx) => tx.execute<Row>(sql`select * from app.auth_email_brand(${userId}::uuid, ${email}, ${agencyId}::uuid)`));
    expect(await who(xPerson, "look-x@example.com")).toEqual([lookX]);
    expect(await who(null, "stranger@example.com")).toEqual([]);
    expect(await who(xPerson, "look-x@example.com", y!.id)).toMatchObject([{ agency_id: y!.id, logo_url: null }]);
    // Invited (not signed up yet): the inviting agency; invited by two: none (ASR Media Pro's look).
    const raw = "look-token-x";
    const hash = createHash("sha256").update(raw).digest("hex");
    const invite = (agencyId: string, tokenHash: string) => ({ agencyId, email: "Look.New@Example.com", agencyRole: "staff" as const, tokenHash, expiresAt: new Date(Date.now() + 86_400_000) });
    await t.admin.insert(invitations).values(invite(x!.id, hash));
    expect(await who(null, "look.new@example.com")).toEqual([lookX]);
    expect(await service((tx) => tx.execute<Row>(sql`select * from app.invitation_email_brand(${raw})`))).toEqual([lookX]);
    expect(await service((tx) => tx.execute<Row>(sql`select * from app.invitation_email_brand('look-token-wrong')`))).toEqual([]);
    await t.admin.insert(invitations).values(invite(y!.id, "look-hash-y"));
    expect(await who(null, "look.new@example.com")).toEqual([]);
    // Each client account's agency.
    const subs = await service((tx) => tx.execute<Row & { sub_account_id: string }>(sql`select * from app.sub_account_email_brands(array[${sx!.id}, ${sy!.id}]::uuid[])`));
    expect(subs.find((r) => r.sub_account_id === sx!.id)).toMatchObject({ name: "Look X", logo_url: "https://cdn.test/lx.png", primary_color: "#123456" });
    expect(subs.find((r) => r.sub_account_id === sy!.id)).toMatchObject({ name: "Look Y", logo_url: null });
    // An archived agency gives no look.
    await t.admin.update(agencies).set({ deletedAt: new Date() }).where(eq(agencies.id, x!.id));
    expect(await who(xPerson, "look-x@example.com")).toEqual([]);
    expect(await service((tx) => tx.execute<Row>(sql`select * from app.invitation_email_brand(${raw})`))).toEqual([]);
    expect(await service((tx) => tx.execute(sql`select * from app.sub_account_email_brands(array[${sx!.id}]::uuid[])`))).toEqual([]);
    await t.admin.delete(invitations).where(sql`${invitations.agencyId} in (${x!.id}, ${y!.id})`);
    await t.admin.delete(agencies).where(sql`${agencies.id} in (${x!.id}, ${y!.id})`);
  });

  it("app domains: the sign-in page and email hook only see active ones of live agencies", async () => {
    const { agencies } = await import("../src/schema");
    const [a] = await t.admin.insert(agencies).values({ name: "Dom Co", slug: "dom-co", branding: { appDomain: "app.dom-co.example", appDomainStatus: "pending" } as { appDomain: string } }).returning({ id: agencies.id });
    const look = () => withAnon(t.admin, (tx) => tx.execute<{ agency_id: string }>(sql`select * from app.resolve_app_domain('APP.dom-co.example')`));
    expect(await look()).toEqual([]);
    await t.admin.update(agencies).set({ branding: { appDomain: "app.dom-co.example", appDomainStatus: "active" } as { appDomain: string } }).where(eq(agencies.id, a!.id));
    expect(await look()).toMatchObject([{ agency_id: a!.id }]);
    await t.admin.update(agencies).set({ deletedAt: new Date() }).where(eq(agencies.id, a!.id));
    expect(await look()).toEqual([]);
    await t.admin.delete(agencies).where(eq(agencies.id, a!.id));
  });
});

describe("funnels", () => {
  it("admins manage funnels and steps; users without the module see none; other agencies see nothing; page values only for published pages", async () => {
    const { funnels, funnelSteps, pages, customValues } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [f] = await as(ids.clientAdmin, (tx) => tx.insert(funnels).values({ ...base, name: "March class", type: "free_webinar", settings: { eventStart: "2030-03-14T13:30:00Z" } }).returning());
    const [p] = await as(ids.clientAdmin, (tx) =>
      tx.insert(pages).values({ ...base, title: "Reg", slug: "march-class", content: { sections: [] }, publishedContent: { sections: [{ type: "text", body: "{{custom_values.group_link}} {{funnel.event_start}}" }] } }).returning(),
    );
    await as(ids.clientAdmin, (tx) => tx.insert(funnelSteps).values({ ...base, funnelId: f!.id, position: 0, key: "registration", name: "Registration", kind: "page", pageId: p!.id }));
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(funnelSteps))).toHaveLength(1);
    // A user without the Pages module sees no funnels; another agency sees nothing and can't write.
    expect(await as(ids.clientUser, (tx) => tx.select().from(funnels))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(funnels))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(funnelSteps))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(funnels).values({ ...base, name: "Sneaky", type: "free_webinar" })))).toBe("42501");
    // Steps must belong to a funnel of the same client account.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(funnelSteps).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, funnelId: f!.id, position: 0, key: "x", name: "X", kind: "link" })))).toBe("23503");
    // …and a step's page must be one of that account's own pages (even for someone who manages both accounts).
    const [f2] = await as(ids.ownerA, (tx) => tx.insert(funnels).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, name: "Other account", type: "free_webinar" }).returning());
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(funnelSteps).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, funnelId: f2!.id, position: 0, key: "registration", name: "R", kind: "page", pageId: p!.id })))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.delete(funnels).where(eq(funnels.id, f2!.id)));
    // Funnel names are unique per client account; types are checked.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(funnels).values({ ...base, name: "March class", type: "free_webinar" })))).toBe("23505");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(funnels).values({ ...base, name: "Odd", type: "mlm" })))).toBe("23514");
    // Visitors get only the custom values the published page mentions, plus its funnel's settings.
    await as(ids.clientAdmin, (tx) => tx.insert(customValues).values([{ ...base, key: "group_link", name: "Group link", value: "https://chat.whatsapp.com/x" }, { ...base, key: "secret_note", name: "Secret", value: "hidden" }]));
    const values = async (id: string) => (await withAnon(t.admin, (tx) => tx.execute<{ v: Record<string, unknown> | null }>(sql`select app.published_page_values(${id}::uuid) as v`)))[0]!.v;
    expect(await values(p!.id)).toMatchObject({ custom_values: { group_link: "https://chat.whatsapp.com/x" }, funnel: { name: "March class", type: "free_webinar" } });
    expect(JSON.stringify(await values(p!.id))).not.toContain("hidden");
    await t.admin.update(pages).set({ publishedContent: null }).where(eq(pages.id, p!.id));
    expect(await values(p!.id)).toBeNull();
    // The automation helpers are for the server only.
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.workflow_funnel(gen_random_uuid())`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.workflow_register_webinar(gen_random_uuid(), gen_random_uuid(), now())`)))).toBe("42501");
  });
});

describe("onboarding tables (hierarchy phase 4)", () => {
  it("snapshots, onboardings and upgrade requests are read-only and stay inside their agency", async () => {
    const { snapshots, clientOnboardings, upgradeRequests } = await import("../src/schema");
    const [snap] = await t.admin.insert(snapshots).values({ agencyId: ids.agencyA, name: "Starter", contents: {} }).returning();
    await t.admin.insert(clientOnboardings).values({ agencyId: ids.agencyA, source: "manual", sourceRef: "x", status: "created", subAccountId: ids.subA1 });
    await t.admin.insert(upgradeRequests).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, featureKey: "meta_ads", requestedBy: ids.clientAdmin });
    for (const table of [snapshots, clientOnboardings, upgradeRequests]) {
      expect(await as(ids.ownerA, (tx) => tx.select().from(table))).toHaveLength(1);
      expect(await as(ids.ownerB, (tx) => tx.select().from(table))).toEqual([]);
      expect(await withAnon(t.admin, (tx) => tx.select().from(table))).toEqual([]);
    }
    // Client members see only the upgrade requests they made, never the agency's snapshots or onboardings.
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(upgradeRequests))).toHaveLength(1);
    expect(await as(ids.clientUser, (tx) => tx.select().from(upgradeRequests))).toEqual([]);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(snapshots))).toEqual([]);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(clientOnboardings))).toEqual([]);
    // Writes only through the checked functions.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(snapshots).values({ agencyId: ids.agencyA, name: "Direct", contents: {} })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(clientOnboardings).set({ status: "failed" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(upgradeRequests).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, featureKey: "contacts" })))).toBe("42501");
    // agency_id and sub_account_id can't disagree.
    expect(await pgError(t.admin.insert(upgradeRequests).values({ agencyId: ids.agencyB, subAccountId: ids.subA1, featureKey: "meta_ads" }))).toBe("23503");
    // The trusted onboarding helpers aren't callable by people or visitors.
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.onboarding_issue_invite(gen_random_uuid(), 'x')`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.apply_snapshot_internal(${snap!.id}::uuid, ${ids.subA2}::uuid, null)`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.onboard_client(${ids.agencyA}::uuid, 'X Co', null, 'client', null, null, null, null, null)`)))).toBe("42501");
  });
});

describe("support grants and log-in-as sessions (hierarchy phase 5)", () => {
  it("are read-only, stay inside their agency, and the trusted helpers check the session", async () => {
    const { supportGrants, impersonationSessions, platformAdmins } = await import("../src/schema");
    const staffUser = await t.createUser("platform-staff@example.com");
    await t.admin.insert(platformAdmins).values({ userId: staffUser, role: "support" });
    await t.admin.insert(supportGrants).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, platformUserId: staffUser, expiresAt: new Date(Date.now() + 3_600_000) });
    const [s] = await t.admin.insert(impersonationSessions).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, impersonatorUserId: ids.ownerA, targetUserId: ids.clientUser, expiresAt: new Date(Date.now() + 3_600_000) }).returning();
    // The agency and the grantee see the grant; another agency and visitors don't.
    expect(await as(ids.ownerA, (tx) => tx.select().from(supportGrants))).toHaveLength(1);
    expect(await as(staffUser, (tx) => tx.select().from(supportGrants))).toHaveLength(1);
    expect(await as(ids.ownerB, (tx) => tx.select().from(supportGrants))).toEqual([]);
    expect(await withAnon(t.admin, (tx) => tx.select().from(supportGrants))).toEqual([]);
    // The grantee reads only the granted client account.
    const seen = await as(staffUser, (tx) => tx.select().from(contacts));
    expect(seen.map((c) => c.firstName)).toContain("Asha");
    expect(new Set(seen.map((c) => c.subAccountId))).toEqual(new Set([ids.subA1]));
    // Sessions: the impersonator and the agency's managers; not the person viewed, not another agency.
    expect(await as(ids.ownerA, (tx) => tx.select().from(impersonationSessions))).toHaveLength(1);
    expect(await as(ids.clientUser, (tx) => tx.select().from(impersonationSessions))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(impersonationSessions))).toEqual([]);
    // No direct writes; agency_id and sub_account_id can't disagree.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(supportGrants).values({ agencyId: ids.agencyA, platformUserId: staffUser, expiresAt: new Date(Date.now() + 1e6) })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(impersonationSessions).set({ endedAt: new Date() })))).toBe("42501");
    expect(await pgError(t.admin.insert(supportGrants).values({ agencyId: ids.agencyB, subAccountId: ids.subA1, platformUserId: staffUser, expiresAt: new Date(Date.now() + 1e6) }))).toBe("23503");
    // Viewing as someone needs the live session: right session works, a forged one is refused.
    expect(await as(ids.clientUser, (tx) => tx.execute(sql`select 1`))).toBeTruthy();
    expect(await pgError(withUser(t.admin, { sub: ids.clientUser, imp: "00000000-0000-4000-8000-000000000000" }, (tx) => tx.execute(sql`select 1`)))).toBe("42501");
    expect(await withUser(t.admin, { sub: ids.clientUser, imp: s!.id }, (tx) => tx.execute(sql`select 1`))).toBeTruthy();
    expect(await pgError(withUser(t.admin, { sub: ids.clientAdmin, imp: s!.id }, (tx) => tx.execute(sql`select 1`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.start_impersonation(${ids.subA1}::uuid, ${ids.clientUser}::uuid, null)`)))).toBe("42501");
  });
});

describe("Project Studio tables (hierarchy phase 6)", () => {
  it("need the Project Studio module, stay inside their client account, and change only through the functions", async () => {
    const { studioItems, reviewRequests, reviewLinks, reviewComments } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [item] = await as(ids.clientAdmin, (tx) => tx.insert(studioItems).values({ ...base, title: "Copy", content: { blocks: [{ type: "text", text: "Hello" }] } }).returning());
    const review = (await as(ids.clientAdmin, (tx) => tx.execute<{ id: string }>(sql`select app.send_for_review(${item!.id}::uuid, null) as id`)))[0]!.id;
    const token = (await as(ids.clientAdmin, (tx) => tx.execute<{ t: string }>(sql`select app.create_review_link(${review}::uuid, null, 14) as t`)))[0]!.t;
    await as(ids.clientAdmin, (tx) => tx.execute(sql`select app.review_comment(${review}::uuid, 'Looks good', null)`));
    for (const table of [studioItems, reviewRequests, reviewLinks, reviewComments]) {
      expect((await as(ids.clientAdmin, (tx) => tx.select().from(table))).length).toBeGreaterThan(0);
      expect(await as(ids.ownerB, (tx) => tx.select().from(table))).toEqual([]);
      expect(await withAnon(t.admin, (tx) => tx.select().from(table))).toEqual([]);
    }
    // A user without the module sees nothing.
    expect(await as(ids.clientUser, (tx) => tx.select().from(studioItems))).toEqual([]);
    // No direct writes to reviews, links or comments; agency_id and sub_account_id can't disagree.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(reviewRequests).set({ status: "approved" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(reviewComments).values({ ...base, reviewRequestId: review, body: "x" })))).toBe("42501");
    expect(await pgError(t.admin.insert(studioItems).values({ agencyId: ids.agencyB, subAccountId: ids.subA1, title: "x" }))).toBe("23503");
    // Visitors reach a review only through its token.
    const opened = (await withAnon(t.admin, (tx) => tx.execute<{ r: { title: string } }>(sql`select app.review_guest_open(${token}, null) as r`)))[0]!.r;
    expect(opened.title).toBe("Copy");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.review_comment(${review}::uuid, 'hi', null)`)))).toBe("42501");
  });
});

describe("AI generator tables (PR A)", () => {
  it("keys stay secret, usage and budgets stay inside their agency, and nothing is written directly", async () => {
    const { agencyAiKeys, aiUsageEvents, aiBudgets, aiPriceBook, agencyAiRouting } = await import("../src/schema");
    await t.admin.insert(agencyAiKeys).values({ agencyId: ids.agencyA, provider: "anthropic", encryptedKey: "v1.sealed", keyHint: "abcd" });
    await t.admin.insert(aiUsageEvents).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, jobType: "copy", provider: "anthropic", model: "claude-sonnet-5-5", costUsd: "0.5" });
    await t.admin.insert(aiBudgets).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, monthlyCapUsd: "10" });
    // The encrypted key column is never readable; the hint is, for the agency only.
    expect(await pgError(as(ids.ownerA, (tx) => tx.select().from(agencyAiKeys)))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.select({ hint: agencyAiKeys.keyHint }).from(agencyAiKeys))).toEqual([{ hint: "abcd" }]);
    expect(await as(ids.ownerB, (tx) => tx.select({ hint: agencyAiKeys.keyHint }).from(agencyAiKeys))).toEqual([]);
    for (const table of [aiUsageEvents, aiBudgets]) {
      expect(await as(ids.ownerA, (tx) => tx.select().from(table))).toHaveLength(1);
      expect(await as(ids.ownerB, (tx) => tx.select().from(table))).toEqual([]);
      expect(await withAnon(t.admin, (tx) => tx.select().from(table))).toEqual([]);
    }
    // The platform price book is readable by signed-in people; nobody writes it directly.
    expect((await as(ids.ownerB, (tx) => tx.select().from(aiPriceBook))).length).toBeGreaterThan(0);
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(aiPriceBook).values({ provider: "openai", model: "x" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(aiUsageEvents).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, jobType: "copy", provider: "anthropic", model: "m", costUsd: "0" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(agencyAiRouting).values({ agencyId: ids.agencyA, jobType: "copy", provider: "openai", model: "gpt-5" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(aiBudgets).set({ monthlyCapUsd: "999" })))).toBe("42501");
    // agency_id and sub_account_id can't disagree.
    expect(await pgError(t.admin.insert(aiUsageEvents).values({ agencyId: ids.agencyB, subAccountId: ids.subA1, jobType: "copy", provider: "a", model: "m", costUsd: "0" }))).toBe("23503");
  });
});

describe("AI generator tables (PR B)", () => {
  it("skills are readable by the agency, jobs and versions need Project Studio, and nothing is written directly", async () => {
    const { aiSkills, aiJobs, studioItemVersions, studioItems } = await import("../src/schema");
    await t.admin.insert(aiSkills).values({ slug: "cam-sales-page-copywriting", title: "Sales", kind: "copy", jobType: "copy", systemPrompt: "Platform default sales copy skill." });
    const [other] = await t.admin.insert(agencies).values({ name: "Other agency", slug: "other-agency-ai" }).returning();
    await t.admin.insert(aiSkills).values({ agencyId: other!.id, slug: "ghl-sales-page", title: "Theirs", kind: "page_build", jobType: "page_build", systemPrompt: "Another agency's private page build skill." });
    await t.admin.insert(aiJobs).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, kind: "sales_copy" });
    const [item] = await t.admin.insert(studioItems).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, title: "Doc" }).returning();
    await t.admin.update(studioItems).set({ title: "Doc v2" }).where(eq(studioItems.id, item!.id)); // the trigger keeps v1
    // Agency A sees the platform default, not another agency's own skill.
    expect((await as(ids.ownerA, (tx) => tx.select().from(aiSkills))).map((s) => s.slug)).toEqual(["cam-sales-page-copywriting"]);
    for (const table of [aiJobs, studioItemVersions]) {
      expect(await as(ids.ownerA, (tx) => tx.select().from(table))).toHaveLength(1);
      expect(await as(ids.ownerB, (tx) => tx.select().from(table))).toEqual([]);
      expect(await as(ids.clientUser, (tx) => tx.select().from(table))).toEqual([]); // no Project Studio module
      expect(await withAnon(t.admin, (tx) => tx.select().from(table))).toEqual([]);
    }
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(aiSkills).values({ slug: "x-skill", title: "x", kind: "copy", jobType: "copy", systemPrompt: "x".repeat(40) })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(aiJobs).set({ status: "completed" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(studioItemVersions).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, itemId: item!.id, version: 9, title: "x", content: { blocks: [] } })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.ai_jobs_claim(1)`)))).toBe("42501");
    expect(await pgError(t.admin.insert(aiJobs).values({ agencyId: ids.agencyB, subAccountId: ids.subA1, kind: "ad_copy" }))).toBe("23503");
  });
});

describe("media library (AI generators PR C)", () => {
  it("is per client account, open to Project Studio or Pages, uploads only (generated rows come from the runner), archived not deleted", async () => {
    const { mediaAssets } = await import("../src/schema");
    const path = (sub: string, f: string) => `${sub}/brand/${f}.png`;
    const upload = (userId: string, sub: string, agency: string, f: string, extra: Record<string, unknown> = {}) =>
      as(userId, (tx) => tx.insert(mediaAssets).values({ agencyId: agency, subAccountId: sub, folder: "brand", name: f, path: path(sub, f), mime: "image/png", sizeBytes: 10, createdBy: userId, ...extra }).returning({ id: mediaAssets.id }));
    const [mine] = await upload(ids.ownerA, ids.subA1, ids.agencyA, "logo");
    expect(await as(ids.ownerA, (tx) => tx.select().from(mediaAssets))).toHaveLength(1);
    expect(await as(ids.ownerB, (tx) => tx.select().from(mediaAssets))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(mediaAssets))).toEqual([]); // contacts only
    expect(await withAnon(t.admin, (tx) => tx.select().from(mediaAssets))).toEqual([]);
    // Not into another agency's account, not as someone else, not flagged as generated, not outside the account's folder.
    expect(await pgError(upload(ids.ownerB, ids.subA1, ids.agencyA, "x"))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(mediaAssets).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "x", path: path(ids.subA1, "y"), mime: "image/png", createdBy: ids.ownerB })))).toBe("42501");
    expect(await pgError(upload(ids.ownerA, ids.subA1, ids.agencyA, "gen", { generated: true }))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(mediaAssets).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "x", path: path(ids.subA2, "z"), mime: "image/png", createdBy: ids.ownerA })))).toBe("23514");
    expect(await pgError(upload(ids.ownerA, ids.subA1, ids.agencyA, "svg", { mime: "image/svg+xml" }))).toBe("23514");
    // Organise and archive; no deleting, no rewriting what a file is.
    await as(ids.ownerA, (tx) => tx.update(mediaAssets).set({ name: "Logo", folder: "other", tags: ["logo"], deletedAt: new Date() }).where(eq(mediaAssets.id, mine!.id)));
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(mediaAssets).set({ path: path(ids.subA1, "swap") }).where(eq(mediaAssets.id, mine!.id))))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(mediaAssets).where(eq(mediaAssets.id, mine!.id))))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.update(mediaAssets).set({ name: "hijack" }).where(eq(mediaAssets.id, mine!.id)).returning())).toEqual([]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.ai_job_save_asset(gen_random_uuid(), 'x', 'other', 'x', 'x', 'image/png', 1, 1, 1, 'medium', false)`)))).toBe("42501");
  });

  it("people who send email (Conversations or Automations) use the library too: the Emails folder, files in the bucket", async () => {
    const { mediaAssets, subAccountMembers: sam } = await import("../src/schema");
    const row = (f: string) => ({ agencyId: ids.agencyA, subAccountId: ids.subA1, folder: "emails", name: f, path: `${ids.subA1}/emails/${f}.png`, mime: "image/png", sizeBytes: 10, createdBy: ids.clientUser });
    const canFile = (name: string) => as(ids.clientUser, (tx) => tx.execute<{ ok: boolean }>(sql`select app.media_can(app.media_path_sub(${name})) as ok`)).then((r) => r[0]!.ok);
    // Contacts only: no library, no files.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(mediaAssets).values(row("no"))))).toBe("42501");
    expect(await canFile(`${ids.subA1}/emails/a.png`)).toBe(false);
    for (const modules of [["contacts", "conversations"], ["contacts", "automations"]]) {
      await t.admin.update(sam).set({ modules }).where(eq(sam.userId, ids.clientUser));
      const name = `banner-${modules[1]}`;
      await as(ids.clientUser, (tx) => tx.insert(mediaAssets).values(row(name)));
      expect((await as(ids.clientUser, (tx) => tx.select({ name: mediaAssets.name }).from(mediaAssets).where(eq(mediaAssets.name, name))))).toEqual([{ name }]);
      expect(await canFile(`${ids.subA1}/emails/a.png`)).toBe(true);
      expect(await canFile(`${ids.subA2}/emails/a.png`)).toBe(false); // not another account's folder
    }
    await t.admin.update(sam).set({ modules: ["contacts"] }).where(eq(sam.userId, ids.clientUser));
    expect(await as(ids.clientUser, (tx) => tx.select().from(mediaAssets))).toEqual([]);
    // The folder list is fixed.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(mediaAssets).values({ ...row("odd"), folder: "random", createdBy: ids.ownerA })))).toBe("23514");
  });

  it("short links: made by people who see the file, for a live file in its own account; read signed out only through app.library_short_link", async () => {
    const { mediaAssets, mediaShortLinks } = await import("../src/schema");
    const [doc] = await t.admin.insert(mediaAssets).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Price list", bucket: "library", path: `${ids.subA1}/docs/prices.pdf`, mime: "application/pdf", sizeBytes: 10 }).returning({ id: mediaAssets.id });
    const [old] = await t.admin.insert(mediaAssets).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Old", bucket: "library", path: `${ids.subA1}/docs/old.pdf`, mime: "application/pdf", sizeBytes: 10, deletedAt: new Date() }).returning({ id: mediaAssets.id });
    const link = (userId: string, code: string, extra: Record<string, unknown> = {}) =>
      as(userId, (tx) => tx.insert(mediaShortLinks).values({ code, mediaAssetId: doc!.id, agencyId: ids.agencyA, subAccountId: ids.subA1, createdBy: userId, ...extra }).returning({ code: mediaShortLinks.code }));
    // Not by another agency, someone with Contacts only, in another person's name, for an archived file or into another account.
    expect(await pgError(link(ids.ownerB, "bbbbbbbb"))).toBe("42501");
    expect(await pgError(link(ids.clientUser, "cccccccc"))).toBe("42501");
    expect(await pgError(link(ids.ownerA, "dddddddd", { createdBy: ids.ownerB }))).toBe("42501");
    expect(await pgError(link(ids.ownerA, "eeeeeeee", { mediaAssetId: old!.id }))).toBe("42501");
    expect(await pgError(link(ids.ownerA, "ffffffff", { subAccountId: ids.subA2 }))).toBe("42501");
    expect(await pgError(link(ids.ownerA, "Bad-Code"))).toBe("23514");
    expect(await link(ids.ownerA, "a2345678")).toEqual([{ code: "a2345678" }]);
    expect(await pgError(link(ids.ownerA, "a2345679"))).toBe("23505"); // one per file
    expect(await as(ids.ownerA, (tx) => tx.select({ code: mediaShortLinks.code }).from(mediaShortLinks))).toEqual([{ code: "a2345678" }]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(mediaShortLinks))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(mediaShortLinks))).toEqual([]);
    // Nobody changes or removes a code; it goes with the file.
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(mediaShortLinks).set({ code: "z2345678" }).where(eq(mediaShortLinks.code, "a2345678"))))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(mediaShortLinks).where(eq(mediaShortLinks.code, "a2345678"))))).toBe("42501");
    // Signed out: never the table, only the live file through the function.
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(mediaShortLinks)))).toBe("42501");
    const open = (code: string) => withAnon(t.admin, (tx) => tx.execute<{ path: string }>(sql`select path from app.library_short_link(${code})`)).then((r) => r.map((x) => x.path));
    expect(await open("a2345678")).toEqual([`${ids.subA1}/docs/prices.pdf`]);
    expect(await open("A2345678")).toEqual([]);
    await t.admin.update(mediaAssets).set({ deletedAt: new Date() }).where(eq(mediaAssets.id, doc!.id));
    expect(await open("a2345678")).toEqual([]);
    await t.admin.update(mediaAssets).set({ deletedAt: null }).where(eq(mediaAssets.id, doc!.id));
    await t.admin.execute(sql`update public.agencies set deleted_at = now() where id = ${ids.agencyA}`);
    expect(await open("a2345678")).toEqual([]);
    await t.admin.execute(sql`update public.agencies set deleted_at = null where id = ${ids.agencyA}`);
    expect(await open("a2345678")).toEqual([`${ids.subA1}/docs/prices.pdf`]);
  });

  it("public links: turned on and off by people who may add files; signed out only while on; a new version keeps the link", async () => {
    const { mediaAssets, mediaShortLinks } = await import("../src/schema");
    const add = async (name: string, extra: Record<string, unknown> = {}) =>
      (await t.admin.insert(mediaAssets).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name, bucket: "library", path: `${ids.subA1}/docs/${name}`, mime: "application/pdf", sizeBytes: 10, ...extra }).returning({ id: mediaAssets.id }))[0]!.id;
    const id = await add("offer.pdf");
    const [made] = await as(ids.ownerA, (tx) => tx.insert(mediaShortLinks).values({ mediaAssetId: id, agencyId: ids.agencyA, subAccountId: ids.subA1, createdBy: ids.ownerA }).returning());
    expect(made).toMatchObject({ code: null, enabled: true });
    const token = made!.token;
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    const open = (key: string) => withAnon(t.admin, (tx) => tx.execute<{ path: string; size_bytes: string }>(sql`select * from app.library_public_file(${key})`)).then((r) => r.map((x) => x.path));
    expect(await open(token)).toEqual([`${ids.subA1}/docs/offer.pdf`]);
    for (const bad of [token.toUpperCase(), token.slice(1), "", id, "%"]) expect(await open(bad)).toEqual([]);

    const turn = (userId: string, on: boolean) => as(userId, (tx) => tx.update(mediaShortLinks).set({ enabled: on }).where(eq(mediaShortLinks.mediaAssetId, id)).returning({ on: mediaShortLinks.enabled }));
    // Another agency's owner, and someone with Contacts only, change nothing.
    expect(await turn(ids.ownerB, false)).toEqual([]);
    expect(await turn(ids.clientUser, false)).toEqual([]);
    expect(await open(token)).toHaveLength(1);
    expect(await turn(ids.ownerA, false)).toEqual([{ on: false }]);
    expect(await open(token)).toEqual([]);
    expect(await turn(ids.ownerA, true)).toEqual([{ on: true }]);
    expect(await open(token)).toHaveLength(1);
    // The token can't be chosen again, and the link can't be pointed at another file.
    const other = await add("other.pdf");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(mediaShortLinks).set({ token: "0".repeat(32) }).where(eq(mediaShortLinks.mediaAssetId, id))))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(mediaShortLinks).set({ mediaAssetId: other }).where(eq(mediaShortLinks.mediaAssetId, id))))).toBe("42501");

    // A new version: the same link, the older contents under Archived.
    const newer = await add("offer-v2.pdf", { sizeBytes: 20 });
    const replace = (userId: string, a: string, b: string) => as(userId, (tx) => tx.execute(sql`select app.library_replace_file(${a}::uuid, ${b}::uuid)`));
    expect(await pgError(replace(ids.ownerB, id, newer))).toBe("42501");
    expect(await pgError(replace(ids.clientUser, id, newer))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.library_replace_file(${id}::uuid, ${newer}::uuid)`)))).toBe("42501");
    expect(await pgError(replace(ids.ownerA, id, id))).toBe("22023");
    const image = await add("pic.png", { bucket: "media", mime: "image/png" });
    expect(await pgError(replace(ids.ownerA, id, image))).toBe("22023");
    const elsewhere = await add("elsewhere.pdf", { subAccountId: ids.subA2, path: `${ids.subA2}/docs/elsewhere.pdf` });
    expect(await pgError(replace(ids.ownerA, id, elsewhere))).toBe("42501");
    await replace(ids.ownerA, id, newer);
    expect(await open(token)).toEqual([`${ids.subA1}/docs/offer-v2.pdf`]);
    const rows = await t.admin.select({ id: mediaAssets.id, name: mediaAssets.name, path: mediaAssets.path, size: mediaAssets.sizeBytes, gone: mediaAssets.deletedAt }).from(mediaAssets).where(inArray(mediaAssets.id, [id, newer]));
    expect(rows.find((r) => r.id === id)).toMatchObject({ name: "offer.pdf", size: 20, gone: null });
    expect(rows.find((r) => r.id === newer)).toMatchObject({ name: "offer.pdf", path: `${ids.subA1}/docs/offer.pdf`, size: 10, gone: expect.any(Date) });
    expect(await pgError(replace(ids.ownerA, id, newer))).toBe("22023"); // archived now
  });
});

describe("lead validation", () => {
  it("an agency's mailbox checker: team managers save it through the function, nobody reads the key, only the server fetches it", async () => {
    // Direct writes are closed; the function checks team.manage.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(agencyMailboxCheckers).values({ agencyId: ids.agencyA, provider: "zerobounce", encryptedKey: "v1.x", keyHint: "x" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.save_mailbox_checker(${ids.agencyA}, 'zerobounce', 'v1.sealed', 'abcd', true)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.save_mailbox_checker(${ids.agencyA}, 'zerobounce', 'v1.sealed', 'abcd', true)`)))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.save_mailbox_checker(${ids.agencyA}, 'zerobounce', 'v1.sealed', 'abcd', true)`));
    expect(await pgError(as(ids.ownerA, (tx) => tx.select().from(agencyMailboxCheckers)))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.select({ hint: agencyMailboxCheckers.keyHint, on: agencyMailboxCheckers.enabled }).from(agencyMailboxCheckers))).toEqual([{ hint: "abcd", on: true }]);
    expect(await as(ids.ownerB, (tx) => tx.select({ hint: agencyMailboxCheckers.keyHint }).from(agencyMailboxCheckers))).toEqual([]);
    expect(await as(ids.clientAdmin, (tx) => tx.select({ hint: agencyMailboxCheckers.keyHint }).from(agencyMailboxCheckers))).toEqual([]);
    expect(await as(ids.ownerA, (tx) => tx.update(agencyMailboxCheckers).set({ enabled: false }).returning({ id: agencyMailboxCheckers.id })).catch(() => "denied")).toBe("denied");

    const [form] = await as(ids.ownerA, (tx) => tx.insert(forms).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Lead check" }).returning());
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.save_lead_check_accounts(${ids.agencyA}, 'all', null, null)`));
    const viaService = await withService(t.admin, (tx) => tx.execute<{ provider: string; encrypted_key: string }>(sql`select * from app.form_mailbox_checker(${form!.id})`));
    expect(viaService).toEqual([{ provider: "zerobounce", encrypted_key: "v1.sealed" }]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.form_mailbox_checker(${form!.id})`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.form_mailbox_checker(${form!.id})`)))).toBe("42501");
    // Switched off: the server gets nothing.
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.save_mailbox_checker(${ids.agencyA}, 'zerobounce', null, null, false)`));
    expect(await withService(t.admin, (tx) => tx.execute(sql`select * from app.form_mailbox_checker(${form!.id})`))).toEqual([]);
  });

  it("AI answer check: the agency's switch is the super admin's, the subaccounts' the team manager's, and examples stay in their account", async () => {
    const [form] = await as(ids.ownerA, (tx) => tx.insert(forms).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "AI" }).returning());
    const setAgency = (on: boolean) => (tx: Parameters<Parameters<typeof withAnon>[1]>[0]) => tx.execute(sql`select app.set_agency_ai_lead_check(${ids.agencyA}, ${on})`);
    const save = (agency: string, scope: string | null, changes: unknown[]) => (tx: Parameters<Parameters<typeof withAnon>[1]>[0]) =>
      tx.execute(sql`select app.save_ai_lead_check_accounts(${agency}, ${scope}, ${JSON.stringify(changes)}::jsonb)`);
    for (const who of [ids.ownerA, ids.clientAdmin]) expect(await pgError(as(who, setAgency(true)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, setAgency(true)))).toBe("42501");
    const staff = await t.createUser("ai-check-admin@example.com");
    await t.admin.insert(platformAdmins).values({ userId: staff, role: "support" });
    expect(await pgError(as(staff, setAgency(true)))).toBe("42501");
    await t.admin.update(platformAdmins).set({ role: "admin" }).where(eq(platformAdmins.userId, staff));
    expect(await pgError(as(ids.ownerA, save(ids.agencyA, "all", [])))).toBe("22023");
    await as(staff, setAgency(true));
    await t.admin.delete(platformAdmins).where(eq(platformAdmins.userId, staff));

    const state = async (who: string, sub: string) => (await as(who, (tx) => tx.execute(sql`select state from app.form_ai_status(${sub})`)))[0]?.state;
    expect(await state(ids.ownerA, ids.subA1)).toBe("account_off");
    const on = [{ id: ids.subA1, ai: true }];
    for (const who of [ids.clientAdmin, ids.clientUser, ids.ownerB]) expect(await pgError(as(who, save(ids.agencyA, null, on)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, save(ids.agencyA, null, [...on, { id: ids.subB1, ai: true }])))).toBe("22023");
    await as(ids.ownerA, save(ids.agencyA, null, on));
    expect([await state(ids.ownerA, ids.subA1), await state(ids.ownerA, ids.subA2), await state(ids.ownerB, ids.subA1)]).toEqual(["on", "account_off", undefined]);
    await as(ids.ownerA, save(ids.agencyA, "all", []));
    expect(await state(ids.ownerA, ids.subA2)).toBe("on");
    const g = agencyAiLeadChecks;
    expect(await as(ids.ownerA, (tx) => tx.select({ enabled: g.enabled, scope: g.scope }).from(g))).toEqual([{ enabled: true, scope: "all" }]);
    for (const who of [ids.ownerB, ids.clientAdmin]) expect(await as(who, (tx) => tx.select().from(g))).toEqual([]);
    // Agency staff: with "AI settings and keys" in their role (no team rights) they see and change it; without, neither.
    const person = await t.createUser("ai-check-person@example.com");
    await t.admin.execute(sql`insert into public.agency_members (agency_id, user_id, role) values (${ids.agencyA}, ${person}, 'staff')`);
    await t.admin.execute(sql`update public.memberships set role_id = (select id from public.roles where key = 'agency_staff' and agency_id is null)
      where user_id = ${person} and agency_id = ${ids.agencyA} and sub_account_id is null`);
    const seen = () => as(person, (tx) => tx.select({ scope: g.scope }).from(g));
    expect(await seen()).toEqual([]);
    expect(await pgError(as(person, save(ids.agencyA, "selected", [])))).toBe("42501");
    await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect)
      select m.id, 'ai_settings.manage', 'allow' from public.memberships m where m.user_id = ${person} and m.agency_id = ${ids.agencyA} and m.sub_account_id is null`);
    expect(await seen()).toEqual([{ scope: "all" }]);
    await as(person, save(ids.agencyA, "selected", []));
    expect(await seen()).toEqual([{ scope: "selected" }]);
    expect((await as(person, (tx) => tx.execute(sql`select can_manage from app.form_ai_status(${ids.subA1})`)))[0]?.can_manage).toBe(true);
    expect(await pgError(as(person, save(ids.agencyB, "all", [])))).toBe("42501");
    await t.admin.execute(sql`delete from public.agency_members where user_id = ${person}`);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(g)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(g).set({ enabled: false })))).toBe("42501");

    // Examples: read, reworded and deleted by people with the account's forms; added only by the functions.
    const c = formAiCorrections;
    const example = { agencyId: ids.agencyA, subAccountId: ids.subA1, formId: form!.id, aiVerdict: "approved" as const, shouldBe: "rejected" as const, reason: "x" };
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(c).values(example)))).toBe("42501");
    await t.admin.insert(c).values(example);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(c)))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select().from(c))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.update(c).set({ reason: "y" }).returning({ id: c.id }))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.delete(c).returning({ id: c.id }))).toEqual([]);
    expect(await as(ids.ownerA, (tx) => tx.update(c).set({ reason: "y", shouldBe: "approved" }).returning({ reason: c.reason }))).toEqual([{ reason: "y" }]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(c).set({ answers: [] })))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.delete(c).returning({ reason: c.reason }))).toEqual([{ reason: "y" }]);
    for (const fn of [sql`app.form_ai_state(${ids.subA1})`, sql`app.form_ai_remember(${form!.id}, 'approved', '')`, sql`app.form_ai_example(${form!.id}, '[]')`])
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select ${fn}`)))).toBe("42501");
    await t.admin.delete(g);
  });

  it("which subaccounts use the paid checks: clients off and the agency's workspace on until a team manager chooses, only through the function", async () => {
    const forOf = async (sub: string) => (await as(ids.ownerA, (tx) => tx.insert(forms).values({ agencyId: ids.agencyA, subAccountId: sub, name: "Scope" }).returning()))[0]!.id;
    const [f1, f2] = [await forOf(ids.subA1), await forOf(ids.subA2)];
    await t.admin.execute(sql`delete from public.agency_mailbox_checkers`);
    await t.admin.execute(sql`delete from public.agency_phone_checkers`);
    await t.admin.execute(sql`delete from public.sub_account_lead_checks`);
    // Nothing to scope before a key is saved.
    for (const scopes of [sql`'all', null`, sql`null, 'all'`]) expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.save_lead_check_accounts(${ids.agencyA}, ${scopes}, null)`)))).toBe("22023");
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.save_mailbox_checker(${ids.agencyA}, 'neverbounce', 'v1.sealed', 'abcd', true)`));
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.save_phone_checker(${ids.agencyA}, 'twilio', 'v1.sid', 'aaaa', 'v1.token', 'bbbb', true, true, false, false)`));
    const save = (agency: string, email: string | null, phone: string | null, changes: unknown[]) => (tx: Parameters<Parameters<typeof withAnon>[1]>[0]) =>
      tx.execute(sql`select app.save_lead_check_accounts(${agency}, ${email}, ${phone}, ${JSON.stringify(changes)}::jsonb)`);
    /** [email, phone]: does the submit endpoint get the paid checker for this form? */
    const paid = (form: string) =>
      withService(t.admin, async (tx) => [
        (await tx.execute(sql`select * from app.form_mailbox_checker(${form})`)).length === 1,
        (await tx.execute(sql`select * from app.form_phone_checker(${form})`)).length === 1,
      ]);

    // No choice made: clients are off, the agency's own workspace is on.
    expect([await paid(f1), await paid(f2)]).toEqual([[false, false], [false, false]]);
    await t.admin.execute(sql`update public.sub_accounts set kind = 'internal' where id = ${ids.subA2}`);
    expect([await paid(f1), await paid(f2)]).toEqual([[false, false], [true, true]]);
    await t.admin.execute(sql`update public.sub_accounts set kind = 'client' where id = ${ids.subA2}`);

    // Only team managers of this agency, only its own subaccounts, and all or nothing.
    const on = [{ id: ids.subA1, email: true }];
    for (const who of [ids.clientAdmin, ids.clientUser, ids.ownerB]) expect(await pgError(as(who, save(ids.agencyA, null, null, on)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, save(ids.agencyA, null, null, on)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, save(ids.agencyA, null, null, [...on, { id: ids.subB1, email: true }])))).toBe("22023");
    expect(await pgError(as(ids.ownerA, save(ids.agencyA, "some", null, [])))).toBe("22023");
    expect(await paid(f1)).toEqual([false, false]);

    // Each check on its own; one left out stays as it is.
    await as(ids.ownerA, save(ids.agencyA, null, null, on));
    expect([await paid(f1), await paid(f2)]).toEqual([[true, false], [false, false]]);
    await as(ids.ownerA, save(ids.agencyA, null, null, [{ id: ids.subA1, phone: true }]));
    expect(await paid(f1)).toEqual([true, true]);
    await as(ids.ownerA, save(ids.agencyA, null, "all", [{ id: ids.subA1, email: false, phone: false }]));
    expect([await paid(f1), await paid(f2)]).toEqual([[false, true], [false, true]]);

    // The table: read by team managers, written by nobody directly.
    const c = subAccountLeadChecks;
    expect(await as(ids.ownerA, (tx) => tx.select({ sub: c.subAccountId, email: c.email, phone: c.phone }).from(c))).toEqual([{ sub: ids.subA1, email: false, phone: false }]);
    for (const who of [ids.ownerB, ids.clientAdmin, ids.clientUser]) expect(await as(who, (tx) => tx.select().from(c))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(c)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(c).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, email: true })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(c).set({ email: true })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(c)))).toBe("42501");

    // The form builder's note: people who can edit the account's forms, nobody else; the inner check isn't callable.
    const status = (who: string) => as(who, (tx) => tx.execute(sql`select * from app.lead_check_status(${ids.subA1})`));
    expect(await status(ids.ownerA)).toEqual([{ email: "account_off", phone: "on", can_manage: true }]);
    expect(await status(ids.clientAdmin)).toEqual([{ email: "account_off", phone: "on", can_manage: false }]);
    for (const who of [ids.ownerB, ids.clientUser]) expect(await status(who)).toEqual([]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.lead_check_state(${ids.subA1}, 'email')`)))).toBe("42501");

    // The agency's master switch wins over everything.
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.save_phone_checker(${ids.agencyA}, 'twilio', null, null, null, null, false, true, false, false)`));
    expect(await paid(f1)).toEqual([false, false]);
    expect(await status(ids.ownerA)).toEqual([{ email: "account_off", phone: "agency_off", can_manage: true }]);

    await t.admin.execute(sql`delete from public.sub_account_lead_checks`);
    await t.admin.execute(sql`delete from public.agency_mailbox_checkers`);
    await t.admin.execute(sql`delete from public.agency_phone_checkers`);
  });

  it("an agency's phone checker: team managers save it through the function, nobody reads the account, only the server fetches it", async () => {
    const save = (sid: string | null, token: string | null, on: boolean) => (tx: Parameters<Parameters<typeof withAnon>[1]>[0]) =>
      tx.execute(sql`select app.save_phone_checker(${ids.agencyA}, 'twilio', ${sid}, 'aaaa', ${token}, 'bbbb', ${on}, true, false, false)`);
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(agencyPhoneCheckers).values({ agencyId: ids.agencyA, encryptedSid: "v1.x", sidHint: "x", encryptedToken: "v1.x", tokenHint: "x" })))).toBe("42501");
    for (const who of [ids.clientAdmin, ids.ownerB]) expect(await pgError(as(who, save("v1.sid", "v1.token", true)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, save("v1.sid", "v1.token", true)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, save("v1.sid", null, true)))).toBe("22023"); // both are needed at first
    expect(await pgError(as(ids.ownerA, save("plain", "v1.token", true)))).toBe("22023"); // never stored unsealed
    await as(ids.ownerA, save("v1.sid", "v1.token", true));

    expect(await pgError(as(ids.ownerA, (tx) => tx.select().from(agencyPhoneCheckers)))).toBe("42501");
    const hints = { sid: agencyPhoneCheckers.sidHint, token: agencyPhoneCheckers.tokenHint, on: agencyPhoneCheckers.enabled };
    expect(await as(ids.ownerA, (tx) => tx.select(hints).from(agencyPhoneCheckers))).toEqual([{ sid: "aaaa", token: "bbbb", on: true }]);
    for (const who of [ids.ownerB, ids.clientAdmin]) expect(await as(who, (tx) => tx.select(hints).from(agencyPhoneCheckers))).toEqual([]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(agencyPhoneCheckers).set({ enabled: false })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(agencyPhoneCheckers)))).toBe("42501");

    const [form] = await as(ids.ownerA, (tx) => tx.insert(forms).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Phone check" }).returning());
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.save_lead_check_accounts(${ids.agencyA}, null, 'all', null)`));
    const forForm = sql`select * from app.form_phone_checker(${form!.id})`;
    const forAgency = sql`select * from app.agency_phone_checker(${ids.agencyA})`;
    const row = { encrypted_sid: "v1.sid", encrypted_token: "v1.token", block_non_fixed_voip: true, block_fixed_voip: false, block_landline: false };
    for (const q of [forForm, forAgency]) {
      expect(await withService(t.admin, (tx) => tx.execute(q))).toEqual([row]);
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(q)))).toBe("42501");
    }
    // Switched off, keeping what's saved: forms get nothing, "Test a number" still works.
    await as(ids.ownerA, save(null, null, false));
    expect(await withService(t.admin, (tx) => tx.execute(forForm))).toEqual([]);
    expect(await withService(t.admin, (tx) => tx.execute(forAgency))).toEqual([row]);
  });
});

describe("an agency's own WhatsApp number for sign-in codes", () => {
  type Tx = Parameters<Parameters<typeof withUser>[2]>[0];
  const own = (agency: string, waba = "700800900", phone: string | null = "300400500", secret = "v1.sealed", reg = "done") => (tx: Tx) =>
    tx.execute<{ id: string }>(sql`select app.save_agency_otp_sender(${agency}, 'own', null, ${secret}, ${phone}, ${waba}, '+91 90000 33333', 'Agency A', 'manual', ${reg}) as id`);
  const pick = (agency: string, channel: string) => (tx: Tx) => tx.execute(sql`select app.save_agency_otp_sender(${agency}, 'channel', ${channel}, null, null, '1', 'x', 'x', 'manual', 'done')`);
  const sender = (agency: string | null, account: string | null = null) =>
    withService(t.admin, async (tx) => [...(await tx.execute<Record<string, unknown>>(sql`select agency_id, source, phone_number_id, waba_id, encrypted_secret, connected, template_status from app.agency_otp_sender(${agency}, ${account})`))]);
  const cols = { agencyId: agencyOtpSenders.agencyId, address: agencyOtpSenders.address };
  const channel = async (subAccountId: string, agency: string, settings: Record<string, string | boolean>) =>
    (await t.admin.insert(messagingChannels).values({ agencyId: agency, subAccountId, kind: "whatsapp", address: "+91 90000 44444", settings, encryptedSecret: "v1.channel", verifyToken: `v-${subAccountId}-${Math.random()}` }).returning())[0]!.id;
  // Agencies and people of their own: other tests in this file change and delete the shared ones.
  const ids = {} as Record<"ownerA" | "ownerB" | "clientUser" | "clientAdmin" | "agencyA" | "agencyB", string>;
  const sub = {} as Record<"a1" | "a2" | "b1", string>;
  let adminA: string;
  const agencyAdmin = async (userId: string) => {
    await t.admin.insert(agencyMembers).values({ agencyId: ids.agencyA, userId, role: "staff" });
    await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_admin' and agency_id is null), data_scope = 'all' where user_id = ${userId} and agency_id = ${ids.agencyA} and sub_account_id is null`);
  };

  beforeAll(async () => {
    for (const k of ["ownerA", "ownerB", "clientUser", "clientAdmin"] as const) ids[k] = await t.createUser(`otp-${k.toLowerCase()}@example.com`);
    for (const [k, owner, slug] of [["agencyA", ids.ownerA, "otp-a"], ["agencyB", ids.ownerB, "otp-b"]] as const) {
      ids[k] = (await as(owner, (tx) => tx.execute<{ id: string }>(sql`select app.create_agency(${slug}, ${slug}) as id`)))[0]!.id;
    }
    adminA = await t.createUser("otp-admin-a@example.com");
    await agencyAdmin(adminA);
    for (const [key, agencyId] of [["a1", ids.agencyA], ["a2", ids.agencyA], ["b1", ids.agencyB]] as const) {
      sub[key] = (await t.admin.insert(subAccounts).values({ agencyId, name: `OTP ${key}` }).returning())[0]!.id;
    }
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: sub.a1, agencyId: ids.agencyA, userId: ids.clientUser, role: "user", modules: ["contacts"] },
      { subAccountId: sub.a1, agencyId: ids.agencyA, userId: ids.clientAdmin, role: "admin" },
    ]);
  });
  afterAll(async () => {
    await t.admin.delete(agencies).where(inArray(agencies.id, [ids.agencyA, ids.agencyB]));
  });

  it("owners and admins save it only through the function; another agency, clients and signed-out visitors can't; the token is never readable", async () => {
    for (const who of [ids.ownerB, ids.clientAdmin, ids.clientUser]) {
      expect(await pgError(as(who, own(ids.agencyA)))).toBe("42501");
      expect(await pgError(as(who, (tx) => tx.execute(sql`select app.remove_agency_otp_sender(${ids.agencyA})`)))).toBe("42501");
      expect(await pgError(as(who, (tx) => tx.execute(sql`select app.agency_otp_test_claim(${ids.agencyA})`)))).toBe("42501");
      expect(await pgError(as(who, (tx) => tx.execute(sql`select * from app.agency_otp_channels(${ids.agencyA})`)))).toBe("42501");
    }
    expect(await pgError(withAnon(t.admin, own(ids.agencyA)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select(cols).from(agencyOtpSenders)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, own(ids.agencyA, "700800900", "300400500", "plain-token")))).toBe("22023"); // never stored unsealed
    expect(await pgError(as(ids.ownerA, own(ids.agencyA, "700800900", null)))).toBe("22023");

    await as(adminA, own(ids.agencyA));
    for (const who of [ids.ownerA, adminA]) expect(await as(who, (tx) => tx.select(cols).from(agencyOtpSenders))).toEqual([{ agencyId: ids.agencyA, address: "+91 90000 33333" }]);
    for (const who of [ids.ownerB, ids.clientAdmin, ids.clientUser]) expect(await as(who, (tx) => tx.select(cols).from(agencyOtpSenders))).toEqual([]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.select({ s: agencyOtpSenders.encryptedSecret }).from(agencyOtpSenders)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(agencyOtpSenders).set({ templateStatus: "APPROVED" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(agencyOtpSenders)))).toBe("42501");
    // The activity log never holds the token.
    const logged = await t.admin.select().from(auditLog).where(eq(auditLog.agencyId, ids.agencyA));
    expect(JSON.stringify(logged)).toContain("agency_otp_senders");
    expect(JSON.stringify(logged)).not.toContain("v1.sealed");
  });

  it("only the server reads the token and changes what Meta said", async () => {
    const [row] = await t.admin.select().from(agencyOtpSenders);
    const calls = [
      sql`select * from app.agency_otp_sender(${ids.agencyA}, null)`,
      sql`select app.agency_otp_user_ok(${ids.agencyA}, ${ids.ownerA})`,
      sql`select * from app.agency_otp_senders_for('300400500', null)`,
      sql`select app.agency_otp_set_state(${row!.id}, '{}'::jsonb)`,
      sql`select app.agency_otp_template_event('700800900', null, null, 'x', 'en', 'APPROVED', null)`,
      sql`select * from app.agency_otp_claim_checks(1)`,
    ];
    for (const q of calls) {
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(withService(t.admin, (tx) => tx.execute(q)))).toBeUndefined();
    }
    // Found by the agency or any of its client accounts, never through another agency's.
    const mine = { agency_id: ids.agencyA, source: "own", phone_number_id: "300400500", waba_id: "700800900", encrypted_secret: "v1.sealed", connected: true, template_status: null };
    expect(await sender(ids.agencyA)).toEqual([mine]);
    for (const id of [sub.a1, sub.a2]) expect(await sender(null, id)).toEqual([mine]);
    expect(await sender(ids.agencyB)).toEqual([]);
    expect(await sender(null, sub.b1)).toEqual([]);
    expect(await sender(null, null)).toEqual([]);
  });

  it("a review decision reaches only the template it names; a client's own Meta app speaks only for its channel", async () => {
    const event = (waba: string | null, ch: string | null, name: string, lang: string) =>
      withService(t.admin, async (tx) => (await tx.execute<{ n: number }>(sql`select app.agency_otp_template_event(${waba}, ${ch}, 't1', ${name}, ${lang}, 'APPROVED', null) as n`))[0]!.n);
    const [row] = await t.admin.select().from(agencyOtpSenders);
    await withService(t.admin, (tx) => tx.execute(sql`select app.agency_otp_set_state(${row!.id}, ${JSON.stringify({ template_name: "login_code_otp", template_lang: "en_US", template_status: "PENDING", last_error: "old" })}::jsonb)`));
    expect(await event("999999999", null, "login_code_otp", "en_US")).toBe(0);
    expect(await event("700800900", null, "other", "en_US")).toBe(0);
    expect(await event("700800900", null, "login_code_otp", "en")).toBe(0);
    expect(await event("700800900", sub.a1, "login_code_otp", "en_US")).toBe(0); // someone's channel naming this account
    expect((await sender(ids.agencyA))[0]!.template_status).toBe("PENDING");
    expect(await event("700800900", null, "login_code_otp", "en_US")).toBe(1);
    expect((await sender(ids.agencyA))[0]!.template_status).toBe("APPROVED");
    // Only the keys given change.
    await withService(t.admin, (tx) => tx.execute(sql`select app.agency_otp_set_state(${row!.id}, '{"last_error": null}'::jsonb)`));
    const [after] = await t.admin.select().from(agencyOtpSenders);
    expect(after).toMatchObject({ lastError: null, lastErrorAt: null, templateStatus: "APPROVED", phoneNumberId: "300400500", encryptedSecret: "v1.sealed" });
  });

  it("a picked number must be the agency's own client account's, and stops working when that channel changes", async () => {
    const good = await channel(sub.a1, ids.agencyA, { phoneNumberId: "111222333", wabaId: "444555666" });
    const coex = await channel(sub.a2, ids.agencyA, { phoneNumberId: "111222334", wabaId: "444555667", coexistence: true });
    const theirs = await channel(sub.b1, ids.agencyB, { phoneNumberId: "111222335", wabaId: "444555668" });
    const list = await as(ids.ownerA, (tx) => tx.execute<{ id: string; usable: boolean; reason: string | null }>(sql`select id, usable, reason from app.agency_otp_channels(${ids.agencyA}) order by usable desc`));
    expect([...list]).toEqual([{ id: good, usable: true, reason: null }, { id: coex, usable: false, reason: "coexistence" }]);
    expect(await pgError(as(ids.ownerA, pick(ids.agencyA, theirs)))).toBe("22023");
    expect(await pgError(as(ids.ownerA, pick(ids.agencyA, coex)))).toBe("22023");
    await as(ids.ownerA, pick(ids.agencyA, good));
    // The ids come from the channel, whatever the caller sent; the token stays on the channel.
    expect(await sender(ids.agencyA)).toEqual([{ agency_id: ids.agencyA, source: "channel", phone_number_id: "111222333", waba_id: "444555666", encrypted_secret: "v1.channel", connected: true, template_status: null }]);
    expect((await t.admin.select().from(agencyOtpSenders))[0]!.encryptedSecret).toBeNull();
    const changed: Record<string, string | boolean>[] = [{ phoneNumberId: "999888777", wabaId: "444555666" }, { phoneNumberId: "111222333", wabaId: "444555666", coexistence: true }, { phoneNumberId: "111222333", wabaId: "444555666", registration: "pending" }];
    for (const settings of changed) {
      await t.admin.update(messagingChannels).set({ settings }).where(eq(messagingChannels.id, good));
      expect((await sender(ids.agencyA))[0]).toMatchObject({ connected: false, encrypted_secret: null });
    }
    // Disconnecting the channel takes the agency back to the platform's number.
    await t.admin.delete(messagingChannels).where(eq(messagingChannels.id, good));
    expect(await sender(ids.agencyA)).toEqual([]);
  });

  it("on the agency's own sign-in page, its number is only for people of that agency alone", async () => {
    const ok = (agency: string, user: string | null) => withService(t.admin, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.agency_otp_user_ok(${agency}, ${user}) as ok`))[0]!.ok);
    for (const who of [ids.ownerA, adminA, ids.clientAdmin, ids.clientUser]) expect(await ok(ids.agencyA, who)).toBe(true);
    expect(await ok(ids.agencyA, ids.ownerB)).toBe(false);
    expect(await ok(ids.agencyA, null)).toBe(false);
    // Someone who also works in another agency, and platform staff, get their codes from the platform's number.
    const both = await t.createUser("otp-both@example.com");
    await agencyAdmin(both);
    expect(await ok(ids.agencyA, both)).toBe(true);
    await t.admin.insert(subAccountMembers).values({ subAccountId: sub.b1, agencyId: ids.agencyB, userId: both, role: "user" });
    expect(await ok(ids.agencyA, both)).toBe(false);
    const staff = await t.createUser("otp-staff@example.com");
    await agencyAdmin(staff);
    await t.admin.insert(platformAdmins).values({ userId: staff, role: "support" });
    expect(await ok(ids.agencyA, staff)).toBe(false);
    for (const u of [both, staff]) await t.admin.delete(profiles).where(eq(profiles.id, u));
  });

  it("one test code every 30 seconds, checks taken once, and removing it", async () => {
    await as(ids.ownerA, own(ids.agencyA, "700800900", null, "v1.sealed", "pending"));
    const claim = async () => (await as(ids.ownerA, (tx) => tx.execute<{ w: number }>(sql`select app.agency_otp_test_claim(${ids.agencyA}) as w`)))[0]!.w;
    expect(await claim()).toBe(0);
    expect(await claim()).toBeGreaterThan(25);
    expect((await sender(ids.agencyA))[0]!.connected).toBe(false); // still being registered
    const due = () => withService(t.admin, async (tx) => [...(await tx.execute<{ agency_id: string }>(sql`select * from app.agency_otp_claim_checks(5)`))]);
    expect(await due()).toEqual([]);
    await t.admin.execute(sql`update public.agency_otp_senders set next_check_at = now() - interval '1 minute'`);
    expect(await due()).toEqual([{ agency_id: ids.agencyA }]);
    expect(await due()).toEqual([]);
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.remove_agency_otp_sender(${ids.agencyA})`));
    expect(await sender(ids.agencyA)).toEqual([]);
  });

  it("platform staff see and change it only on a support visit", async () => {
    await as(ids.ownerA, own(ids.agencyA));
    const staff = await t.createUser("otp-support@example.com");
    await t.admin.insert(platformAdmins).values({ userId: staff, role: "admin" });
    expect(await as(staff, (tx) => tx.select(cols).from(agencyOtpSenders))).toEqual([]);
    expect(await pgError(as(staff, own(ids.agencyA)))).toBe("42501");
    await t.admin.delete(platformAdmins).where(eq(platformAdmins.userId, staff));
  });
});

describe("two-step forms", () => {
  it("visitors save a lead after step 1 only through the function, only on forms that turned it on", async () => {
    const [form] = await as(ids.ownerA, (tx) => tx.insert(forms).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Two-step" }).returning());
    const save = (tx: Parameters<Parameters<typeof withAnon>[1]>[0]) =>
      tx.execute(sql`select app.save_form_lead(${form!.id}, ${JSON.stringify({ first_name: "Step", email: "step1@example.com" })}::jsonb, '{}'::jsonb)`);
    expect(await pgError(withAnon(t.admin, save))).toBe("22023"); // switched off
    await t.admin.execute(sql`update public.forms set settings = settings || '{"saveFirstStep": true}'::jsonb where id = ${form!.id}`);
    await withAnon(t.admin, save);
    expect(await withAnon(t.admin, (tx) => tx.select().from(contacts).where(eq(contacts.email, "step1@example.com")))).toEqual([]);
    const saved = await as(ids.ownerA, (tx) => tx.select({ sub: contacts.subAccountId }).from(contacts).where(eq(contacts.email, "step1@example.com")));
    expect(saved).toEqual([{ sub: ids.subA1 }]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.save_form_lead(${form!.id}, '{"first_name":"No contact"}'::jsonb, '{}'::jsonb)`)))).toBe("22023");
  });
});

describe("platform analytics (revenue R3)", () => {
  it("agency plans are listed only for the platform owner; agency owners and platform staff are refused", async () => {
    const { platformAdmins } = await import("../src/schema");
    const ownerUser = await t.createUser("platform-owner-r3@example.com");
    const staffUser = await t.createUser("platform-staff-r3@example.com");
    await t.admin.insert(platformAdmins).values([
      { userId: ownerUser, role: "owner" },
      { userId: staffUser, role: "support" },
    ]);
    const [agency] = await t.admin.execute<{ id: string }>(sql`insert into public.agencies (name, slug) values ('R3 agency', 'r3-agency') returning id`);
    await t.admin.execute(sql`insert into public.agency_subscriptions (agency_id, provider, plan, provider_subscription_id, status)
      values (${agency!.id}, 'razorpay', 'pro', 'sub_r3_rls', 'active')`);
    const list = (tx: Parameters<Parameters<typeof withAnon>[1]>[0]) => tx.execute(sql`select agency_id, plan from app.platform_agency_subscriptions()`);
    const seen = (await as(ownerUser, list)) as unknown as { agency_id: string }[];
    expect(seen.map((r) => r.agency_id)).toContain(agency!.id);
    expect(await pgError(as(staffUser, list))).toBe("42501");
    expect(await pgError(as(ids.ownerB, list))).toBe("42501");
    expect(await pgError(withAnon(t.admin, list))).toBe("42501");
    // Another agency's owner can't read the row directly either.
    const { agencySubscriptions } = await import("../src/schema");
    expect((await as(ids.ownerA, (tx) => tx.select().from(agencySubscriptions))).map((r) => r.agencyId)).not.toContain(agency!.id);
  });
});

describe("page slug history (funnel editor T1)", () => {
  it("renaming a page records the old address; visitors follow it only to published pages; users can't write history", async () => {
    const { pageSlugHistory } = await import("../src/schema");
    const content = { theme: { primaryColor: "#000000", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [] };
    const [page] = await as(ids.clientAdmin, (tx) =>
      tx.insert(pages).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, title: "Offer", slug: "offer-old", content }).returning(),
    );
    await as(ids.clientAdmin, (tx) => tx.update(pages).set({ slug: "offer-new" }).where(eq(pages.id, page!.id)));
    const redirect = (slug: string, sub = ids.subA1) => withAnon(t.admin, (tx) => tx.execute<{ slug: string | null }>(sql`select app.page_slug_redirect(${sub}::uuid, ${slug}) as slug`)).then((r) => r[0]!.slug);
    expect(await redirect("offer-old")).toBeNull(); // not published yet
    await as(ids.clientAdmin, (tx) => tx.update(pages).set({ publishedContent: content, publishedAt: new Date() }).where(eq(pages.id, page!.id)));
    expect(await redirect("offer-old")).toBe("offer-new");
    expect(await redirect("offer-old", ids.subA2)).toBeNull(); // another client account's addresses are separate
    // Members with the funnels module see the history; others don't; nobody writes it directly.
    expect((await as(ids.clientAdmin, (tx) => tx.select().from(pageSlugHistory))).map((r) => [r.oldSlug, r.pageId])).toEqual([["offer-old", page!.id]]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(pageSlugHistory))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(pageSlugHistory))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(pageSlugHistory)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(pageSlugHistory).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, pageId: page!.id, oldSlug: "hijack" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(pageSlugHistory).set({ oldSlug: "x" })))).toBe("42501");
    // A published page that takes the old address wins over the redirect.
    await as(ids.clientAdmin, (tx) => tx.insert(pages).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, title: "New", slug: "offer-old", content, publishedContent: content, publishedAt: new Date() }));
    expect(await redirect("offer-old")).toBeNull();
    // The change is in the audit log.
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'page_slug_history'`);
    expect(audited[0]!.n).toBeGreaterThan(0);
  });
});

describe("meta datasets and site tracking (T2)", () => {
  it("admins manage datasets; tokens are never readable; tracking is per client account; visitors get only the pixel id", async () => {
    const { metaDatasets, siteTrackingSettings } = await import("../src/schema");
    const cols = { id: metaDatasets.id, name: metaDatasets.name, pixelId: metaDatasets.pixelId, tokenHint: metaDatasets.tokenHint };
    const [d] = await as(ids.clientAdmin, (tx) =>
      tx.insert(metaDatasets).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Main", pixelId: "123456789012", encryptedToken: "v1.sealed", tokenHint: "abcd" }).returning(cols),
    );
    expect(d).toMatchObject({ pixelId: "123456789012", tokenHint: "abcd" });
    // Nobody reads the sealed token, not even the admin who saved it; only app_service through app.get_meta_dataset.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select encrypted_token from public.meta_datasets`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.select().from(metaDatasets)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select * from app.get_meta_dataset(${d!.id}::uuid)`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.get_meta_dataset(${d!.id}::uuid)`)))).toBe("42501");
    const viaService = await withService(t.admin, (tx) => tx.execute<{ encrypted_token: string }>(sql`select * from app.get_meta_dataset(${d!.id}::uuid)`));
    expect(viaService[0]!.encrypted_token).toBe("v1.sealed");
    // Who sees them: the client account's funnel builders; not members without the module, not other agencies, not visitors.
    expect((await as(ids.ownerA, (tx) => tx.select(cols).from(metaDatasets))).map((r) => r.id)).toEqual([d!.id]);
    expect(await as(ids.clientUser, (tx) => tx.select(cols).from(metaDatasets))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select(cols).from(metaDatasets))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select(cols).from(metaDatasets)))).toBe("42501");
    // Writes: admins only; bad pixel ids are refused.
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(metaDatasets).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Hack", pixelId: "99999999" })))).toBe("42501");
    expect((await as(ids.ownerB, (tx) => tx.update(metaDatasets).set({ name: "x" }).returning(cols)))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(metaDatasets).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Bad", pixelId: "12ab" })))).toBe("23514");

    // Site tracking: one row per client account; the dataset must be the same account's.
    const [other] = await as(ids.ownerA, (tx) => tx.insert(metaDatasets).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, name: "Two", pixelId: "222222222222" }).returning(cols));
    await as(ids.clientAdmin, (tx) => tx.insert(siteTrackingSettings).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, metaDatasetId: d!.id }));
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(siteTrackingSettings).set({ metaDatasetId: other!.id }).where(eq(siteTrackingSettings.subAccountId, ids.subA1))))).toBe("23503");
    expect(await as(ids.ownerB, (tx) => tx.select().from(siteTrackingSettings))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(siteTrackingSettings)))).toBe("42501");
    // Head / body code needs funnels.custom_code: on by default for admins, refused once it's turned off for someone.
    const setHead = (user: string, headCode: string) => as(user, (tx) => tx.update(siteTrackingSettings).set({ headCode }).where(eq(siteTrackingSettings.subAccountId, ids.subA1)).returning({ id: siteTrackingSettings.subAccountId }));
    for (const who of [ids.ownerA, ids.clientAdmin]) expect(await setHead(who, `<script>x("${who}")</script>`)).toHaveLength(1);
    expect(await setHead(ids.ownerB, "<script>hack()</script>")).toEqual([]);
    await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect) select id, 'funnels.custom_code', 'deny' from public.memberships where user_id = ${ids.clientAdmin} and sub_account_id = ${ids.subA1}`);
    expect(await pgError(setHead(ids.clientAdmin, "<script>y()</script>"))).toBe("42501");
    await t.admin.execute(sql`delete from public.membership_overrides where permission_key = 'funnels.custom_code'`);
    expect(await setHead(ids.clientAdmin, "")).toHaveLength(1);

    // Visitors: only what a published page loads (the pixel id, never the token).
    const content = { theme: { primaryColor: "#000000", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [] };
    const [page] = await as(ids.clientAdmin, (tx) => tx.insert(pages).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, title: "T2", slug: "t2-page", content }).returning());
    const tracking = (id: string) => withAnon(t.admin, (tx) => tx.execute<{ t: Record<string, unknown> | null }>(sql`select app.published_page_tracking(${id}::uuid) as t`)).then((r) => r[0]!.t);
    expect(await tracking(page!.id)).toBeNull(); // draft
    await as(ids.clientAdmin, (tx) => tx.update(pages).set({ publishedContent: content, publishedAt: new Date() }).where(eq(pages.id, page!.id)));
    expect(await tracking(page!.id)).toEqual({ pixel_id: "123456789012", site_head: "", site_body: "", funnel_head: "", funnel_body: "", view_content: false, lead: true, names: null, ga4_id: null, clarity_id: null });
    // Renamed automatic events: only known events and valid names reach visitors.
    await t.admin.execute(sql`update public.site_tracking_settings set auto_events = '{"names":{"Schedule":"Booked_Call","Purchase":"bad name","Lead":"X"}}' where sub_account_id = ${ids.subA1}`);
    expect((await tracking(page!.id))!.names).toEqual({ Schedule: "Booked_Call" });
    await t.admin.execute(sql`update public.site_tracking_settings set auto_events = '{}' where sub_account_id = ${ids.subA1}`);
    // Deleting the dataset clears the site default (and is audited).
    await as(ids.clientAdmin, (tx) => tx.delete(metaDatasets).where(eq(metaDatasets.id, d!.id)));
    expect((await tracking(page!.id))!.pixel_id).toBeNull();
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type in ('meta_datasets', 'site_tracking_settings')`);
    expect(audited[0]!.n).toBeGreaterThan(2);
  });
});

describe("custom field groups (T3)", () => {
  it("every client account gets the system groups; module users read groups, only field managers change them", async () => {
    const { customFieldGroups } = await import("../src/schema");
    const cols = { id: customFieldGroups.id, name: customFieldGroups.name, kind: customFieldGroups.kind, systemKey: customFieldGroups.systemKey };
    // A new client account is seeded (existing ones were seeded by the migration).
    const [fresh] = await as(ids.ownerA, (tx) => tx.insert(subAccounts).values({ agencyId: ids.agencyA, name: "Fresh" }).returning({ id: subAccounts.id }));
    const seeded = await t.admin.select(cols).from(customFieldGroups).where(eq(customFieldGroups.subAccountId, fresh!.id)).orderBy(customFieldGroups.position);
    expect(seeded.map((g) => [g.name, g.kind, g.systemKey])).toEqual([
      ["Qualifying details", "system", "qualifying"],
      ["Tracking details", "system", "tracking"],
    ]);

    const inA1 = eq(customFieldGroups.subAccountId, ids.subA1);
    expect((await as(ids.clientUser, (tx) => tx.select(cols).from(customFieldGroups).where(inA1))).length).toBeGreaterThanOrEqual(2);
    expect(await as(ids.ownerB, (tx) => tx.select(cols).from(customFieldGroups).where(inA1))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select(cols).from(customFieldGroups)))).toBe("42501");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(customFieldGroups).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Mine" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(customFieldGroups).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Fake", kind: "system", systemKey: "x" })))).toBe("42501");
    const [mine] = await as(ids.clientAdmin, (tx) => tx.insert(customFieldGroups).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Clinic", position: 5 }).returning(cols));
    // Names are unique per client account (any case) and 1-40 characters.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(customFieldGroups).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "clinic" })))).toBe("23505");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(customFieldGroups).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "x".repeat(41) })))).toBe("23514");

    // System groups: reorder yes, rename or delete no.
    const [qual] = await as(ids.clientAdmin, (tx) => tx.select(cols).from(customFieldGroups).where(and(inA1, eq(customFieldGroups.systemKey, "qualifying"))));
    await as(ids.clientAdmin, (tx) => tx.update(customFieldGroups).set({ position: 9 }).where(eq(customFieldGroups.id, qual!.id)));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(customFieldGroups).set({ name: "Renamed" }).where(eq(customFieldGroups.id, qual!.id))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(customFieldGroups).set({ kind: "system", systemKey: "x" }).where(eq(customFieldGroups.id, mine!.id))))).toBe("42501");
    expect(await as(ids.clientAdmin, (tx) => tx.delete(customFieldGroups).where(eq(customFieldGroups.id, qual!.id)).returning(cols))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.update(customFieldGroups).set({ name: "x" }).where(eq(customFieldGroups.id, mine!.id)).returning(cols))).toEqual([]);
  });

  it("fields follow their group: folder stays in step, groups stay in their account, deleting a group ungroups its fields", async () => {
    const { customFieldGroups, customFieldDefinitions: d } = await import("../src/schema");
    const fcols = { id: d.id, groupId: d.groupId, folder: d.folder };
    const [g] = await as(ids.clientAdmin, (tx) => tx.insert(customFieldGroups).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Health" }).returning({ id: customFieldGroups.id }));
    const [f] = await as(ids.clientAdmin, (tx) => tx.insert(d).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, key: "blood_group", label: "Blood group", groupId: g!.id }).returning(fcols));
    expect(f!.folder).toBe("Health");
    // Renaming the group renames the folder text.
    await as(ids.clientAdmin, (tx) => tx.update(customFieldGroups).set({ name: "Medical" }).where(eq(customFieldGroups.id, g!.id)));
    expect((await t.admin.select(fcols).from(d).where(eq(d.id, f!.id)))[0]).toMatchObject({ groupId: g!.id, folder: "Medical" });
    // A group from another client account is refused.
    const [other] = await t.admin.select({ id: customFieldGroups.id }).from(customFieldGroups).where(eq(customFieldGroups.subAccountId, ids.subA2)).limit(1);
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(d).set({ groupId: other!.id }).where(eq(d.id, f!.id))))).toBe("23503");
    // Older code that only writes folder gets the group of that name (made if needed); a copied
    // field whose group id belongs to another account is matched by its folder.
    const [legacy] = await as(ids.clientAdmin, (tx) => tx.insert(d).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, key: "allergies", label: "Allergies", folder: "medical" }).returning(fcols));
    expect(legacy).toMatchObject({ groupId: g!.id, folder: "Medical" });
    const [copied] = await t.admin.insert(d).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, key: "insurer", label: "Insurer", groupId: other!.id, folder: "Insurance" }).returning(fcols);
    const [ins] = await t.admin.select({ id: customFieldGroups.id }).from(customFieldGroups).where(and(eq(customFieldGroups.subAccountId, ids.subA1), eq(customFieldGroups.name, "Insurance")));
    expect(copied).toMatchObject({ groupId: ins!.id, folder: "Insurance" });
    // Deleting the group moves its fields to Ungrouped.
    await as(ids.clientAdmin, (tx) => tx.delete(customFieldGroups).where(eq(customFieldGroups.id, g!.id)));
    const after = await t.admin.select(fcols).from(d).where(eq(d.groupId, g!.id));
    expect(after).toEqual([]);
    expect((await t.admin.select(fcols).from(d).where(eq(d.id, f!.id)))[0]).toMatchObject({ groupId: null, folder: null });
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'custom_field_groups'`);
    expect(audited[0]!.n).toBeGreaterThan(2);
  });

  it("system and read-only fields are made by the app only and can't be deleted by people", async () => {
    const { customFieldDefinitions: d } = await import("../src/schema");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(d).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, key: "utm_x", label: "UTM X", isSystem: true })))).toBe("42501");
    // The tracking fields (T4) are seeded system fields.
    const [sys] = await t.admin.select({ id: d.id }).from(d).where(and(eq(d.subAccountId, ids.subA1), eq(d.key, "first_utm_source"), eq(d.isSystem, true), eq(d.readOnly, true)));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(d).set({ readOnly: false }).where(eq(d.id, sys!.id))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(d).set({ key: "renamed" }).where(eq(d.id, sys!.id))))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.update(d).set({ label: "First source" }).where(eq(d.id, sys!.id)));
    expect(await as(ids.clientAdmin, (tx) => tx.delete(d).where(eq(d.id, sys!.id)).returning({ id: d.id }))).toEqual([]);
  });

  it("form answer fields: made for form editors through the function, never for outsiders or visitors", async () => {
    const { customFieldDefinitions: d, customFieldGroups } = await import("../src/schema");
    const [form] = await as(ids.ownerA, (tx) => tx.insert(forms).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Free audit" }).returning({ id: forms.id }));
    const fields = JSON.stringify([
      { id: "q1", label: "Monthly budget?", type: "select", options: ["Under 1L", "1L+"], key: null },
      { id: "q2", label: "Your goal", type: "textarea", options: [], key: null },
    ]);
    const call = (userId: string, group = "form") =>
      as(userId, (tx) => tx.execute<{ m: Record<string, string> }>(sql`select app.form_answer_fields(${form!.id}::uuid, ${fields}::jsonb, ${group}) as m`)).then((r) => r[0]!.m);
    expect(await pgError(call(ids.ownerB))).toBe("42501");
    expect(await pgError(call(ids.clientUser))).toBe("42501"); // no funnels module
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.form_answer_fields(${form!.id}::uuid, ${fields}::jsonb, 'form')`)))).toBe("42501");
    const m = await call(ids.ownerA);
    expect(m).toEqual({ q1: "monthly_budget", q2: "your_goal" });
    const made = await t.admin
      .select({ key: d.key, type: d.type, options: d.options, group: customFieldGroups.name })
      .from(d)
      .innerJoin(customFieldGroups, eq(customFieldGroups.id, d.groupId))
      .where(and(eq(d.subAccountId, ids.subA1), eq(customFieldGroups.name, "Free audit")))
      .orderBy(d.position);
    expect(made).toEqual([
      { key: "monthly_budget", type: "select", options: ["Under 1L", "1L+"], group: "Free audit" },
      { key: "your_goal", type: "textarea", options: [], group: "Free audit" },
    ]);
    // Again: nothing new (same keys).
    expect(await call(ids.ownerA)).toEqual(m);
    expect((await t.admin.select({ id: d.id }).from(d).where(and(eq(d.subAccountId, ids.subA1), sql`${d.key} like 'monthly_budget%'`))).length).toBe(1);
  });
});

describe("native tracking (T4)", () => {
  it("every client account has the system tracking fields; the helpers are server-only; visitors' tracking stays in its account", async () => {
    const { customFieldDefinitions: d, forms, formSubmissions } = await import("../src/schema");
    for (const sub of [ids.subA1, ids.subA2]) { // (agency B is deleted earlier in this file)
      const sys = await t.admin.select({ key: d.key }).from(d).where(and(eq(d.subAccountId, sub), eq(d.isSystem, true), eq(d.readOnly, true)));
      expect(sys.map((r) => r.key)).toEqual(expect.arrayContaining(["utm_source", "fbc", "fbp", "ip_address", "event_id", "first_utm_campaign", "site_source_name", "first_site_source_name"]));
      expect(sys).toHaveLength(45);
    }
    // Nobody calls the helpers directly: not visitors, not signed-in people.
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    for (const q of [
      sql`select app.apply_contact_tracking(gen_random_uuid(), '{}'::jsonb)`,
      sql`select app.seed_tracking_fields(${ids.subA1}::uuid)`,
      sql`select * from app.tracking_field_catalog()`,
      sql`select app.clean_tracking('{}'::jsonb)`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
    }

    const [form] = await as(ids.clientAdmin, (tx) => tx.insert(forms).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Tracked" }).returning({ id: forms.id }));
    const submit = (email: string, tracking: object) =>
      anon((tx) => tx.execute<{ id: string }>(sql`select app.submit_form(${form!.id}::uuid, ${JSON.stringify({ email })}::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, false, ${JSON.stringify(tracking)}::jsonb) as id`));
    const [r] = await submit("tracked@example.com", { utm_source: "fb", utm_campaign: "a", first_utm_source: "fb", first_utm_campaign: "a", ip_address: "203.0.113.9" });
    // Another ad later: the touch is replaced as a whole; first_* and the landing page stay.
    await submit("tracked@example.com", { utm_source: "google", gclid: "Cj0", first_utm_source: "google" });
    const [c] = await t.admin.select({ cf: contacts.customFields }).from(contacts).where(eq(contacts.id, r!.id));
    expect(c!.cf).toMatchObject({ utm_source: "google", gclid: "Cj0", first_utm_source: "fb", first_utm_campaign: "a", ip_address: "203.0.113.9" });
    expect(c!.cf).not.toHaveProperty("utm_campaign");
    // Oversized payloads are refused.
    expect(await pgError(submit("big@example.com", { utm_source: "x".repeat(25_000) }))).toBeDefined();

    const own = await as(ids.clientAdmin, (tx) => tx.select({ tracking: formSubmissions.tracking }).from(formSubmissions).where(eq(formSubmissions.formId, form!.id)));
    expect(own.map((s) => s.tracking.utm_source).sort()).toEqual(["fb", "google"]);
    expect(await as(ids.ownerB, (tx) => tx.select({ tracking: formSubmissions.tracking }).from(formSubmissions).where(eq(formSubmissions.formId, form!.id)))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select({ tracking: formSubmissions.tracking }).from(formSubmissions).where(eq(formSubmissions.formId, form!.id)))).toEqual([]);
    // People can't rewrite a submission's tracking.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(formSubmissions).set({ tracking: {} }).where(eq(formSubmissions.formId, form!.id))))).toBe("42501");
  });
});

describe("conversion tracking (T5)", () => {
  it("only the server saves a conversion's tracking; the snapshots stay inside their account", async () => {
    const { orders, appointments, webinarRegistrations, subscriptions } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    for (const q of [
      sql`select app.save_conversion_tracking('order', gen_random_uuid(), '{"utm_source":"x"}'::jsonb)`,
      sql`select app.conversion_contact_tracking()`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
    }
    const id = "0b1e0000-0000-4000-8000-000000000001";
    await t.admin.insert(orders).values({ id, agencyId: ids.agencyA, subAccountId: ids.subA1, productName: "Guide", amount: 49900, currency: "INR", provider: "razorpay", providerRef: "plink_t5_rls" });
    await service((tx) => tx.execute(sql`select app.save_conversion_tracking('order', ${id}::uuid, '{"utm_source":"fb","hacked":"x"}'::jsonb)`));
    expect((await as(ids.ownerA, (tx) => tx.select({ tracking: orders.tracking }).from(orders).where(eq(orders.id, id))))[0]!.tracking).toEqual({ utm_source: "fb" });
    expect(await as(ids.ownerB, (tx) => tx.select({ tracking: orders.tracking }).from(orders).where(eq(orders.id, id)))).toEqual([]);
    // Visitors can't read any of the snapshots.
    for (const tbl of [orders, appointments, webinarRegistrations, subscriptions]) {
      const rows = await anon((tx) => tx.select({ tracking: tbl.tracking }).from(tbl).limit(1)).catch(() => []);
      expect(rows).toEqual([]);
    }
  });
});

describe("Meta events delivery log (T6)", () => {
  it("only the server writes it; account admins read it; the helpers are server-only", async () => {
    const { metaEventLog } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const [asha] = await t.admin.execute<{ id: string }>(sql`select id from public.contacts where email = 'asha@example.com'`);
    const [ravi] = await t.admin.execute<{ id: string }>(sql`select id from public.contacts where email = 'ravi@example.com'`);
    // A contact from another client account is dropped, and so are unknown match keys.
    await service((tx) =>
      tx.execute(sql`select app.record_meta_event(${JSON.stringify({ sub_account_id: ids.subA1, source: "workflow", event_name: "Lead", status: "sent", contact_id: ravi!.id, match_keys: ["em", "ph", "password"], error: "x".repeat(900) })}::jsonb)`),
    );
    await service((tx) => tx.execute(sql`select app.record_meta_event(${JSON.stringify({ sub_account_id: ids.subA1, source: "workflow", event_name: "Lead", status: "skipped", contact_id: asha!.id })}::jsonb)`));
    const rows = await as(ids.ownerA, (tx) => tx.select().from(metaEventLog).orderBy(metaEventLog.createdAt));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ contactId: null, matchKeys: ["em", "ph"] });
    expect(rows[0]!.error).toHaveLength(500);
    expect(rows[1]!.contactId).toBe(asha!.id);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(metaEventLog))).toHaveLength(2);
    // Users without admin rights, other agencies and visitors see nothing.
    expect(await as(ids.clientUser, (tx) => tx.select().from(metaEventLog))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(metaEventLog))).toEqual([]);
    expect(await anon((tx) => tx.select().from(metaEventLog)).catch(() => [])).toEqual([]);
    // Nobody writes, changes or removes log lines directly.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(metaEventLog).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, source: "workflow", eventName: "Fake", status: "sent" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(metaEventLog).set({ status: "failed" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(metaEventLog)))).toBe("42501");
    for (const q of [
      sql`select app.record_meta_event('{}'::jsonb)`,
      sql`select app.workflow_meta_context(gen_random_uuid(), 'm1', '')`,
      sql`select app.meta_event_log_prune(10)`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
    }
    // Logged in the audit trail.
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'meta_event_log'`);
    expect(audited[0]!.n).toBeGreaterThanOrEqual(2);
  });
});

describe("Automatic Meta events queue (T7)", () => {
  it("only database triggers fill it; account admins read it; the sender's helpers are server-only", async () => {
    const { metaEventQueue } = await import("../src/schema");
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const [ds] = await t.admin.execute<{ id: string }>(sql`insert into public.meta_datasets (agency_id, sub_account_id, name, pixel_id, encrypted_token) values (${ids.agencyA}, ${ids.subA1}, 'Queue test', '987654321098', 'sealed') returning id`);
    await t.admin.execute(sql`insert into public.meta_event_queue (agency_id, sub_account_id, dataset_id, kind, event_name, record_type, record_id, due_at)
      values (${ids.agencyA}, ${ids.subA1}, ${ds!.id}, 'purchase', 'Purchase', 'order', gen_random_uuid(), now())`);
    // Other tests in this file queue events too: look at this dataset's rows only.
    const mine = sql`${metaEventQueue.datasetId} = ${ds!.id}`;
    expect(await as(ids.ownerA, (tx) => tx.select().from(metaEventQueue).where(mine))).toHaveLength(1);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(metaEventQueue).where(mine))).toHaveLength(1);
    expect(await as(ids.clientUser, (tx) => tx.select().from(metaEventQueue))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(metaEventQueue))).toEqual([]);
    expect(await anon((tx) => tx.select().from(metaEventQueue)).catch(() => [])).toEqual([]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(metaEventQueue).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, kind: "lead", eventName: "Lead", recordType: "form", recordId: ids.subA1, dueAt: new Date() })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(metaEventQueue).set({ doneAt: new Date() })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(metaEventQueue)))).toBe("42501");
    for (const q of [
      sql`select app.meta_auto_claim(5)`,
      sql`select app.meta_auto_finish(gen_random_uuid(), null)`,
      sql`select app.meta_event_sent(gen_random_uuid(), 'Lead', 'x')`,
      sql`select app.meta_relay_target(gen_random_uuid())`,
      sql`select app.meta_thankyou_event('o', gen_random_uuid())`,
      sql`select app.queue_meta_auto_event(gen_random_uuid(), 'lead', 'Lead', 'form', gen_random_uuid(), null, null, now(), 'form', null)`,
      sql`select app.meta_auto_event_name(gen_random_uuid(), null, 'Schedule')`,
    ]) {
      expect(await pgError(anon((tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
    }
    // A dataset of another client account can't be referenced; removing the dataset keeps the row (dataset cleared).
    await expect(
      t.admin.execute(sql`insert into public.meta_event_queue (agency_id, sub_account_id, dataset_id, kind, event_name, record_type, record_id, due_at)
        values (${ids.agencyA}, ${ids.subA2}, ${ds!.id}, 'lead', 'Lead', 'form', gen_random_uuid(), now())`),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
    const [row] = await t.admin.select().from(metaEventQueue).where(mine);
    await t.admin.execute(sql`delete from public.meta_datasets where id = ${ds!.id}`);
    const [left] = await t.admin.select().from(metaEventQueue).where(sql`${metaEventQueue.id} = ${row!.id}`);
    expect(left!.datasetId).toBeNull();
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'meta_event_queue'`);
    expect(audited[0]!.n).toBeGreaterThanOrEqual(1);
  });
});

describe("split tests (A/B)", () => {
  it("account page builders read tests, publishers run them; visits are written by the server alone", async () => {
    const content = { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [] };
    const [a, b] = await t.admin
      .insert(pages)
      .values([
        { agencyId: ids.agencyA, subAccountId: ids.subA1, title: "AB A", slug: "ab-a", content, publishedContent: content, publishedAt: new Date() },
        { agencyId: ids.agencyA, subAccountId: ids.subA1, title: "AB B", slug: "ab-b", content, publishedContent: content, publishedAt: new Date() },
      ])
      .returning({ id: pages.id });
    const [foreign] = await t.admin.insert(pages).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, title: "AB X", slug: "ab-x", content }).returning({ id: pages.id });
    // Another account's page can't be the variant (composite key), and client users without pages can't start one.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(pageAbTests).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, pageId: a!.id, variantPageId: foreign!.id })))).toBe("22023");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(pageAbTests).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, pageId: a!.id, variantPageId: b!.id })))).toBe("42501");
    const [test] = await as(ids.clientAdmin, (tx) => tx.insert(pageAbTests).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, pageId: a!.id, variantPageId: b!.id }).returning({ id: pageAbTests.id }));
    expect(await as(ids.ownerB, (tx) => tx.select().from(pageAbTests))).toEqual([]);
    // Visitors are split only through the function; the tables give them nothing.
    const anon = <T>(fn: Parameters<typeof withAnon<T>>[1]) => withAnon(t.admin, fn);
    const visitor = "0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9";
    const [r] = await anon((tx) => tx.execute<{ v: { test_id: string; variant: string } }>(sql`select app.page_ab_variant(${a!.id}::uuid, ${visitor}::uuid) as v`));
    expect(r!.v.test_id).toBe(test!.id);
    expect(await pgError(anon((tx) => tx.select().from(pageAbTests)))).toBe("42501");
    expect(await pgError(anon((tx) => tx.select().from(pageAbVisits)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(pageAbVisits).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, testId: test!.id, visitorId: visitor, variant: "b" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(pageAbVisits).set({ variant: "b" })))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.select({ v: pageAbVisits.visitorId }).from(pageAbVisits))).toEqual([{ v: visitor }]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(pageAbVisits))).toEqual([]);
    // The check trigger is server-only, and the test is audited.
    const callable = await as(ids.ownerA, (tx) => tx.execute<{ ok: boolean }>(sql`select has_function_privilege('authenticated', 'app.check_ab_test()', 'execute') as ok`));
    expect(callable[0]!.ok).toBe(false);
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'page_ab_tests' and entity_id = ${test!.id}`);
    expect(audited[0]!.n).toBe(1);
  });
});

describe("contact tags made ahead of time (contact_tags)", () => {
  it("the contacts module reads the tag list, Edit contacts adds, renames and removes tags; names are unique in any case", async () => {
    const { contactTags, memberships } = await import("../src/schema");
    const [tag] = await as(ids.clientUser, (tx) =>
      tx.insert(contactTags).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Webinar Jan", createdBy: ids.clientUser }).returning({ id: contactTags.id }),
    );
    expect(await as(ids.clientAdmin, (tx) => tx.select({ name: contactTags.name }).from(contactTags))).toEqual([{ name: "Webinar Jan" }]);
    // The same name in another case is refused; blank and over-long names too.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(contactTags).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "webinar jan" })))).toBe("23505");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(contactTags).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "  " })))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(contactTags).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "x".repeat(51) })))).toBe("23514");
    // Other agencies see nothing and can't file a tag under this account; signed-out visitors can't read the table.
    expect(await as(ids.ownerB, (tx) => tx.select().from(contactTags))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(contactTags).values({ agencyId: ids.agencyB, subAccountId: ids.subA1, name: "X" })))).toBeDefined();
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(contactTags).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "X" })))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(contactTags)))).toBe("42501");

    // Without Edit contacts the list is read-only.
    const [m] = await t.admin.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, ids.clientUser), eq(memberships.subAccountId, ids.subA1)));
    const [before] = await t.admin.execute<{ effect: string }>(sql`select effect from public.membership_overrides where membership_id = ${m!.id} and permission_key = 'contacts.edit'`);
    await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'contacts.edit', 'deny')
      on conflict (membership_id, permission_key) do update set effect = 'deny'`);
    expect(await as(ids.clientUser, (tx) => tx.select({ id: contactTags.id }).from(contactTags))).toEqual([{ id: tag!.id }]);
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(contactTags).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Mine" })))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.update(contactTags).set({ name: "Renamed" }).returning({ id: contactTags.id }))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.delete(contactTags).returning({ id: contactTags.id }))).toEqual([]);
    if (before) await t.admin.execute(sql`update public.membership_overrides set effect = ${before.effect} where membership_id = ${m!.id} and permission_key = 'contacts.edit'`);
    else await t.admin.execute(sql`delete from public.membership_overrides where membership_id = ${m!.id} and permission_key = 'contacts.edit'`);

    expect(await as(ids.clientAdmin, (tx) => tx.update(contactTags).set({ name: "Webinar Feb" }).returning({ name: contactTags.name }))).toEqual([{ name: "Webinar Feb" }]);
    const [row] = await t.admin.select({ updatedAt: contactTags.updatedAt, createdAt: contactTags.createdAt }).from(contactTags).where(eq(contactTags.id, tag!.id));
    expect(row!.updatedAt.getTime()).toBeGreaterThanOrEqual(row!.createdAt.getTime());
    expect(await as(ids.clientAdmin, (tx) => tx.delete(contactTags).returning({ id: contactTags.id }))).toEqual([{ id: tag!.id }]);
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'contact_tags' and entity_id = ${tag!.id}`);
    expect(audited[0]!.n).toBe(3);
  });
});

describe("contact smart lists and Add to automation", () => {
  it("the contacts module reads lists, Edit contacts writes them; enrolling needs Edit automations", async () => {
    const { contactSmartLists, workflows, workflowEnrollments, workflowEvents, memberships } = await import("../src/schema");
    const filter = { tagsAll: ["vip"] };
    // Client users with the contacts module (which grants Edit contacts) and admins can save lists.
    const [list] = await as(ids.clientUser, (tx) =>
      tx.insert(contactSmartLists).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "VIPs", filter }).returning({ id: contactSmartLists.id }),
    );
    expect(await as(ids.clientAdmin, (tx) => tx.select({ name: contactSmartLists.name }).from(contactSmartLists))).toEqual([{ name: "VIPs" }]);
    // Other agencies see nothing, and a list can't be filed under another agency's account.
    expect(await as(ids.ownerB, (tx) => tx.select().from(contactSmartLists))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(contactSmartLists).values({ agencyId: ids.agencyB, subAccountId: ids.subA1, name: "X", filter })))).toBeDefined();
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(contactSmartLists)))).toBe("42501");

    // Without Edit contacts the list is read-only.
    const [m] = await t.admin.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, ids.clientUser), eq(memberships.subAccountId, ids.subA1)));
    const [before] = await t.admin.execute<{ effect: string }>(sql`select effect from public.membership_overrides where membership_id = ${m!.id} and permission_key = 'contacts.edit'`);
    await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'contacts.edit', 'deny')
      on conflict (membership_id, permission_key) do update set effect = 'deny'`);
    expect(await as(ids.clientUser, (tx) => tx.select({ id: contactSmartLists.id }).from(contactSmartLists))).toEqual([{ id: list!.id }]);
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(contactSmartLists).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Mine", filter })))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.update(contactSmartLists).set({ name: "Renamed" }).returning({ id: contactSmartLists.id }))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.delete(contactSmartLists).returning({ id: contactSmartLists.id }))).toEqual([]);
    if (before) await t.admin.execute(sql`update public.membership_overrides set effect = ${before.effect} where membership_id = ${m!.id} and permission_key = 'contacts.edit'`);
    else await t.admin.execute(sql`delete from public.membership_overrides where membership_id = ${m!.id} and permission_key = 'contacts.edit'`);
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'contact_smart_lists' and entity_id = ${list!.id}`);
    expect(audited[0]!.n).toBe(1);

    // Add to automation: active automations only, people with Edit automations only, contacts already in it skipped.
    const [c1, c2] = await t.admin
      .insert(contacts)
      .values([
        { agencyId: ids.agencyA, subAccountId: ids.subA1, firstName: "Manual One" },
        { agencyId: ids.agencyA, subAccountId: ids.subA1, firstName: "Manual Two" },
      ])
      .returning({ id: contacts.id });
    const [other] = await t.admin.insert(contacts).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, firstName: "Elsewhere" }).returning({ id: contacts.id });
    const [wf] = await t.admin
      .insert(workflows)
      .values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Manual", status: "draft", trigger: { type: "contact_created" }, steps: [{ id: "a", type: "add_tag", tag: "x" }] })
      .returning({ id: workflows.id });
    const enroll = (user: string, contactIds: string[]) =>
      as(user, (tx) => tx.execute<{ n: number }>(sql`select app.enroll_contacts_manually(${wf!.id}::uuid, ${`{${contactIds.join(",")}}`}::uuid[]) as n`));
    expect(await pgError(enroll(ids.clientAdmin, [c1!.id]))).toBe("22023");
    await t.admin.update(workflows).set({ status: "active" }).where(eq(workflows.id, wf!.id));
    expect(await pgError(enroll(ids.clientUser, [c1!.id]))).toBe("42501");
    expect(await pgError(enroll(ids.ownerB, [c1!.id]))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.enroll_contacts_manually(${wf!.id}::uuid, array[]::uuid[])`)))).toBe("42501");
    // Another account's contact is ignored.
    expect((await enroll(ids.clientAdmin, [c1!.id, other!.id]))[0]!.n).toBe(1);
    expect((await enroll(ids.clientAdmin, [c1!.id, c2!.id]))[0]!.n).toBe(1);
    const runs = await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf!.id));
    expect(runs.map((r) => r.c).sort()).toEqual([c1!.id, c2!.id].sort());
    const events = await t.admin.select({ d: workflowEvents.detail }).from(workflowEvents).where(and(eq(workflowEvents.workflowId, wf!.id), eq(workflowEvents.kind, "enrolled")));
    expect(events).toEqual([{ d: "manual" }, { d: "manual" }]);
  });
});

describe("contact merge", () => {
  it("needs Edit and Delete contacts, both contacts in one account the person can open", async () => {
    const [a, b] = await t.admin
      .insert(contacts)
      .values([
        { agencyId: ids.agencyA, subAccountId: ids.subA1, firstName: "Dup", phone: "+919811111111" },
        { agencyId: ids.agencyA, subAccountId: ids.subA1, firstName: "Dup", email: "dup@example.com" },
      ])
      .returning({ id: contacts.id });
    const [elsewhere] = await t.admin.insert(contacts).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, firstName: "Dup" }).returning({ id: contacts.id });
    const merge = (user: string, keep: string, gone: string) => as(user, (tx) => tx.execute(sql`select app.merge_contacts(${keep}::uuid, ${gone}::uuid)`));
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.merge_contacts(${a!.id}::uuid, ${b!.id}::uuid)`)))).toBe("42501");
    expect(await pgError(merge(ids.ownerB, a!.id, b!.id))).toBe("42501");
    // Client users with the contacts module can edit but not delete contacts.
    expect(await pgError(merge(ids.clientUser, a!.id, b!.id))).toBe("42501");
    expect(await pgError(merge(ids.ownerA, a!.id, elsewhere!.id))).toBe("42501");
    expect(await pgError(merge(ids.clientAdmin, a!.id, a!.id))).toBe("22023");
    await merge(ids.clientAdmin, a!.id, b!.id);
    const left = await t.admin.select({ id: contacts.id, email: contacts.email }).from(contacts).where(eq(contacts.firstName, "Dup"));
    expect(left.sort((x, y) => x.id.localeCompare(y.id))).toEqual([{ id: a!.id, email: "dup@example.com" }, { id: elsewhere!.id, email: null }].sort((x, y) => x.id.localeCompare(y.id)));
    // The removal is audited with the person who merged.
    const audited = await t.admin.execute<{ actor: string | null; action: string }>(sql`select actor_user_id as actor, action from public.audit_log where entity_type = 'contacts' and entity_id = ${b!.id} and action = 'delete'`);
    expect(audited[0]).toMatchObject({ actor: ids.clientAdmin });
    const trig = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('authenticated', 'app.on_contact_change()', 'execute') as ok`);
    expect(trig[0]!.ok).toBe(false);
  });
});

describe("contact tasks", () => {
  it("need the contacts module and the contact in scope; the assignee is on the team; anon and other agencies see nothing", async () => {
    const { contactTasks } = await import("../src/schema");
    const [asha] = await t.admin.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.subAccountId, ids.subA1), eq(contacts.firstName, "Asha")));
    const [ravi] = await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.firstName, "Ravi"));
    const task = (by: string, extra: Partial<typeof contactTasks.$inferInsert> = {}) =>
      as(by, (tx) => tx.insert(contactTasks).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, contactId: asha!.id, title: "Call Asha", createdBy: by, ...extra }).returning({ id: contactTasks.id }));

    const [mine] = await task(ids.clientUser, { assignedUserId: ids.clientUser });
    // created_by must be the person adding it; the contact must be in the same client account.
    expect(await pgError(task(ids.clientUser, { createdBy: ids.clientAdmin }))).toBe("42501");
    expect(await pgError(task(ids.ownerA, { contactId: ravi!.id }))).toBe("23503");
    // Only people who can open the account can be given a task.
    expect(await pgError(task(ids.ownerA, { assignedUserId: ids.ownerB }))).toBe("23514");
    expect(await pgError(as(ids.clientUser, (tx) => tx.update(contactTasks).set({ assignedUserId: ids.ownerB }).where(eq(contactTasks.id, mine!.id))))).toBe("23514");
    // Agency staff (no membership row in the client account) can be assigned.
    await as(ids.clientAdmin, (tx) => tx.update(contactTasks).set({ assignedUserId: ids.ownerA }).where(eq(contactTasks.id, mine!.id)));

    // Done stamps who and when (not settable by hand), reopening clears it.
    await as(ids.clientUser, (tx) => tx.update(contactTasks).set({ status: "done", completedBy: ids.ownerA }).where(eq(contactTasks.id, mine!.id)));
    let [row] = await t.admin.select().from(contactTasks).where(eq(contactTasks.id, mine!.id));
    expect(row).toMatchObject({ status: "done", completedBy: ids.clientUser });
    await as(ids.clientUser, (tx) => tx.update(contactTasks).set({ status: "open" }).where(eq(contactTasks.id, mine!.id)));
    [row] = await t.admin.select().from(contactTasks).where(eq(contactTasks.id, mine!.id));
    expect(row).toMatchObject({ status: "open", completedBy: null, completedAt: null });

    expect(await as(ids.clientUser, (tx) => tx.select().from(contactTasks))).toHaveLength(1);
    expect(await as(ids.ownerB, (tx) => tx.select().from(contactTasks))).toHaveLength(0);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(contactTasks)))).toBe("42501");
    // Other agencies can't change or delete it (matches nothing).
    expect(await as(ids.ownerB, (tx) => tx.delete(contactTasks).where(eq(contactTasks.id, mine!.id)).returning())).toHaveLength(0);

    // Without the contacts module: nothing.
    await t.admin.update(subAccountMembers).set({ modules: [] }).where(eq(subAccountMembers.userId, ids.clientUser));
    expect(await as(ids.clientUser, (tx) => tx.select().from(contactTasks))).toHaveLength(0);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(eq(subAccountMembers.userId, ids.clientUser));

    // Audited.
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'contact_tasks' and entity_id = ${mine!.id}`);
    expect(audited[0]!.n).toBeGreaterThanOrEqual(3);

    // The automation step's function runs only on the server.
    for (const role of ["anon", "authenticated"]) {
      const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, 'app.workflow_create_task(uuid, text, text, timestamptz, uuid, boolean)', 'execute') as ok`);
      expect(r[0]!.ok).toBe(false);
    }
    const s = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('app_service', 'app.workflow_create_task(uuid, text, text, timestamptz, uuid, boolean)', 'execute') as ok`);
    expect(s[0]!.ok).toBe(true);
  });
});

describe("message snippets", () => {
  it("conversations.view reads them, conversations.send writes them (as the author); anon and other agencies see nothing", async () => {
    const { messageSnippets } = await import("../src/schema");
    const add = (by: string, extra: Partial<typeof messageSnippets.$inferInsert> = {}) =>
      as(by, (tx) => tx.insert(messageSnippets).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Prices", body: "Our prices…", createdBy: by, ...extra }).returning({ id: messageSnippets.id }));
    const [s] = await add(ids.clientAdmin);
    // The author must be the person adding it; clientUser has only the contacts module.
    expect(await pgError(add(ids.ownerA, { createdBy: ids.clientAdmin }))).toBe("42501");
    expect(await pgError(add(ids.clientUser))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.select().from(messageSnippets))).toHaveLength(0);
    expect(await as(ids.ownerA, (tx) => tx.select().from(messageSnippets))).toHaveLength(1);
    expect(await as(ids.ownerB, (tx) => tx.select().from(messageSnippets))).toHaveLength(0);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(messageSnippets)))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.delete(messageSnippets).where(eq(messageSnippets.id, s!.id)).returning())).toHaveLength(0);
    // The account and author can't be changed.
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(messageSnippets).set({ subAccountId: ids.subA2 }).where(eq(messageSnippets.id, s!.id))))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.update(messageSnippets).set({ body: "New prices" }).where(eq(messageSnippets.id, s!.id)));
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'message_snippets' and entity_id = ${s!.id}`);
    expect(audited[0]!.n).toBe(2);
    expect(await pgError(add(ids.ownerA, { name: " " }))).toBe("23514");
  });
});

describe("account time zones for the runners", () => {
  it("only the server reads client accounts' time zones (for {{right_now.*}})", async () => {
    const fn = "app.account_time_zones(uuid[])";
    for (const role of ["anon", "authenticated"]) {
      const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, ${fn}, 'execute') as ok`);
      expect(r[0]!.ok).toBe(false);
    }
    const s = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('app_service', ${fn}, 'execute') as ok`);
    expect(s[0]!.ok).toBe(true);
    const rows = await withService(t.admin, (tx) => tx.execute<{ id: string; timezone: string }>(sql`select * from app.account_time_zones(${`{${ids.subA1}}`}::uuid[])`));
    expect(rows).toEqual([{ id: ids.subA1, timezone: "Asia/Kolkata" }]);
  });
});

describe("business phone and address (Settings → Account; {{location.phone}} / {{location.address}})", () => {
  it("people who can change settings set them; the runners read them with app_service; pages get them only when they use them", async () => {
    const set = (userId: string, phone: string, address: string) => as(userId, (tx) => tx.execute(sql`select app.set_sub_account_business(${ids.subA1}::uuid, ${phone}, ${address})`));
    await set(ids.clientAdmin, " +91 98765 43210 ", "12 MG Road, Bengaluru");
    const [row] = await t.admin.select({ phone: subAccounts.businessPhone, address: subAccounts.businessAddress }).from(subAccounts).where(eq(subAccounts.id, ids.subA1));
    expect(row).toEqual({ phone: "+91 98765 43210", address: "12 MG Road, Bengaluru" });
    // Everyone in the account reads them with the account; only settings.edit changes them; other agencies can't.
    expect(await as(ids.clientUser, (tx) => tx.select({ phone: subAccounts.businessPhone }).from(subAccounts).where(eq(subAccounts.id, ids.subA1)))).toEqual([{ phone: "+91 98765 43210" }]);
    expect(await pgError(set(ids.clientUser, "1", "x"))).toBe("42501");
    expect(await pgError(set(ids.ownerB, "1", "x"))).toBe("42501");
    expect(await pgError(set(ids.clientAdmin, "1".repeat(41), "x"))).toBe("22023");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.set_sub_account_business(${ids.subA1}::uuid, '1', 'x')`)))).toBe("42501");
    // The runners' read is for the server only.
    const fn = "app.account_merge_details(uuid[])";
    for (const role of ["anon", "authenticated"]) {
      const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, ${fn}, 'execute') as ok`);
      expect(r[0]!.ok).toBe(false);
    }
    const details = await withService(t.admin, (tx) => tx.execute(sql`select * from app.account_merge_details(${`{${ids.subA1}}`}::uuid[])`));
    expect(details).toEqual([{ id: ids.subA1, timezone: "Asia/Kolkata", name: expect.any(String), business_phone: "+91 98765 43210", business_address: "12 MG Road, Bengaluru" }]);
    // A published page gets them only when it uses {{location.phone}} / {{location.address}}.
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const content = (text: string) => ({ sections: [{ id: "s1", type: "text", props: { text } }] });
    const [uses] = await t.admin.insert(pages).values({ ...base, title: "Contact us", slug: "contact-business", content: content("x"), publishedContent: content("Call {{location.phone}}"), publishedAt: new Date() }).returning();
    const [plainPage] = await t.admin.insert(pages).values({ ...base, title: "Plain", slug: "plain-business", content: content("x"), publishedContent: content("Hello"), publishedAt: new Date() }).returning();
    const values = async (id: string) => (await withAnon(t.admin, (tx) => tx.execute<{ v: { location: { phone: string | null; address: string | null } } | null }>(sql`select app.published_page_values(${id}::uuid) as v`)))[0]!.v;
    expect((await values(uses!.id))!.location).toEqual({ phone: "+91 98765 43210", address: null });
    expect((await values(plainPage!.id))!.location).toEqual({ phone: null, address: null });
    // Empty clears.
    await set(ids.clientAdmin, "", "");
    const [cleared] = await t.admin.select({ phone: subAccounts.businessPhone, address: subAccounts.businessAddress }).from(subAccounts).where(eq(subAccounts.id, ids.subA1));
    expect(cleared).toEqual({ phone: null, address: null });
    await t.admin.delete(pages).where(inArray(pages.id, [uses!.id, plainPage!.id]));
  });
});

describe("client billing details", () => {
  it("only the server reads and saves the billing details form; bad GSTIN, PAN or state are refused", async () => {
    for (const fn of ["app.billing_details_form(uuid)", "app.billing_details_submit(uuid, jsonb)"]) {
      for (const role of ["anon", "authenticated"]) {
        const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, ${fn}, 'execute') as ok`);
        expect(r[0]!.ok).toBe(false);
      }
      const s = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('app_service', ${fn}, 'execute') as ok`);
      expect(s[0]!.ok).toBe(true);
    }
    const { companies } = await import("../src/schema");
    const add = (v: Record<string, string>) => t.admin.insert(companies).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Gst Check", ...v });
    expect(await pgError(add({ gstin: "27ABCDE1234F1Z" }))).toBe("23514");
    expect(await pgError(add({ pan: "abcde1234f" }))).toBe("23514");
    expect(await pgError(add({ stateCode: "MH" }))).toBe("23514");
  });
});

describe("proposals, estimates, contracts and invoices", () => {
  it("payments users read them; payments.manage writes them; only drafts are deleted; the client's page is server-only", async () => {
    const { billingDocuments, billingSettings } = await import("../src/schema");
    for (const fn of [
      "app.document_public(uuid)",
      "app.document_respond(uuid, boolean, text, text, text, text)",
      "app.document_checkout(uuid)",
      "app.create_document_order(uuid, uuid, text, text, text)",
      "app.documents_email_due(integer)",
      "app.document_mark_emailed(uuid)",
      "app.invoice_emails_due(integer)",
      "app.invoice_mark_emailed(text, uuid)",
      "app.get_credit_note(uuid)",
      "app.create_document_subscription(uuid, uuid, text, text, text, text)",
    ]) {
      for (const role of ["anon", "authenticated"]) {
        const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, ${fn}, 'execute') as ok`);
        expect(r[0]!.ok).toBe(false);
      }
      const s = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('app_service', ${fn}, 'execute') as ok`);
      expect(s[0]!.ok).toBe(true);
    }
    for (const fn of ["app.take_document_number(uuid, uuid, text, text)", "app.billing_document_prepare()", "app.document_paid_invoice(uuid)", "app.on_document_order_paid()", "app.document_charge_invoice(uuid)", "app.order_subscription_document()"]) {
      const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('authenticated', ${fn}, 'execute') as ok`);
      expect(r[0]!.ok).toBe(false);
    }
    const row = { agencyId: ids.agencyA, subAccountId: ids.subA1, kind: "estimate", lines: [{ name: "Ads", qty: 1, unitPrice: 1000, rate: 18 }] as never };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(billingDocuments).values(row)))).toBe("42501"); // no payments module
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(billingDocuments).values(row)))).toBe("42501"); // another agency
    const [doc] = await as(ids.clientAdmin, (tx) => tx.insert(billingDocuments).values(row).returning());
    expect(doc).toMatchObject({ number: "EST-1", subtotal: 1000, total: 1180 });
    expect(await as(ids.ownerB, (tx) => tx.select().from(billingDocuments).where(eq(billingDocuments.id, doc!.id)))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(billingDocuments).where(eq(billingDocuments.id, doc!.id)))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(billingSettings).where(eq(billingSettings.subAccountId, ids.subA1)))).toEqual([]);
    // Bad lines and a changed kind are refused.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(billingDocuments).set({ lines: [{ name: "", qty: 1, unitPrice: 1, rate: 18 }] as never }).where(eq(billingDocuments.id, doc!.id))))).toBe("22023");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(billingDocuments).set({ kind: "invoice" }).where(eq(billingDocuments.id, doc!.id))))).toBe("22023");
    // Sent documents aren't deleted (voided instead); accepted ones can't be changed.
    await as(ids.clientAdmin, (tx) => tx.update(billingDocuments).set({ status: "accepted" }).where(eq(billingDocuments.id, doc!.id)));
    await as(ids.clientAdmin, (tx) => tx.delete(billingDocuments).where(eq(billingDocuments.id, doc!.id)));
    expect(await t.admin.select({ id: billingDocuments.id }).from(billingDocuments).where(eq(billingDocuments.id, doc!.id))).toHaveLength(1);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(billingDocuments).set({ terms: "changed" }).where(eq(billingDocuments.id, doc!.id))))).toBe("55000");
    await t.admin.delete(billingDocuments).where(eq(billingDocuments.id, doc!.id));
  });
});

describe("payments.manage without settings.edit (a sales closer)", () => {
  it("writes products and documents, not document settings, gateways or plan-selling products; other agencies see nothing", async () => {
    const { billingDocuments, billingSettings, paymentAccounts, products } = await import("../src/schema");
    for (const [fn, roles] of [
      ["app.document_snapshot(uuid)", ["app_service"]],
      ["app.document_email_file(uuid, uuid, jsonb)", ["app_service"]],
      ["app.connected_gateways(uuid)", ["authenticated"]],
    ] as const)
      for (const role of ["anon", "authenticated", "app_service"]) {
        const [r] = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, ${fn}, 'execute') as ok`);
        expect([fn, role, r!.ok]).toEqual([fn, role, (roles as readonly string[]).includes(role)]);
      }

    const closer = await t.createUser("sales-closer@example.com");
    await t.admin.insert(subAccountMembers).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, userId: closer, role: "user", modules: ["payments"] });
    await t.admin.execute(sql`insert into membership_overrides (membership_id, permission_key, effect)
      select id, 'payments.manage', 'allow' from memberships where user_id = ${closer} on conflict (membership_id, permission_key) do update set effect = 'allow'`);
    const can = await as(closer, (tx) => tx.execute<{ m: boolean; s: boolean }>(sql`select app.can(${ids.subA1}::uuid, 'payments.manage') as m, app.can(${ids.subA1}::uuid, 'settings.edit') as s`));
    expect(can[0]).toEqual({ m: true, s: false });

    const place = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const product = { ...place, name: "Closer product", amount: 1000, currency: "INR", provider: "razorpay" as const };
    const [p] = await as(closer, (tx) => tx.insert(products).values(product).returning());
    expect(await as(closer, (tx) => tx.update(products).set({ name: "Renamed" }).where(eq(products.id, p!.id)).returning())).toHaveLength(1);
    expect(await as(closer, (tx) => tx.delete(products).where(eq(products.id, p!.id)).returning())).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(products).values(product)))).toBe("42501");
    const [doc] = await as(closer, (tx) => tx.insert(billingDocuments).values({ ...place, kind: "proposal", lines: [] as never }).returning());
    expect(doc!.number).toBeTruthy();

    await as(ids.clientAdmin, (tx) => tx.insert(billingSettings).values({ ...place, upiId: "asr@upi" }).onConflictDoUpdate({ target: billingSettings.subAccountId, set: { upiId: "asr@upi" } }));
    expect(await as(closer, (tx) => tx.update(billingSettings).set({ upiId: "closer@upi" }).where(eq(billingSettings.subAccountId, ids.subA1)).returning())).toEqual([]);
    expect(await pgError(as(closer, (tx) => tx.insert(billingSettings).values({ ...place, upiId: "closer@upi" }).onConflictDoUpdate({ target: billingSettings.subAccountId, set: { upiId: "closer@upi" } })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(billingSettings).set({ signatureImageUrl: "javascript:alert(1)" }).where(eq(billingSettings.subAccountId, ids.subA1))))).toBe("23514");
    expect(await as(closer, (tx) => tx.select({ provider: paymentAccounts.provider }).from(paymentAccounts))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.execute(sql`select * from app.connected_gateways(${ids.subA1}::uuid)`))).toHaveLength(0);

    await t.admin.delete(billingDocuments).where(eq(billingDocuments.id, doc!.id));
    await t.admin.delete(products).where(eq(products.id, p!.id));
    await t.admin.delete(subAccountMembers).where(eq(subAccountMembers.userId, closer));
  });

  it("a document's deal is one of its own account, and a deleted deal leaves it", async () => {
    const { billingDocuments } = await import("../src/schema");
    const [deal] = await t.admin.select().from(opportunities).where(eq(opportunities.subAccountId, ids.subA1)).limit(1);
    const [copy] = await t.admin.insert(opportunities).values({ agencyId: deal!.agencyId, subAccountId: deal!.subAccountId, pipelineId: deal!.pipelineId, stageId: deal!.stageId, contactId: deal!.contactId, title: "Temp" }).returning();
    const row = { kind: "estimate", lines: [] as never, dealId: copy!.id };
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(billingDocuments).values({ ...row, agencyId: ids.agencyB, subAccountId: ids.subB1 })))).toBe("23503");
    const [doc] = await as(ids.clientAdmin, (tx) => tx.insert(billingDocuments).values({ ...row, agencyId: ids.agencyA, subAccountId: ids.subA1 }).returning());
    await as(ids.clientAdmin, (tx) => tx.update(billingDocuments).set({ status: "accepted" }).where(eq(billingDocuments.id, doc!.id)));
    await t.admin.delete(opportunities).where(eq(opportunities.id, copy!.id));
    const [left] = await t.admin.select().from(billingDocuments).where(eq(billingDocuments.id, doc!.id));
    expect(left).toMatchObject({ dealId: null, status: "accepted" });
    await t.admin.delete(billingDocuments).where(eq(billingDocuments.id, doc!.id));
  });
});

describe("invoice payments in parts", () => {
  it("payments users read them; payments.manage records and removes the team's own; online ones only come from the database", async () => {
    const { billingDocuments, billingDocumentPayments } = await import("../src/schema");
    for (const fn of ["app.document_paid_so_far(uuid)", "app.billing_document_payment_check()", "app.billing_document_payments_sync()", "app.billing_document_schedule_check()"]) {
      const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('authenticated', ${fn}, 'execute') as ok`);
      expect(r[0]!.ok).toBe(false);
    }
    const [inv] = await as(ids.clientAdmin, (tx) =>
      tx.insert(billingDocuments).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, kind: "invoice", status: "sent", lines: [{ name: "Ads", qty: 1, unitPrice: 10000, rate: 18 }] as never }).returning(),
    );
    const pay = { agencyId: ids.agencyA, subAccountId: ids.subA1, documentId: inv!.id, amount: 5000, method: "bank" };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(billingDocumentPayments).values(pay)))).toBe("42501"); // no payments module
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(billingDocumentPayments).values(pay)))).toBe("42501"); // another agency
    // Online payments (Razorpay, or with an order) are added only by the database.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingDocumentPayments).values({ ...pay, method: "razorpay" })))).toBe("42501");
    const [row] = await as(ids.clientAdmin, (tx) => tx.insert(billingDocumentPayments).values(pay).returning());
    expect(await as(ids.ownerB, (tx) => tx.select().from(billingDocumentPayments).where(eq(billingDocumentPayments.id, row!.id)))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(billingDocumentPayments).where(eq(billingDocumentPayments.id, row!.id)))).toEqual([]);
    // No edits: remove and record again. More than what's left is refused.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(billingDocumentPayments).set({ amount: 1 }).where(eq(billingDocumentPayments.id, row!.id))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingDocumentPayments).values({ ...pay, amount: 7000 })))).toBe("P0001");
    await as(ids.ownerB, (tx) => tx.delete(billingDocumentPayments).where(eq(billingDocumentPayments.id, row!.id)));
    expect(await t.admin.select({ id: billingDocumentPayments.id }).from(billingDocumentPayments).where(eq(billingDocumentPayments.id, row!.id))).toHaveLength(1);
    await as(ids.clientAdmin, (tx) => tx.insert(billingDocumentPayments).values({ ...pay, amount: 6800 }));
    const [paid] = await t.admin.select().from(billingDocuments).where(eq(billingDocuments.id, inv!.id));
    expect(paid).toMatchObject({ status: "paid", paidAmount: 11800, paymentMethod: "bank" });
    await t.admin.delete(billingDocuments).where(eq(billingDocuments.id, inv!.id));
  });
});

describe("document signers and countersigning", () => {
  it("payments users read signers; payments.manage adds and removes them until someone signs; only the server signs for them", async () => {
    const { billingDocuments, billingDocumentSigners, contacts } = await import("../src/schema");
    for (const fn of ["app.document_signer_public(uuid)", "app.document_signer_respond(uuid, boolean, text, text, text, text)", "app.document_complete_signing(uuid)", "app.document_signing(public.billing_documents)", "app.document_json(public.billing_documents, text)"]) {
      for (const role of ["anon", "authenticated"]) {
        const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, ${fn}, 'execute') as ok`);
        expect(r[0]!.ok).toBe(false);
      }
    }
    for (const fn of ["app.document_signer_public(uuid)", "app.document_signer_respond(uuid, boolean, text, text, text, text)"]) {
      const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('app_service', ${fn}, 'execute') as ok`);
      expect(r[0]!.ok).toBe(true);
    }
    const [asha] = await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.firstName, "Asha"));
    const [ravi] = await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.firstName, "Ravi")); // another account's contact
    const [doc] = await as(ids.clientAdmin, (tx) =>
      tx.insert(billingDocuments).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, kind: "contract", status: "sent", body: "We agree.", requiresSignature: true, countersign: true }).returning(),
    );
    const row = { agencyId: ids.agencyA, subAccountId: ids.subA1, documentId: doc!.id, contactId: asha!.id, name: "Asha" };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(billingDocumentSigners).values(row)))).toBe("42501"); // no payments module
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(billingDocumentSigners).values(row)))).toBe("42501"); // another agency
    // Nobody signed in writes a signature on a signer, nor ties one to another account's contact or document.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingDocumentSigners).values({ ...row, signedAt: new Date(), signerName: "Asha", signature: "signature:v1:M1,1L2,2" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingDocumentSigners).values({ ...row, contactId: ravi!.id })))).toBe("23503");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(billingDocumentSigners).values({ ...row, subAccountId: ids.subA2 })))).toBe("23503");
    const [signer] = await as(ids.clientAdmin, (tx) => tx.insert(billingDocumentSigners).values(row).returning());
    expect(await as(ids.ownerB, (tx) => tx.select().from(billingDocumentSigners).where(eq(billingDocumentSigners.id, signer!.id)))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(billingDocumentSigners).where(eq(billingDocumentSigners.id, signer!.id)))).toEqual([]);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(billingDocumentSigners).where(eq(billingDocumentSigners.id, signer!.id)))).toHaveLength(1);
    // No edits by hand: signing goes through the server's functions.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(billingDocumentSigners).set({ signedAt: new Date() }).where(eq(billingDocumentSigners.id, signer!.id))))).toBe("42501");

    // Countersigning: payments.manage only, in the account, with a real signature.
    const SIG = "signature:v1:M10,10L50,40";
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(sql`select app.document_countersign(${ids.subA1}, ${doc!.id}, 'Me', ${SIG})`)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.document_countersign(${ids.subA1}, ${doc!.id}, 'Me', ${SIG})`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.document_countersign(${ids.subA1}, ${doc!.id}, 'Me', 'not a signature')`)))).toBe("22023");
    const [cs] = await as(ids.clientAdmin, (tx) => tx.execute<{ s: string }>(sql`select app.document_countersign(${ids.subA1}, ${doc!.id}, 'Admin', ${SIG}) as s`));
    expect(cs!.s).toBe("waiting");

    // Someone has signed: signers stay, and the document's text and lines can't change.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingDocumentSigners).values({ ...row, contactId: null, name: "Late" })))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.delete(billingDocumentSigners).where(eq(billingDocumentSigners.id, signer!.id)));
    expect(await t.admin.select({ id: billingDocumentSigners.id }).from(billingDocumentSigners).where(eq(billingDocumentSigners.id, signer!.id))).toHaveLength(1);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(billingDocuments).set({ body: "Changed." }).where(eq(billingDocuments.id, doc!.id))))).toBe("55000");

    // The server signs for Asha; the document turns signed once the client has too.
    const [r1] = await withService(t.admin, (tx) => tx.execute<{ s: string }>(sql`select app.document_signer_respond(${signer!.id}, true, 'Asha S', ${SIG}, null, null) as s`));
    expect(r1!.s).toBe("waiting");
    const [r2] = await withService(t.admin, (tx) => tx.execute<{ s: string }>(sql`select app.document_respond(${doc!.id}, true, 'Client', ${SIG}, null, null, null) as s`));
    expect(r2!.s).toBe("signed");
    const audit = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'billing_document_signers' and entity_id = ${signer!.id}`);
    expect(audit[0]!.n).toBeGreaterThanOrEqual(2);
    await t.admin.delete(billingDocuments).where(eq(billingDocuments.id, doc!.id));
    expect(await t.admin.select({ id: billingDocumentSigners.id }).from(billingDocumentSigners).where(eq(billingDocumentSigners.id, signer!.id))).toEqual([]);
  });
});

describe("invoice payment reminders", () => {
  it("payments users read them; nobody writes them but the server", async () => {
    const { billingDocuments, billingDocumentReminders } = await import("../src/schema");
    const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('authenticated', 'app.document_reminder_target(public.billing_documents)', 'execute') as ok`);
    expect(r[0]!.ok).toBe(false);
    const [inv] = await as(ids.clientAdmin, (tx) =>
      tx.insert(billingDocuments).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, kind: "invoice", status: "sent", lines: [{ name: "Ads", qty: 1, unitPrice: 10000, rate: 18 }] as never }).returning(),
    );
    const row = { agencyId: ids.agencyA, subAccountId: ids.subA1, documentId: inv!.id, dueDate: "2027-01-10", offsetDays: 0, amount: 11800 };
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingDocumentReminders).values(row)))).toBe("42501");
    const [sent] = await t.admin.insert(billingDocumentReminders).values(row).returning();
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(billingDocumentReminders).where(eq(billingDocumentReminders.id, sent!.id)))).toHaveLength(1);
    expect(await as(ids.clientUser, (tx) => tx.select().from(billingDocumentReminders).where(eq(billingDocumentReminders.id, sent!.id)))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(billingDocumentReminders).where(eq(billingDocumentReminders.id, sent!.id)))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(billingDocumentReminders).where(eq(billingDocumentReminders.id, sent!.id))))).toBe("42501");
    await t.admin.delete(billingDocuments).where(eq(billingDocuments.id, inv!.id));
  });
});

describe("reminders to sign", () => {
  it("payments users read them; nobody writes them but the tick", async () => {
    const { billingDocuments, billingDocumentSignReminders } = await import("../src/schema");
    for (const fn of ["app.document_sign_reminders_due(int)", "app.document_sign_reminder_claim(uuid, uuid, timestamptz, int)"]) {
      for (const role of ["anon", "authenticated"]) {
        const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, ${fn}, 'execute') as ok`);
        expect(r[0]!.ok).toBe(false);
      }
      const s = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('app_service', ${fn}, 'execute') as ok`);
      expect(s[0]!.ok).toBe(true);
    }
    const [doc] = await as(ids.clientAdmin, (tx) =>
      tx.insert(billingDocuments).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, kind: "contract", status: "sent", body: "We agree.", requiresSignature: true, sentAt: new Date() }).returning(),
    );
    const row = { agencyId: ids.agencyA, subAccountId: ids.subA1, documentId: doc!.id, round: doc!.sentAt!, n: 1 };
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingDocumentSignReminders).values(row)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(billingDocumentSignReminders).values({ ...row, subAccountId: ids.subA2 })))).toBe("42501");
    // The tick claims it once; a second claim of the same reminder does nothing.
    const [{ round }] = (await t.admin.execute<{ round: string }>(sql`select sent_at::text as round from public.billing_documents where id = ${doc!.id}`)) as unknown as [{ round: string }];
    const claim = () => withService(t.admin, (tx) => tx.execute<{ ok: boolean }>(sql`select app.document_sign_reminder_claim(${doc!.id}, null, ${round}::timestamptz, 1) as ok`));
    expect((await claim())[0]!.ok).toBe(true);
    expect((await claim())[0]!.ok).toBe(false);
    const [sent] = await t.admin.select().from(billingDocumentSignReminders).where(eq(billingDocumentSignReminders.documentId, doc!.id));
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(billingDocumentSignReminders).where(eq(billingDocumentSignReminders.id, sent!.id)))).toHaveLength(1);
    expect(await as(ids.clientUser, (tx) => tx.select().from(billingDocumentSignReminders).where(eq(billingDocumentSignReminders.id, sent!.id)))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(billingDocumentSignReminders).where(eq(billingDocumentSignReminders.id, sent!.id)))).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(billingDocumentSignReminders).set({ n: 2 }).where(eq(billingDocumentSignReminders.id, sent!.id))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(billingDocumentSignReminders).where(eq(billingDocumentSignReminders.id, sent!.id))))).toBe("42501");
    const audit = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'billing_document_sign_reminders' and entity_id = ${sent!.id}`);
    expect(audit[0]!.n).toBe(1);
    await t.admin.delete(billingDocuments).where(eq(billingDocuments.id, doc!.id));
    expect(await t.admin.select().from(billingDocumentSignReminders).where(eq(billingDocumentSignReminders.id, sent!.id))).toEqual([]);
  });
});

describe("document fields for the client", () => {
  it("only the server saves answers; definitions are checked; answered documents keep theirs", async () => {
    const { billingDocuments, billingDocumentTemplates } = await import("../src/schema");
    for (const role of ["anon", "authenticated"]) {
      const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, 'app.document_fill(uuid, jsonb)', 'execute') as ok`);
      expect(r[0]!.ok).toBe(false);
    }
    const s = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('app_service', 'app.document_fill(uuid, jsonb)', 'execute') as ok`);
    expect(s[0]!.ok).toBe(true);
    const fields = [{ id: "a1", label: "Company name", type: "text", required: true }];
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1, kind: "contract", status: "sent", body: "We agree.", requiresSignature: true };
    // Bad definitions: an unknown type, a repeated id, a missing label.
    for (const bad of [[{ ...fields[0], type: "file" }], [fields[0], { ...fields[0], label: "Again" }], [{ ...fields[0], label: "" }]]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingDocuments).values({ ...base, fields: bad as never })))).toBe("23514");
    }
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingDocumentTemplates).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, kind: "contract", name: "Fields RLS", fields: [{ ...fields[0], type: "file" }] as never })))).toBe("23514");
    const [doc] = await as(ids.clientAdmin, (tx) => tx.insert(billingDocuments).values({ ...base, fields: fields as never }).returning());
    // The server saves the client's answer (required checked); then the fields are locked once the client has answered.
    expect(await pgError(withService(t.admin, (tx) => tx.execute(sql`select app.document_fill(${doc!.id}, '{}'::jsonb)`)))).toBe("22023");
    await withService(t.admin, (tx) => tx.execute(sql`select app.document_fill(${doc!.id}, '{"a1": " Kumar Traders "}'::jsonb)`));
    await withService(t.admin, (tx) => tx.execute(sql`select app.document_respond(${doc!.id}, true, 'Client', 'signature:v1:M10,10L50,40', null, null, null)`));
    const [saved] = await t.admin.select({ fieldValues: billingDocuments.fieldValues, status: billingDocuments.status }).from(billingDocuments).where(eq(billingDocuments.id, doc!.id));
    expect(saved).toEqual({ fieldValues: { a1: "Kumar Traders" }, status: "signed" });
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(billingDocuments).set({ fieldValues: { a1: "Changed" } }).where(eq(billingDocuments.id, doc!.id))))).toBe("55000");
    expect(await pgError(withService(t.admin, (tx) => tx.execute(sql`select app.document_fill(${doc!.id}, '{"a1": "Again"}'::jsonb)`)))).toBe("55000");
    expect(await as(ids.ownerB, (tx) => tx.select({ id: billingDocuments.id }).from(billingDocuments).where(eq(billingDocuments.id, doc!.id)))).toEqual([]);
    await t.admin.delete(billingDocuments).where(eq(billingDocuments.id, doc!.id));
  });
});

describe("document templates", () => {
  it("payments users read them; payments.manage writes them; other agencies see nothing; schedules are checked", async () => {
    const { billingDocumentTemplates } = await import("../src/schema");
    const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('authenticated', 'app.billing_document_template_check()', 'execute') as ok`);
    expect(r[0]!.ok).toBe(false);
    const tpl = { agencyId: ids.agencyA, subAccountId: ids.subA1, kind: "invoice", name: "Monthly retainer", lines: [{ name: "Ads", qty: 1, unitPrice: 10000, rate: 18 }] as never };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(billingDocumentTemplates).values(tpl)))).toBe("42501"); // no payments module
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(billingDocumentTemplates).values(tpl)))).toBe("42501"); // another agency
    const [row] = await as(ids.clientAdmin, (tx) => tx.insert(billingDocumentTemplates).values(tpl).returning());
    expect(row!.createdBy).toBe(ids.clientAdmin);
    expect(await as(ids.clientUser, (tx) => tx.select().from(billingDocumentTemplates).where(eq(billingDocumentTemplates.id, row!.id)))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(billingDocumentTemplates).where(eq(billingDocumentTemplates.id, row!.id)))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.update(billingDocumentTemplates).set({ name: "Hacked" }).where(eq(billingDocumentTemplates.id, row!.id)).returning())).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.delete(billingDocumentTemplates).where(eq(billingDocumentTemplates.id, row!.id)).returning())).toEqual([]);
    // Names are unique per account (any case); schedules add up to 100% with their days in order; only invoices have one.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingDocumentTemplates).values({ ...tpl, name: "MONTHLY RETAINER" })))).toBe("23505");
    const bad = [{ percent: 50, days: 30 }, { percent: 40, days: 0 }];
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingDocumentTemplates).values({ ...tpl, name: "Bad", paymentSchedule: bad })))).toBe("22023");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingDocumentTemplates).values({ ...tpl, kind: "proposal", name: "Bad 2", paymentSchedule: [{ percent: 50, days: 0 }, { percent: 50, days: 30 }] })))).toBe("23514");
    await as(ids.clientAdmin, (tx) => tx.update(billingDocumentTemplates).set({ paymentSchedule: [{ percent: 30, days: 0 }, { percent: 70, days: 30 }] }).where(eq(billingDocumentTemplates.id, row!.id)));
    await as(ids.clientAdmin, (tx) => tx.delete(billingDocumentTemplates).where(eq(billingDocumentTemplates.id, row!.id)));
    expect(await t.admin.select().from(billingDocumentTemplates).where(eq(billingDocumentTemplates.id, row!.id))).toEqual([]);
  });
});

describe("recurring invoices", () => {
  it("payments users read them; payments.manage writes them; only the tick makes invoices or writes the count", async () => {
    const { billingDocumentTemplates, billingRecurringInvoices } = await import("../src/schema");
    for (const fn of ["app.recurring_invoices_due(int)", "app.recurring_invoice_issue(uuid, date, jsonb)", "app.recurring_invoice_failed(uuid, date, text)"]) {
      for (const role of ["anon", "authenticated"]) {
        const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, ${fn}, 'execute') as ok`);
        expect(r[0]!.ok).toBe(false);
      }
      const s = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('app_service', ${fn}, 'execute') as ok`);
      expect(s[0]!.ok).toBe(true);
    }
    const [tpl] = await as(ids.clientAdmin, (tx) =>
      tx.insert(billingDocumentTemplates).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, kind: "invoice", name: "Recurring RLS", lines: [{ name: "Ads", qty: 1, unitPrice: 10000, rate: 18 }] as never }).returning(),
    );
    const [c] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, firstName: "Recurring" }).returning({ id: contacts.id }));
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    const rec = { agencyId: ids.agencyA, subAccountId: ids.subA1, templateId: tpl!.id, contactId: c!.id, startOn: today, nextOn: today };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(billingRecurringInvoices).values(rec)))).toBe("42501"); // no payments module
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(billingRecurringInvoices).values(rec)))).toBe("42501"); // another agency
    // A new one starts at its first date with nothing made, whatever is sent.
    const [row] = await as(ids.clientAdmin, (tx) => tx.insert(billingRecurringInvoices).values({ ...rec, count: 7, nextOn: "2030-01-01" }).returning());
    expect(row).toMatchObject({ count: 0, nextOn: today, createdBy: ids.clientAdmin, status: "active" });
    expect(await as(ids.clientUser, (tx) => tx.select().from(billingRecurringInvoices).where(eq(billingRecurringInvoices.id, row!.id)))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(billingRecurringInvoices).where(eq(billingRecurringInvoices.id, row!.id)))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.delete(billingRecurringInvoices).where(eq(billingRecurringInvoices.id, row!.id)).returning())).toEqual([]);
    // The team changes the schedule, not the count or the last invoice.
    await as(ids.clientAdmin, (tx) => tx.update(billingRecurringInvoices).set({ every: 3, status: "paused" }).where(eq(billingRecurringInvoices.id, row!.id)));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(billingRecurringInvoices).set({ count: 5 }).where(eq(billingRecurringInvoices.id, row!.id))))).toBe("42501");
    // Only invoice templates; a template in use can't be removed; past first dates are refused.
    const [prop] = await as(ids.clientAdmin, (tx) => tx.insert(billingDocumentTemplates).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, kind: "proposal", name: "Recurring RLS proposal" }).returning());
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingRecurringInvoices).values({ ...rec, templateId: prop!.id })))).toBe("22023");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(billingDocumentTemplates).where(eq(billingDocumentTemplates.id, tpl!.id))))).toBe("23503");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(billingRecurringInvoices).values({ ...rec, startOn: "2020-01-01" })))).toBe("22023");
    await as(ids.clientAdmin, (tx) => tx.delete(billingRecurringInvoices).where(eq(billingRecurringInvoices.id, row!.id)));
    expect(await t.admin.select().from(billingRecurringInvoices).where(eq(billingRecurringInvoices.id, row!.id))).toEqual([]);
  });
});

describe("contact Do not disturb", () => {
  it("only the server can ask whether a message is blocked; the STOP trigger isn't callable; bad channels are refused", async () => {
    for (const role of ["anon", "authenticated"]) {
      const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, 'app.message_dnd(uuid)', 'execute') as ok`);
      expect(r[0]!.ok).toBe(false);
      const trig = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, 'app.messages_dnd_keywords()', 'execute') as ok`);
      expect(trig[0]!.ok).toBe(false);
    }
    const s = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('app_service', 'app.message_dnd(uuid)', 'execute') as ok`);
    expect(s[0]!.ok).toBe(true);
    const [c] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, firstName: "Dnd" }).returning({ id: contacts.id }));
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(contacts).set({ dndChannels: ["sms"] }).where(eq(contacts.id, c!.id))))).toBe("23514");
    await as(ids.ownerA, (tx) => tx.update(contacts).set({ dndChannels: ["email", "whatsapp"] }).where(eq(contacts.id, c!.id)));
    // Another agency can't change it.
    await as(ids.ownerB, (tx) => tx.update(contacts).set({ dndChannels: [] }).where(eq(contacts.id, c!.id)));
    const [row] = await t.admin.select({ d: contacts.dndChannels }).from(contacts).where(eq(contacts.id, c!.id));
    expect(row!.d).toEqual(["email", "whatsapp"]);
  });
});

describe("scheduled messages (send later)", () => {
  it("only the server claims due messages; cancelling is a checked function; people can't change message rows", async () => {
    for (const role of ["anon", "authenticated"]) {
      const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, 'app.messages_scheduled_due(int)', 'execute') as ok`);
      expect(r[0]!.ok).toBe(false);
    }
    const s = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('app_service', 'app.messages_scheduled_due(int)', 'execute') as ok`);
    expect(s[0]!.ok).toBe(true);
    const anonCancel = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('anon', 'app.cancel_scheduled_message(uuid)', 'execute') as ok`);
    expect(anonCancel[0]!.ok).toBe(false);
    const upd = await t.admin.execute<{ ok: boolean }>(sql`select has_table_privilege('authenticated', 'public.messages', 'update') as ok`);
    expect(upd[0]!.ok).toBe(false);
    // Another agency's owner can't cancel a message they can't see.
    const { conversations, messages } = await import("../src/schema");
    const [c] = await as(ids.ownerA, (tx) => tx.insert(contacts).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, firstName: "Sched" }).returning({ id: contacts.id }));
    const [conv] = await as(ids.ownerA, (tx) => tx.insert(conversations).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, contactId: c!.id }).returning({ id: conversations.id }));
    const [m] = await as(ids.ownerA, (tx) =>
      tx.insert(messages).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, conversationId: conv!.id, direction: "outbound", channel: "email", body: "later", status: "scheduled", scheduledFor: new Date(Date.now() + 3_600_000), sentBy: ids.ownerA }).returning({ id: messages.id }),
    );
    const other = await as(ids.ownerB, (tx) => tx.execute<{ ok: boolean }>(sql`select app.cancel_scheduled_message(${m!.id}::uuid) as ok`));
    expect(other[0]!.ok).toBe(false);
    const mine = await as(ids.ownerA, (tx) => tx.execute<{ ok: boolean }>(sql`select app.cancel_scheduled_message(${m!.id}::uuid) as ok`));
    expect(mine[0]!.ok).toBe(true);
  });
});

describe("incoming WhatsApp files", () => {
  it("only the server marks, claims and saves incoming files; people can't set pending_media", async () => {
    for (const fn of ["app.set_inbound_media(uuid, text, jsonb)", "app.inbound_media_due(int)", "app.set_inbound_media_files(uuid, jsonb, text)"]) {
      for (const role of ["anon", "authenticated"]) {
        const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, ${fn}, 'execute') as ok`);
        expect(r[0]!.ok, `${role} ${fn}`).toBe(false);
      }
      const s = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('app_service', ${fn}, 'execute') as ok`);
      expect(s[0]!.ok, fn).toBe(true);
    }
    const upd = await t.admin.execute<{ ok: boolean }>(sql`select has_table_privilege('authenticated', 'public.messages', 'update') as ok`);
    expect(upd[0]!.ok).toBe(false);
  });
});

describe("companies", () => {
  it("contacts module to see; contacts.create / edit / delete to change; contacts link only within the account; anon and other agencies see nothing", async () => {
    const { companies } = await import("../src/schema");
    const add = (by: string, name: string, sub = ids.subA1) =>
      as(by, (tx) => tx.insert(companies).values({ agencyId: ids.agencyA, subAccountId: sub, name }).returning({ id: companies.id }));
    const [co] = await add(ids.clientUser, "Rls Co");
    // The owner defaults to the person adding it.
    const [made] = await t.admin.select().from(companies).where(eq(companies.id, co!.id));
    expect(made!.ownerUserId).toBe(ids.clientUser);
    // A name of only spaces, or a second company of the same name, is refused.
    expect(await pgError(add(ids.clientUser, "   "))).toBe("23514");
    expect(await pgError(add(ids.clientUser, " rls co "))).toBe("23505");

    await as(ids.clientUser, (tx) => tx.update(companies).set({ industry: "Retail" }).where(eq(companies.id, co!.id)));
    // clientUser can't delete (contacts.delete is sensitive): matches nothing.
    expect(await as(ids.clientUser, (tx) => tx.delete(companies).where(eq(companies.id, co!.id)).returning())).toHaveLength(0);

    // A contact can only point at a company in its own account.
    const [asha] = await t.admin.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.subAccountId, ids.subA1), eq(contacts.firstName, "Asha")));
    const [ravi] = await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.firstName, "Ravi"));
    await as(ids.clientUser, (tx) => tx.update(contacts).set({ companyId: co!.id }).where(eq(contacts.id, asha!.id)));
    expect((await t.admin.select({ n: contacts.companyName }).from(contacts).where(eq(contacts.id, asha!.id)))[0]!.n).toBe("Rls Co");
    expect(await pgError(t.admin.update(contacts).set({ companyId: co!.id }).where(eq(contacts.id, ravi!.id)))).toBe("23503");

    expect(await as(ids.clientUser, (tx) => tx.select().from(companies))).toHaveLength(1);
    expect(await as(ids.ownerB, (tx) => tx.select().from(companies))).toHaveLength(0);
    expect(await as(ids.ownerB, (tx) => tx.update(companies).set({ name: "Hijack" }).where(eq(companies.id, co!.id)).returning())).toHaveLength(0);
    expect(await pgError(add(ids.ownerB, "Sneaky"))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(companies)))).toBe("42501");

    // Without the contacts module: nothing, and no adding.
    await t.admin.update(subAccountMembers).set({ modules: [] }).where(eq(subAccountMembers.userId, ids.clientUser));
    expect(await as(ids.clientUser, (tx) => tx.select().from(companies))).toHaveLength(0);
    expect(await pgError(add(ids.clientUser, "No module"))).toBe("42501");
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(eq(subAccountMembers.userId, ids.clientUser));

    // An admin deletes it; the contact stays with the name.
    await as(ids.clientAdmin, (tx) => tx.delete(companies).where(eq(companies.id, co!.id)));
    expect((await t.admin.select({ id: contacts.companyId, n: contacts.companyName }).from(contacts).where(eq(contacts.id, asha!.id)))[0]).toEqual({ id: null, n: "Rls Co" });
    await t.admin.update(contacts).set({ companyName: null }).where(eq(contacts.id, asha!.id));

    // Audited.
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'companies' and entity_id = ${co!.id}`);
    expect(audited[0]!.n).toBeGreaterThanOrEqual(3);
    // The sync triggers run only as triggers.
    for (const fn of ["app.contact_company_sync()", "app.company_contacts_sync()"]) {
      const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('authenticated', ${fn}, 'execute') as ok`);
      expect(r[0]!.ok).toBe(false);
    }
  });
});

describe("custom objects", () => {
  it("admins define objects; records and contact links follow the contacts permissions, within the account; anon and other agencies see nothing", async () => {
    const { customObjects, customObjectRecords, customObjectRecordContacts } = await import("../src/schema");
    const addObject = (by: string, name: string, key: string, sub = ids.subA1) =>
      as(by, (tx) => tx.insert(customObjects).values({ agencyId: ids.agencyA, subAccountId: sub, key, name, pluralName: `${name}s` }).returning({ id: customObjects.id }));
    // Only admins define objects.
    expect(await pgError(addObject(ids.clientUser, "Vehicle", "vehicle"))).toBe("42501");
    const [obj] = await addObject(ids.clientAdmin, "Vehicle", "vehicle");
    expect(await pgError(addObject(ids.clientAdmin, "Bad key", "Bad Key"))).toBe("23514");
    expect(await as(ids.clientUser, (tx) => tx.update(customObjects).set({ name: "Car" }).where(eq(customObjects.id, obj!.id)).returning())).toHaveLength(0);
    expect(await as(ids.clientUser, (tx) => tx.select().from(customObjects))).toHaveLength(1);

    // Team members add and edit records (owner defaults to them) but can't delete.
    const addRecord = (by: string, name: string, objectId = obj!.id, sub = ids.subA1) =>
      as(by, (tx) => tx.insert(customObjectRecords).values({ agencyId: ids.agencyA, subAccountId: sub, objectId, name }).returning({ id: customObjectRecords.id }));
    const [rec] = await addRecord(ids.clientUser, "KA-01-1234");
    expect((await t.admin.select().from(customObjectRecords).where(eq(customObjectRecords.id, rec!.id)))[0]!.ownerUserId).toBe(ids.clientUser);
    await as(ids.clientUser, (tx) => tx.update(customObjectRecords).set({ values: { colour: "red" } }).where(eq(customObjectRecords.id, rec!.id)));
    expect(await as(ids.clientUser, (tx) => tx.delete(customObjectRecords).where(eq(customObjectRecords.id, rec!.id)).returning())).toHaveLength(0);
    // A record can't sit under another account's object.
    expect(await pgError(t.admin.insert(customObjectRecords).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, objectId: obj!.id, name: "Cross" }))).toBe("23503");

    // Links: only to contacts in the same account.
    const [asha] = await t.admin.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.subAccountId, ids.subA1), eq(contacts.firstName, "Asha")));
    const [ravi] = await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.firstName, "Ravi"));
    const link = (by: string, contactId: string) =>
      as(by, (tx) => tx.insert(customObjectRecordContacts).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, recordId: rec!.id, contactId }));
    await link(ids.clientUser, asha!.id);
    // Another account's contact: the policy refuses it (can't be seen), and the foreign key would too.
    expect(await pgError(link(ids.clientAdmin, ravi!.id))).toBe("42501");
    expect(await pgError(t.admin.insert(customObjectRecordContacts).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, recordId: rec!.id, contactId: ravi!.id }))).toBe("23503");
    expect(await as(ids.clientUser, (tx) => tx.select().from(customObjectRecordContacts))).toHaveLength(1);

    // Other agencies and visitors see and change nothing.
    for (const table of [customObjects, customObjectRecords, customObjectRecordContacts]) {
      expect(await as(ids.ownerB, (tx) => tx.select().from(table))).toHaveLength(0);
      expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(table)))).toBe("42501");
    }
    expect(await pgError(addRecord(ids.ownerB, "Sneaky"))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.update(customObjectRecords).set({ name: "Hijack" }).where(eq(customObjectRecords.id, rec!.id)).returning())).toHaveLength(0);

    // Without the contacts module: nothing.
    await t.admin.update(subAccountMembers).set({ modules: [] }).where(eq(subAccountMembers.userId, ids.clientUser));
    expect(await as(ids.clientUser, (tx) => tx.select().from(customObjectRecords))).toHaveLength(0);
    expect(await as(ids.clientUser, (tx) => tx.select().from(customObjectRecordContacts))).toHaveLength(0);
    expect(await pgError(addRecord(ids.clientUser, "No module"))).toBe("42501");
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(eq(subAccountMembers.userId, ids.clientUser));

    // Audited; deleting the object (admin) removes its records and links.
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'custom_object_records' and entity_id = ${rec!.id}`);
    expect(audited[0]!.n).toBeGreaterThanOrEqual(2);
    await as(ids.clientAdmin, (tx) => tx.delete(customObjects).where(eq(customObjects.id, obj!.id)));
    expect(await t.admin.select().from(customObjectRecords).where(eq(customObjectRecords.id, rec!.id))).toHaveLength(0);
    expect(await t.admin.select().from(customObjectRecordContacts).where(eq(customObjectRecordContacts.recordId, rec!.id))).toHaveLength(0);
  });
});

describe("custom object links to deals and companies", () => {
  it("links show only with the deal or company visible, follow Edit contacts, stay in the account; anon and other agencies see nothing", async () => {
    const { customObjects, customObjectRecords, customObjectRecordDeals, customObjectRecordCompanies, companies } = await import("../src/schema");
    const [obj] = await t.admin.insert(customObjects).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, key: "policy", name: "Policy", pluralName: "Policies" }).returning();
    const [rec] = await t.admin.insert(customObjectRecords).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, objectId: obj!.id, name: "POL-1" }).returning();
    const [deal] = await t.admin.select({ id: opportunities.id }).from(opportunities).where(eq(opportunities.subAccountId, ids.subA1)).limit(1);
    const [firm] = await t.admin.insert(companies).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Links Ltd" }).returning();
    const [otherFirm] = await t.admin.insert(companies).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, name: "Elsewhere Ltd" }).returning();
    const linkDeal = (by: string) => as(by, (tx) => tx.insert(customObjectRecordDeals).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, recordId: rec!.id, opportunityId: deal!.id }));
    const linkFirm = (by: string, companyId = firm!.id) =>
      as(by, (tx) => tx.insert(customObjectRecordCompanies).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, recordId: rec!.id, companyId }));

    const [before] = await t.admin.select({ modules: subAccountMembers.modules }).from(subAccountMembers).where(and(eq(subAccountMembers.userId, ids.clientUser), eq(subAccountMembers.subAccountId, ids.subA1)));
    // Without Opportunities the deal can't be seen, so it can't be linked (or its link seen).
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(eq(subAccountMembers.userId, ids.clientUser));
    expect(await pgError(linkDeal(ids.clientUser))).toBe("42501");
    await linkDeal(ids.clientAdmin);
    expect(await as(ids.clientUser, (tx) => tx.select().from(customObjectRecordDeals))).toHaveLength(0);
    expect(await as(ids.clientUser, (tx) => tx.delete(customObjectRecordDeals).returning())).toHaveLength(0);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "opportunities"] }).where(eq(subAccountMembers.userId, ids.clientUser));
    expect(await as(ids.clientUser, (tx) => tx.select().from(customObjectRecordDeals))).toHaveLength(1);

    // Companies: same account only (the policy can't see another account's, and the foreign key refuses it).
    await linkFirm(ids.clientUser);
    expect(await pgError(linkFirm(ids.clientAdmin, otherFirm!.id))).toBe("42501");
    expect(await pgError(t.admin.insert(customObjectRecordCompanies).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, recordId: rec!.id, companyId: otherFirm!.id }))).toBe("23503");
    expect(await as(ids.clientUser, (tx) => tx.select().from(customObjectRecordCompanies))).toHaveLength(1);

    // Other agencies and visitors see and change nothing.
    for (const table of [customObjectRecordDeals, customObjectRecordCompanies]) {
      expect(await as(ids.ownerB, (tx) => tx.select().from(table))).toHaveLength(0);
      expect(await as(ids.ownerB, (tx) => tx.delete(table).returning())).toHaveLength(0);
      expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(table)))).toBe("42501");
    }

    // The "Custom object record" trigger's helpers are server only.
    for (const q of [
      sql`select app.object_record_enroll(${rec!.id}, gen_random_uuid(), 'added', '{}'::text[])`,
      sql`select app.workflow_record_context(gen_random_uuid())`,
    ]) {
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
    }

    // Audited; unlinking and deleting the record remove the links.
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type in ('custom_object_record_deals', 'custom_object_record_companies')`);
    expect(audited[0]!.n).toBeGreaterThanOrEqual(2);
    expect(await as(ids.clientUser, (tx) => tx.delete(customObjectRecordCompanies).returning())).toHaveLength(1);
    await t.admin.delete(customObjectRecords).where(eq(customObjectRecords.id, rec!.id));
    expect(await t.admin.select().from(customObjectRecordDeals).where(eq(customObjectRecordDeals.recordId, rec!.id))).toHaveLength(0);
    await t.admin.delete(customObjects).where(eq(customObjects.id, obj!.id));
    await t.admin.delete(companies).where(eq(companies.name, "Links Ltd"));
    await t.admin.delete(companies).where(eq(companies.name, "Elsewhere Ltd"));
    await t.admin.update(subAccountMembers).set({ modules: before!.modules }).where(and(eq(subAccountMembers.userId, ids.clientUser), eq(subAccountMembers.subAccountId, ids.subA1)));
  });
});

describe("round robin lead assignment (docs/CALENDARS.md \"Assigning the lead\")", () => {
  it("a rep with scope 'assigned' sees a round robin booking's contact, deal and conversation only once the lead is theirs", async () => {
    const { calendars, calendarMembers, appointments, conversations, contactAssignees, memberships } = await import("../src/schema");
    const rep = await t.createUser("rr-rep@example.com");
    const other = await t.createUser("rr-other@example.com");
    const modules = ["calendars", "contacts", "opportunities", "conversations"];
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: ids.subA2, agencyId: ids.agencyA, userId: rep, role: "user", modules },
      { subAccountId: ids.subA2, agencyId: ids.agencyA, userId: other, role: "user", modules },
    ]);
    await t.admin.update(memberships).set({ dataScope: "assigned" }).where(and(eq(memberships.subAccountId, ids.subA2), sql`${memberships.userId} in (${rep}, ${other})`));
    const scope = { agencyId: ids.agencyA, subAccountId: ids.subA2 };
    const [pipe] = await t.admin.insert(pipelines).values({ ...scope, name: "RR sales" }).returning();
    const [stage] = await t.admin.insert(pipelineStages).values({ ...scope, pipelineId: pipe!.id, name: "New", position: 0 }).returning();
    // A calendar's lead pipeline must be one of its own account's.
    const [foreign] = await t.admin.insert(pipelines).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Elsewhere" }).returning();
    expect(await pgError(t.admin.insert(calendars).values({ ...scope, name: "Bad", kind: "round_robin", leadPipelineId: foreign!.id }))).toBe("23503");
    expect(await pgError(t.admin.insert(calendars).values({ ...scope, name: "Bad", kind: "round_robin", assignLead: "sometimes" }))).toBe("23514");

    const [cal] = await t.admin.insert(calendars).values({ ...scope, name: "RR demo", kind: "round_robin", assignLead: "off", leadPipelineId: pipe!.id }).returning();
    await t.admin.insert(calendarMembers).values([{ ...scope, calendarId: cal!.id, userId: rep }, { ...scope, calendarId: cal!.id, userId: other }]);
    // Each lead's booking gets its own hour: two random picks could land on the same slot (appointments_no_overlap).
    let slot = 0;
    const lead = async (email: string, assignLead: "off" | "if_unowned") => {
      await t.admin.update(calendars).set({ assignLead }).where(eq(calendars.id, cal!.id));
      const [c] = await t.admin.insert(contacts).values({ ...scope, firstName: "Lead", email }).returning();
      const [deal] = await t.admin.insert(opportunities).values({ ...scope, pipelineId: pipe!.id, stageId: stage!.id, contactId: c!.id, title: "Demo" }).returning();
      const [conv] = await t.admin.insert(conversations).values({ ...scope, contactId: c!.id }).returning();
      const start = new Date(Date.now() + 86_400_000 + (Math.floor(Math.random() * 500) * 2 + ++slot) * 3_600_000);
      const [appt] = await t.admin
        .insert(appointments)
        .values({ ...scope, calendarId: cal!.id, contactId: c!.id, startsAt: start, endsAt: new Date(start.getTime() + 1_800_000), assignedUserId: rep, status: "booked", source: "booking page" })
        .returning();
      return { contact: c!.id, deal: deal!.id, conv: conv!.id, appt: appt!.id };
    };
    const visible = async (userId: string, l: Awaited<ReturnType<typeof lead>>) => ({
      appointment: (await as(userId, (tx) => tx.select().from(appointments).where(eq(appointments.id, l.appt)))).length,
      contact: (await as(userId, (tx) => tx.select().from(contacts).where(eq(contacts.id, l.contact)))).length,
      deal: (await as(userId, (tx) => tx.select().from(opportunities).where(eq(opportunities.id, l.deal)))).length,
      conversation: (await as(userId, (tx) => tx.select().from(conversations).where(eq(conversations.id, l.conv)))).length,
    });

    // Off: the rep sees the booking but not the lead (how it was before).
    const before = await lead("rr-off@example.com", "off");
    expect(await visible(rep, before)).toEqual({ appointment: 1, contact: 0, deal: 0, conversation: 0 });

    // On: the lead, its deal and its conversation are the rep's, and still nobody else's.
    const after = await lead("rr-on@example.com", "if_unowned");
    expect(await visible(rep, after)).toEqual({ appointment: 1, contact: 1, deal: 1, conversation: 1 });
    expect(await visible(other, after)).toEqual({ appointment: 0, contact: 0, deal: 0, conversation: 0 });
    expect(await as(ids.ownerB, (tx) => tx.select().from(contacts).where(eq(contacts.id, after.contact)))).toEqual([]);
    expect((await t.admin.select().from(contacts).where(eq(contacts.id, after.contact)))[0]!.ownerUserId).toBe(rep);
    expect((await t.admin.select().from(opportunities).where(eq(opportunities.id, after.deal)))[0]!.ownerUserId).toBe(rep);
    expect(await t.admin.select({ u: contactAssignees.userId, r: contactAssignees.assignmentRole }).from(contactAssignees).where(eq(contactAssignees.contactId, after.contact))).toEqual([{ u: rep, r: "round_robin" }]);

    // The rep can't hand themselves someone else's lead through the functions behind it.
    for (const fn of ["app.assign_booking_lead(uuid, uuid)", "app.on_appointment_assign_lead()", "app.opportunity_booking_owner()"]) {
      for (const role of ["anon", "authenticated"]) {
        const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, ${fn}, 'execute') as ok`);
        expect(r[0]!.ok).toBe(false);
      }
    }
    expect(await pgError(as(rep, (tx) => tx.execute(sql`select app.assign_booking_lead(${before.appt}::uuid, null)`)))).toBe("42501");
  });
});

describe("several WhatsApp (QR) numbers (docs/CONVERSATIONS.md \"WhatsApp (QR) numbers\")", () => {
  it("many QR numbers but one email / WhatsApp API / mailbox / chat per account; people add and remove only their own; only admins pick the default", async () => {
    const { messagingChannels, conversations } = await import("../src/schema");
    const rep = await t.createUser("qr-rep@example.com");
    const other = await t.createUser("qr-other@example.com");
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: ids.subA2, agencyId: ids.agencyA, userId: rep, role: "user", modules: ["conversations"] },
      { subAccountId: ids.subA2, agencyId: ids.agencyA, userId: other, role: "user", modules: ["conversations"] },
    ]);
    const scope = { agencyId: ids.agencyA, subAccountId: ids.subA2 };
    const channel = (kind: string, extra: Partial<typeof messagingChannels.$inferInsert> = {}) =>
      ({ ...scope, kind, address: `${kind}-${Math.random()}`, settings: {}, encryptedSecret: "x", ...extra }) as typeof messagingChannels.$inferInsert;
    const ret = { id: messagingChannels.id, isDefault: messagingChannels.isDefault };

    // Email, WhatsApp API, mailbox and chat stay one per account.
    for (const kind of ["email", "whatsapp", "imap", "chat"]) {
      await t.admin.insert(messagingChannels).values(channel(kind));
      expect(await pgError(t.admin.insert(messagingChannels).values(channel(kind)))).toBe("23505");
    }

    // The account's line (shared, the first: the default), then the rep's own.
    const [line] = await as(ids.ownerA, (tx) => tx.insert(messagingChannels).values(channel("whatsapp_qr")).returning(ret));
    expect(line!.isDefault).toBe(true);
    const [mine] = await as(rep, (tx) => tx.insert(messagingChannels).values(channel("whatsapp_qr", { ownerUserId: rep, isDefault: true })).returning(ret));
    expect(mine!.isDefault).toBe(false); // only admins choose the default
    // Not for someone else, not a shared line, not a second one; outsiders can't own one.
    expect(await pgError(as(rep, (tx) => tx.insert(messagingChannels).values(channel("whatsapp_qr", { ownerUserId: other }))))).toBe("42501");
    expect(await pgError(as(rep, (tx) => tx.insert(messagingChannels).values(channel("whatsapp_qr"))))).toBe("42501");
    expect(await pgError(as(rep, (tx) => tx.insert(messagingChannels).values(channel("whatsapp_qr", { ownerUserId: rep }))))).toBe("23505");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(messagingChannels).values(channel("whatsapp_qr", { ownerUserId: ids.ownerB }))))).toBe("23514");
    // People can't change channels (the default, owners); admins can. One default per account.
    expect(await as(rep, (tx) => tx.update(messagingChannels).set({ isDefault: true }).where(eq(messagingChannels.id, mine!.id)).returning(ret))).toHaveLength(0);
    expect(await pgError(t.admin.update(messagingChannels).set({ isDefault: true }).where(eq(messagingChannels.id, mine!.id)))).toBe("23505");
    // Removing: only their own.
    expect(await as(rep, (tx) => tx.delete(messagingChannels).where(eq(messagingChannels.id, line!.id)).returning(ret))).toHaveLength(0);
    // The same phone linked on two lines of an account is refused.
    await t.admin.update(messagingChannels).set({ address: "+919000000099", settings: { status: "connected" } }).where(eq(messagingChannels.id, line!.id));
    expect(await pgError(t.admin.update(messagingChannels).set({ address: "+919000000099", settings: { status: "connected" } }).where(eq(messagingChannels.id, mine!.id)))).toBe("23505");
    // A thread can stick only to a number of its own account.
    const [c] = await t.admin.insert(contacts).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, firstName: "QR" }).returning();
    expect(await pgError(t.admin.insert(conversations).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, contactId: c!.id, whatsappQrChannelId: line!.id }))).toBe("23503");
    // Removing the default passes it on.
    expect(await as(rep, (tx) => tx.delete(messagingChannels).where(eq(messagingChannels.id, mine!.id)).returning(ret))).toHaveLength(1);
    const [again] = await as(rep, (tx) => tx.insert(messagingChannels).values(channel("whatsapp_qr", { ownerUserId: rep })).returning(ret));
    await as(ids.ownerA, (tx) => tx.delete(messagingChannels).where(eq(messagingChannels.id, line!.id)));
    expect((await t.admin.select().from(messagingChannels).where(eq(messagingChannels.id, again!.id)))[0]!.isDefault).toBe(true);
    await t.admin.delete(messagingChannels).where(eq(messagingChannels.subAccountId, ids.subA2));
  });

  it("team alerts: only the person they're for reads them and marks them read; the routing and alert functions are server-only", async () => {
    const { teamNotifications } = await import("../src/schema");
    const cols = { id: teamNotifications.id, readAt: teamNotifications.readAt };
    const [n] = await t.admin
      .insert(teamNotifications)
      .values({ agencyId: ids.agencyA, subAccountId: ids.subA1, userId: ids.clientAdmin, kind: "whatsapp_qr_unlinked", title: "WhatsApp number unlinked", body: "…", link: `/s/${ids.subA1}/conversations/channels` })
      .returning();
    expect(await as(ids.clientAdmin, (tx) => tx.select(cols).from(teamNotifications).where(eq(teamNotifications.id, n!.id)))).toHaveLength(1);
    expect(await as(ids.ownerA, (tx) => tx.select(cols).from(teamNotifications).where(eq(teamNotifications.id, n!.id)))).toHaveLength(0);
    expect(await as(ids.ownerB, (tx) => tx.select(cols).from(teamNotifications).where(eq(teamNotifications.id, n!.id)))).toHaveLength(0);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select(cols).from(teamNotifications).where(eq(teamNotifications.id, n!.id))))).toBe("42501");
    // Read: only read_at, only their own; nobody adds them.
    expect(await as(ids.clientAdmin, (tx) => tx.update(teamNotifications).set({ readAt: new Date() }).where(eq(teamNotifications.id, n!.id)).returning({ id: teamNotifications.id }))).toHaveLength(1);
    expect(await as(ids.ownerA, (tx) => tx.update(teamNotifications).set({ readAt: new Date() }).where(eq(teamNotifications.id, n!.id)).returning({ id: teamNotifications.id }))).toHaveLength(0);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(teamNotifications).set({ title: "x" }).where(eq(teamNotifications.id, n!.id))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(teamNotifications).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, userId: ids.clientAdmin, kind: "whatsapp_qr_unlinked", title: "x", body: "x" })))).toBe("42501");
    expect(await pgError(t.admin.insert(teamNotifications).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, userId: ids.clientAdmin, kind: "whatsapp_qr_unlinked", title: "x", body: "x", link: "https://evil.test" }))).toBe("23514");
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'team_notifications' and entity_id = ${n!.id}`);
    expect(audited[0]!.n).toBe(1);

    const z = "00000000-0000-4000-8000-000000000000";
    for (const q of [
      sql`select * from app.whatsapp_qr_route(${z}::uuid, null, null, false)`,
      sql`select app.whatsapp_qr_used(${z}::uuid, ${z}::uuid, true)`,
      sql`select app.whatsapp_qr_down_alerts(15)`,
      sql`select * from app.team_notifications_email_due(10)`,
      sql`select app.notify_whatsapp_qr(${ids.subA1}::uuid, null, 'x', 'down')`,
      sql`select * from app.appointment_due_reminders(10)`,
    ]) {
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(q)))).toBe("42501");
    }
    await withService(t.admin, (tx) => tx.execute(sql`select app.whatsapp_qr_down_alerts(15)`));
    expect(await pgError(withService(t.admin, (tx) => tx.execute(sql`select app.notify_whatsapp_qr(${ids.subA1}::uuid, null, 'x', 'down')`)))).toBe("42501");
  });
});

describe("social planner (docs/SOCIAL.md)", () => {
  it("social users plan posts; Page tokens are unreadable; only the publisher marks posts published; claim and result are server-only", async () => {
    const { socialAccounts, socialPosts, socialPostTargets, teamNotifications } = await import("../src/schema");
    const writer = await t.createUser("social-writer@example.com");
    await t.admin.insert(subAccountMembers).values({ subAccountId: ids.subA1, agencyId: ids.agencyA, userId: writer, role: "user", modules: ["social"] });
    const scope = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const acctCols = { id: socialAccounts.id, name: socialAccounts.name };
    const tcols = { id: socialPostTargets.id, status: socialPostTargets.status, externalId: socialPostTargets.externalId, permalink: socialPostTargets.permalink };

    // Admins connect accounts; the token column can't be read back by anyone signed in.
    const [acct] = await as(ids.ownerA, (tx) =>
      tx.insert(socialAccounts).values({ ...scope, platform: "facebook", externalId: "111", pageId: "111", name: "Page", encryptedToken: "sealed", connectedBy: ids.ownerA }).returning(acctCols),
    );
    expect(await pgError(as(writer, (tx) => tx.insert(socialAccounts).values({ ...scope, platform: "facebook", externalId: "222", pageId: "222", name: "x", encryptedToken: "x", connectedBy: writer })))).toBe("42501");
    expect(await as(writer, (tx) => tx.select(acctCols).from(socialAccounts).where(eq(socialAccounts.id, acct!.id)))).toHaveLength(1);
    expect(await pgError(as(ids.ownerA, (tx) => tx.select({ token: socialAccounts.encryptedToken }).from(socialAccounts).where(eq(socialAccounts.id, acct!.id))))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select(acctCols).from(socialAccounts).where(eq(socialAccounts.id, acct!.id)))).toHaveLength(0);
    expect(await as(ids.clientUser, (tx) => tx.select(acctCols).from(socialAccounts).where(eq(socialAccounts.id, acct!.id)))).toHaveLength(0);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select(acctCols).from(socialAccounts)))).toBe("42501");
    // Only admins disconnect.
    expect(await as(writer, (tx) => tx.delete(socialAccounts).where(eq(socialAccounts.id, acct!.id)).returning(acctCols))).toHaveLength(0);

    // A writer saves a draft and attaches the account; server-only fields are reset on insert.
    const [post] = await as(writer, (tx) => tx.insert(socialPosts).values({ ...scope, body: "Hello", createdBy: writer, approvalStatus: "approved", approvedBy: writer }).returning());
    expect(post!.status).toBe("draft");
    expect(post!.approvalStatus).toBe("none");
    expect(post!.approvedBy).toBeNull();
    const [target] = await as(writer, (tx) =>
      tx.insert(socialPostTargets).values({ ...scope, postId: post!.id, accountId: acct!.id, externalId: "fake", permalink: "https://evil.test", status: "posted" }).returning(tcols),
    );
    expect(target!.status).toBe("pending");
    expect(target!.externalId).toBeNull();
    expect(target!.permalink).toBeNull();
    // Not someone else's account, and only the publisher marks posts published.
    const [other] = await t.admin.transaction((tx) =>
      tx.insert(socialAccounts).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, platform: "facebook", externalId: "333", pageId: "333", name: "Other client", encryptedToken: "b", connectedBy: ids.ownerA }).returning(acctCols),
    );
    expect(await pgError(as(writer, (tx) => tx.insert(socialPostTargets).values({ ...scope, postId: post!.id, accountId: other!.id })))).not.toBeUndefined();
    expect(await pgError(as(writer, (tx) => tx.update(socialPosts).set({ status: "posted" }).where(eq(socialPosts.id, post!.id))))).toBe("42501");
    // Others can't see it.
    expect(await as(ids.ownerB, (tx) => tx.select({ id: socialPosts.id }).from(socialPosts).where(eq(socialPosts.id, post!.id)))).toHaveLength(0);
    expect(await as(ids.clientUser, (tx) => tx.select({ id: socialPosts.id }).from(socialPosts).where(eq(socialPosts.id, post!.id)))).toHaveLength(0);

    // Sending for approval tells the reviewers (not the sender); approving schedules it.
    await as(writer, (tx) => tx.update(socialPosts).set({ status: "pending_approval" }).where(eq(socialPosts.id, post!.id)));
    const asked = await t.admin.select({ userId: teamNotifications.userId }).from(teamNotifications).where(and(eq(teamNotifications.kind, "social_approval_requested"), eq(teamNotifications.subAccountId, ids.subA1)));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.some((n) => n.userId === writer)).toBe(false);
    await as(ids.ownerA, (tx) => tx.update(socialPosts).set({ status: "scheduled", scheduledAt: new Date(Date.now() - 1000) }).where(eq(socialPosts.id, post!.id)));
    const [approved] = await t.admin.select().from(socialPosts).where(eq(socialPosts.id, post!.id));
    expect(approved!.approvalStatus).toBe("overridden"); // an agency member who isn't on the client's team
    expect(approved!.approvedBy).toBe(ids.ownerA);

    // Claim and result: the server's only.
    const z = "00000000-0000-4000-8000-000000000000";
    for (const q of [
      sql`select * from app.social_publish_claim(10, null)`,
      sql`select app.social_target_result(${z}::uuid, 'posted', null, '1', null, null, null, null, false)`,
      sql`select app.notify_social(${z}::uuid, 'social_post_failed', 'x', 'y')`,
    ]) {
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(q)))).toBe("42501");
    }
    const claimed = await withService(t.admin, (tx) => tx.execute<{ target_id: string; encrypted_token: string; body: string }>(sql`select * from app.social_publish_claim(10, ${post!.id}::uuid)`));
    expect(claimed.map((r) => r.target_id)).toEqual([target!.id]);
    expect(claimed[0]!.encrypted_token).toBe("sealed");
    // Locked while publishing: nobody edits it.
    expect(await pgError(as(writer, (tx) => tx.update(socialPosts).set({ body: "changed" }).where(eq(socialPosts.id, post!.id))))).toBe("55000");
    const status = await withService(t.admin, (tx) => tx.execute<{ s: string }>(sql`select app.social_target_result(${target!.id}::uuid, 'posted', null, '111_222', 'https://facebook.com/111_222', null, null, 'posted', false) as s`));
    expect(status[0]!.s).toBe("posted");
    // The worker's state (and lock) stays out of people's reach.
    expect(await pgError(as(writer, (tx) => tx.select({ state: socialPostTargets.state }).from(socialPostTargets)))).toBe("42501");
    const [done] = await as(writer, (tx) => tx.select(tcols).from(socialPostTargets).where(eq(socialPostTargets.id, target!.id)));
    expect(done!.externalId).toBe("111_222");
    expect(await pgError(as(writer, (tx) => tx.delete(socialPosts).where(eq(socialPosts.id, post!.id))))).toBeUndefined();
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'social_posts' and entity_id = ${post!.id}`);
    expect(audited[0]!.n).toBeGreaterThan(0);
    await t.admin.delete(socialAccounts).where(eq(socialAccounts.id, other!.id));
    await t.admin.delete(socialAccounts).where(eq(socialAccounts.subAccountId, ids.subA1));
  });

  it("Facebook lead form leads: read-only, for people with Contacts who can see the contact; audited; server function app_service only", async () => {
    const { socialAccounts, socialLeads } = await import("../src/schema");
    const viewer = await t.createUser("leads-viewer@example.com");
    const inboxOnly = await t.createUser("leads-inbox@example.com");
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: ids.subA1, agencyId: ids.agencyA, userId: viewer, role: "user", modules: ["contacts"] },
      { subAccountId: ids.subA1, agencyId: ids.agencyA, userId: inboxOnly, role: "user", modules: ["conversations"] },
    ]);
    const scope = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [acct] = await t.admin.insert(socialAccounts).values({ ...scope, platform: "facebook", externalId: "4545", pageId: "4545", name: "Lead Page", encryptedToken: "sealed", connectedBy: ids.ownerA }).returning({ id: socialAccounts.id });
    const [contact] = await t.admin.insert(contacts).values({ ...scope, firstName: "Lead" }).returning({ id: contacts.id });
    const [lead] = await t.admin.insert(socialLeads).values({ ...scope, accountId: acct!.id, contactId: contact!.id, leadgenId: "77001", formId: "5551", pageId: "4545", fields: [{ name: "email", values: ["lead@example.com"] }] }).returning({ id: socialLeads.id });
    const cols = { id: socialLeads.id };
    expect(await as(viewer, (tx) => tx.select(cols).from(socialLeads).where(eq(socialLeads.id, lead!.id)))).toHaveLength(1);
    expect(await as(inboxOnly, (tx) => tx.select(cols).from(socialLeads).where(eq(socialLeads.id, lead!.id)))).toHaveLength(0);
    expect(await as(ids.ownerB, (tx) => tx.select(cols).from(socialLeads).where(eq(socialLeads.id, lead!.id)))).toHaveLength(0);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select(cols).from(socialLeads)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(socialLeads).values({ ...scope, accountId: acct!.id, contactId: contact!.id, leadgenId: "77002", formId: "5551", pageId: "4545" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(socialLeads).set({ formName: "x" }).where(eq(socialLeads.id, lead!.id))))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(socialLeads).where(eq(socialLeads.id, lead!.id))))).toBe("42501");
    // A lead in another client account can't point at this account's contact or Page.
    expect(await pgError(t.admin.insert(socialLeads).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, accountId: acct!.id, contactId: contact!.id, leadgenId: "77003", formId: "5551", pageId: "4545" }))).not.toBeUndefined();
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'social_leads' and entity_id = ${lead!.id}`);
    expect(audited[0]!.n).toBeGreaterThan(0);
    const z = "00000000-0000-4000-8000-000000000000";
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.social_record_lead(${z}::uuid, '{}'::jsonb)`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.social_record_lead(${z}::uuid, '{}'::jsonb)`)))).toBe("42501");
    await t.admin.delete(socialAccounts).where(eq(socialAccounts.id, acct!.id));
  });

  it("stage 2: identities and comments are read-only for people, scoped to Conversations and the contact; insights, followers and webhooks are server-only", async () => {
    const { socialAccounts, socialComments, socialIdentities, socialPosts, socialPostTargets } = await import("../src/schema");
    const inboxer = await t.createUser("social-inbox@example.com");
    const planner = await t.createUser("social-planner@example.com");
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: ids.subA1, agencyId: ids.agencyA, userId: inboxer, role: "user", modules: ["conversations", "contacts"] },
      { subAccountId: ids.subA1, agencyId: ids.agencyA, userId: planner, role: "user", modules: ["social"] },
    ]);
    const scope = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    // Server-only columns are reset when people insert.
    const [acct] = await as(ids.ownerA, (tx) =>
      tx
        .insert(socialAccounts)
        .values({ ...scope, platform: "facebook", externalId: "444", pageId: "444", name: "Page", encryptedToken: "sealed", connectedBy: ids.ownerA, followersCount: 999999, webhooksStatus: "on" })
        .returning({ id: socialAccounts.id }),
    );
    const [acctRow] = await t.admin.select().from(socialAccounts).where(eq(socialAccounts.id, acct!.id));
    expect(acctRow).toMatchObject({ followersCount: null, webhooksStatus: null });
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(socialAccounts).set({ followersCount: 5 }).where(eq(socialAccounts.id, acct!.id))))).toBe("42501");
    const [post] = await as(planner, (tx) => tx.insert(socialPosts).values({ ...scope, body: "x", createdBy: planner }).returning({ id: socialPosts.id }));
    const [target] = await as(planner, (tx) => tx.insert(socialPostTargets).values({ ...scope, postId: post!.id, accountId: acct!.id, insights: { reach: 1000000 } }).returning({ id: socialPostTargets.id }));
    expect((await t.admin.select().from(socialPostTargets).where(eq(socialPostTargets.id, target!.id)))[0]!.insights).toBeNull();
    // The inbox (Conversations) sees the account's name, not its token.
    expect(await as(inboxer, (tx) => tx.select({ id: socialAccounts.id, name: socialAccounts.name, followers: socialAccounts.followersCount }).from(socialAccounts).where(eq(socialAccounts.id, acct!.id)))).toHaveLength(1);
    expect(await pgError(as(inboxer, (tx) => tx.select({ token: socialAccounts.encryptedToken }).from(socialAccounts)))).toBe("42501");

    const [contact] = await t.admin.insert(contacts).values({ ...scope, firstName: "Commenter" }).returning({ id: contacts.id });
    const [ident] = await t.admin.insert(socialIdentities).values({ ...scope, accountId: acct!.id, externalUserId: "5001", contactId: contact!.id, name: "Commenter" }).returning({ id: socialIdentities.id });
    const [comment] = await t.admin.insert(socialComments).values({ ...scope, accountId: acct!.id, identityId: ident!.id, contactId: contact!.id, externalId: "444_1_2", postExternalId: "444_1", body: "Price?", commentedAt: new Date() }).returning({ id: socialComments.id });
    const idCols = { id: socialIdentities.id };
    const cCols = { id: socialComments.id };
    expect(await as(inboxer, (tx) => tx.select(idCols).from(socialIdentities).where(eq(socialIdentities.id, ident!.id)))).toHaveLength(1);
    expect(await as(inboxer, (tx) => tx.select(cCols).from(socialComments).where(eq(socialComments.id, comment!.id)))).toHaveLength(1);
    expect(await as(planner, (tx) => tx.select(cCols).from(socialComments).where(eq(socialComments.id, comment!.id)))).toHaveLength(0); // no Conversations
    expect(await as(ids.ownerB, (tx) => tx.select(cCols).from(socialComments).where(eq(socialComments.id, comment!.id)))).toHaveLength(0);
    expect(await as(ids.ownerB, (tx) => tx.select(idCols).from(socialIdentities).where(eq(socialIdentities.id, ident!.id)))).toHaveLength(0);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select(cCols).from(socialComments)))).toBe("42501");
    // Nobody writes them directly: only the webhook and the sender (app_service).
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(socialIdentities).values({ ...scope, accountId: acct!.id, externalUserId: "5002", contactId: contact!.id })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(socialComments).set({ privateReplyMessageId: null, repliedAt: new Date() }).where(eq(socialComments.id, comment!.id))))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(socialComments).where(eq(socialComments.id, comment!.id))))).toBe("42501");
    // Identities from another client account can't point at this account's contacts.
    expect(await pgError(t.admin.insert(socialIdentities).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, accountId: acct!.id, externalUserId: "5003", contactId: contact!.id }))).not.toBeUndefined();
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'social_identities' and entity_id = ${ident!.id}`);
    expect(audited[0]!.n).toBeGreaterThan(0);

    // Stage 2's server functions: app_service only.
    const z = "00000000-0000-4000-8000-000000000000";
    for (const q of [
      sql`select * from app.social_route('facebook', '444')`,
      sql`select app.social_identity_name(${z}::uuid, '1')`,
      sql`select app.social_record_inbound(${z}::uuid, '{}'::jsonb)`,
      sql`select app.social_send_context(${z}::uuid)`,
      sql`select app.social_send_result(${z}::uuid, 'sent', null, null, null, null, false)`,
      sql`select * from app.social_outbox_due(10)`,
      sql`select app.workflow_social_queue(${z}::uuid, 'dm', 'x')`,
      sql`select * from app.social_account_tokens(${ids.subA1}::uuid, null)`,
      sql`select app.social_webhooks_result(${ids.subA1}::uuid, '444', null)`,
      sql`select * from app.social_insights_due(10, null)`,
      sql`select app.social_insights_save(${z}::uuid, '{}'::jsonb, false)`,
      sql`select * from app.social_followers_due(10, null)`,
      sql`select app.social_followers_save(${z}::uuid, 1)`,
      sql`select app.social_meta_user_disconnect('1')`,
    ]) {
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(q)))).toBe("42501");
    }
    expect(await withService(t.admin, (tx) => tx.execute(sql`select * from app.social_route('facebook', '444')`))).toHaveLength(1);
    await t.admin.delete(socialAccounts).where(eq(socialAccounts.subAccountId, ids.subA1));
    await t.admin.delete(contacts).where(eq(contacts.id, contact!.id));
  });
});

describe("editing, archiving, restoring and purging agencies and client accounts", () => {
  it("client accounts: settings.edit renames, sub_accounts.delete archives (typed name), archived accounts lock everyone out until restored, then the purge deletes them", async () => {
    const { platformAdmins, memberships, plans, products } = await import("../src/schema");
    const owner = await t.createUser("arch-owner@example.com");
    const member = await t.createUser("arch-member@example.com");
    const agency = await as(owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Arch Agency', 'arch-agency') as id`))[0]!.id);
    const [x, y] = await as(owner, async (tx) =>
      (await tx.insert(subAccounts).values([{ agencyId: agency, name: "Shop X" }, { agencyId: agency, name: "Shop Y" }]).returning({ id: subAccounts.id })).map((r) => r.id),
    );
    await as(owner, (tx) => tx.insert(subAccountMembers).values({ subAccountId: x!, agencyId: agency, userId: member, role: "user", modules: ["contacts"] }));
    await t.admin.insert(contacts).values({ agencyId: agency, subAccountId: x!, firstName: "Gone" });
    const can = (u: string, sub: string, key: string) => as(u, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can(${sub}::uuid, ${key}) as ok`))[0]!.ok);
    expect(await can(member, x!, "contacts.view")).toBe(true);

    // Edit: name and time zone need settings.edit; the kind needs sub_accounts.create at the agency.
    expect(await pgError(as(member, (tx) => tx.execute(sql`select app.update_sub_account(${x}::uuid, 'Renamed', 'Asia/Kolkata', null)`)))).toBe("42501");
    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.update_sub_account(${x}::uuid, 'Shop X', 'Mars/Base', null)`)))).toBe("22023");
    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.update_sub_account(${x}::uuid, 'X', 'Asia/Kolkata', null)`)))).toBe("22023");
    await as(owner, (tx) => tx.execute(sql`select app.update_sub_account(${y}::uuid, 'Shop Y', 'Asia/Dubai', 'internal')`));
    expect((await t.admin.select().from(subAccounts).where(eq(subAccounts.id, y!)))[0]).toMatchObject({ timezone: "Asia/Dubai", kind: "internal" });

    // Archive: needs sub_accounts.delete and the exact name.
    expect(await pgError(as(member, (tx) => tx.execute(sql`select app.archive_sub_account(${x}::uuid, 'Shop X')`)))).toBe("42501");
    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.archive_sub_account(${x}::uuid, 'shop x!')`)))).toBe("22023");
    await as(owner, (tx) => tx.execute(sql`select app.archive_sub_account(${x}::uuid, ' Shop X ')`));
    expect(await can(member, x!, "contacts.view")).toBe(false);
    expect(await can(owner, x!, "contacts.view")).toBe(false);
    expect(await as(member, (tx) => tx.select().from(subAccounts))).toEqual([]);
    expect(await as(member, (tx) => tx.select().from(contacts))).toEqual([]);
    expect((await t.admin.select().from(memberships).where(eq(memberships.subAccountId, x!))).map((m) => m.status)).toEqual(["archived"]);
    // Nobody joins (or is switched back on) while it's archived.
    const late = await t.createUser("arch-late@example.com");
    expect(await pgError(as(owner, (tx) => tx.insert(subAccountMembers).values({ subAccountId: x!, agencyId: agency, userId: late, role: "user", modules: [] })))).toBe("42501");
    expect(await pgError(t.admin.insert(subAccountMembers).values({ subAccountId: x!, agencyId: agency, userId: late, role: "user", modules: [] }))).toBe("22023");
    expect(await pgError(t.admin.update(memberships).set({ status: "active" }).where(eq(memberships.subAccountId, x!)))).toBe("22023");
    // Its public things stop.
    const [form] = await t.admin.insert(forms).values({ agencyId: agency, subAccountId: x!, name: "Lead form" }).returning();
    expect(await withAnon(t.admin, (tx) => tx.execute(sql`select * from app.get_public_form(${form!.id}::uuid)`))).toHaveLength(0);
    // The agency sees it among the archived ones; the member doesn't.
    expect(await as(owner, (tx) => tx.execute(sql`select * from app.archived_sub_accounts(${agency}::uuid)`))).toEqual([expect.objectContaining({ id: x, name: "Shop X" })]);
    expect(await as(member, (tx) => tx.execute(sql`select * from app.archived_sub_accounts(${agency}::uuid)`))).toEqual([]);

    // Restore brings everyone back.
    expect(await pgError(as(member, (tx) => tx.execute(sql`select app.restore_sub_account(${x}::uuid)`)))).toBe("42501");
    await as(owner, (tx) => tx.execute(sql`select app.restore_sub_account(${x}::uuid)`));
    expect(await can(member, x!, "contacts.view")).toBe(true);
    expect(await withAnon(t.admin, (tx) => tx.execute(sql`select * from app.get_public_form(${form!.id}::uuid)`))).toHaveLength(1);

    // An internal workspace selling client plans can't be deleted, nor become a client account.
    const [plan] = await t.admin.insert(plans).values({ agencyId: agency, level: "sub_account", name: "Basic" }).returning();
    await t.admin.insert(products).values({ agencyId: agency, subAccountId: y!, name: "Basic plan", amount: 99900, saasPlanId: plan!.id });
    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.archive_sub_account(${y}::uuid, 'Shop Y')`)))).toBe("22023");
    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.update_sub_account(${y}::uuid, 'Shop Y', 'Asia/Dubai', 'client')`)))).toBe("22023");

    // After 7 days it can't be restored and the purge deletes it with everything in it.
    await as(owner, (tx) => tx.execute(sql`select app.archive_sub_account(${x}::uuid, 'Shop X')`));
    await t.admin.update(subAccounts).set({ deletedAt: new Date(Date.now() - 7 * 86_400_000) }).where(eq(subAccounts.id, x!));
    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.restore_sub_account(${x}::uuid)`)))).toBe("22023");
    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.purge_archived()`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.purge_archived()`)))).toBe("42501");
    const purged = await withService(t.admin, async (tx) => (await tx.execute<{ n: number }>(sql`select app.purge_archived() as n`))[0]!.n);
    expect(purged).toBeGreaterThanOrEqual(1);
    expect(await t.admin.select().from(subAccounts).where(eq(subAccounts.id, x!))).toEqual([]);
    expect(await t.admin.select().from(contacts).where(eq(contacts.subAccountId, x!))).toEqual([]);
    expect(await t.admin.select().from(auditLog).where(eq(auditLog.subAccountId, x!))).toEqual([]);
    expect(await t.admin.select().from(auditLog).where(and(eq(auditLog.entityId, x!), eq(auditLog.action, "purge")))).toHaveLength(1);
    void platformAdmins;
  });

  it("agencies: only platform admins edit (slug stays), archive (typed name) and restore; an archived agency's people can't open anything", async () => {
    const { platformAdmins, memberships } = await import("../src/schema");
    const boss = await t.createUser("arch-boss@example.com");
    await t.admin.insert(platformAdmins).values({ userId: boss, role: "admin" });
    const owner = await t.createUser("arch-agency-owner@example.com");
    const agency = await as(owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Doomed Agency', 'doomed-agency') as id`))[0]!.id);
    const [sub] = await as(owner, (tx) => tx.insert(subAccounts).values({ agencyId: agency, name: "Doomed Client" }).returning({ id: subAccounts.id }));
    const canAgency = () => as(owner, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can_agency(${agency}::uuid, 'sub_accounts.view') as ok`))[0]!.ok);
    expect(await canAgency()).toBe(true);

    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.update_agency(${agency}::uuid, 'Mine', null, null)`)))).toBe("42501");
    expect(await pgError(as(boss, (tx) => tx.execute(sql`select app.update_agency(${agency}::uuid, 'Doomed Agency', null, 'blue')`)))).toBe("22023");
    expect(await pgError(as(boss, (tx) => tx.execute(sql`select app.update_agency(${agency}::uuid, 'Doomed Agency', 'http://x.test/l.png', null)`)))).toBe("22023");
    await t.admin.update(agencies).set({ branding: { appDomain: "app.doomed.test", logoUrl: "https://old.test/l.png" } }).where(eq(agencies.id, agency));
    await as(boss, (tx) => tx.execute(sql`select app.update_agency(${agency}::uuid, 'Doomed Co', '', '#AA0000')`));
    expect((await t.admin.select().from(agencies).where(eq(agencies.id, agency)))[0]).toMatchObject({ name: "Doomed Co", slug: "doomed-agency", branding: { appDomain: "app.doomed.test", primaryColor: "#aa0000" } });

    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.archive_agency(${agency}::uuid, 'Doomed Co')`)))).toBe("42501");
    expect(await pgError(as(boss, (tx) => tx.execute(sql`select app.archive_agency(${agency}::uuid, 'Doomed Agency')`)))).toBe("22023");
    await as(boss, (tx) => tx.execute(sql`select app.archive_agency(${agency}::uuid, 'Doomed Co')`));
    expect(await canAgency()).toBe(false);
    expect(await as(owner, (tx) => tx.select().from(agencies))).toEqual([]);
    expect(await as(owner, (tx) => tx.select().from(subAccounts))).toEqual([]);
    expect(new Set((await t.admin.select().from(memberships).where(eq(memberships.agencyId, agency))).map((m) => m.status))).toEqual(new Set(["archived"]));
    const listed = await as(boss, (tx) => tx.execute<{ id: string; deleted_at: string | null }>(sql`select * from app.platform_agencies()`));
    expect(listed.find((a) => a.id === agency)?.deleted_at).toBeTruthy();
    // A client account can't be restored on its own while its agency is archived.
    await t.admin.update(subAccounts).set({ deletedAt: new Date() }).where(eq(subAccounts.id, sub!.id));
    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.restore_sub_account(${sub!.id}::uuid)`)))).toBe("42501");
    await t.admin.update(subAccounts).set({ deletedAt: null }).where(eq(subAccounts.id, sub!.id));

    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.restore_agency(${agency}::uuid)`)))).toBe("42501");
    await as(boss, (tx) => tx.execute(sql`select app.restore_agency(${agency}::uuid)`));
    expect(await canAgency()).toBe(true);
    expect(await as(owner, (tx) => tx.select({ id: subAccounts.id }).from(subAccounts))).toEqual([{ id: sub!.id }]);

    // Archived 7 days ago: the purge deletes the agency and everything under it.
    await as(boss, (tx) => tx.execute(sql`select app.archive_agency(${agency}::uuid, 'Doomed Co')`));
    await t.admin.update(agencies).set({ deletedAt: new Date(Date.now() - 7 * 86_400_000) }).where(eq(agencies.id, agency));
    expect(await pgError(as(boss, (tx) => tx.execute(sql`select app.restore_agency(${agency}::uuid)`)))).toBe("22023");
    await withService(t.admin, (tx) => tx.execute(sql`select app.purge_archived()`));
    expect(await t.admin.select().from(agencies).where(eq(agencies.id, agency))).toEqual([]);
    expect(await t.admin.select().from(subAccounts).where(eq(subAccounts.agencyId, agency))).toEqual([]);
    expect(await t.admin.select().from(memberships).where(eq(memberships.agencyId, agency))).toEqual([]);
  });

  it("only the service role can list Storage files of deleted places", async () => {
    const rows = await t.admin.execute<{ role: string; ok: boolean }>(sql`select r as role, has_function_privilege(r, 'app.orphan_storage_files(integer)', 'execute') as ok from unnest(array['app_service', 'authenticated', 'anon']) r`);
    expect(Object.fromEntries(rows.map((r) => [r.role, r.ok]))).toEqual({ app_service: true, authenticated: false, anon: false });
  });

  it("YouTube data goes straight away: on disconnect, when the account or agency is archived, and the purge still works", async () => {
    const { youtubeConnections, webinars } = await import("../src/schema");
    const boss = await t.createUser("yt-boss@example.com");
    const { platformAdmins } = await import("../src/schema");
    await t.admin.insert(platformAdmins).values({ userId: boss, role: "admin" });
    const owner = await t.createUser("yt-owner@example.com");
    const agency = await as(owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('YT Agency', 'yt-agency') as id`))[0]!.id);
    const newSub = async (name: string) => (await as(owner, (tx) => tx.insert(subAccounts).values({ agencyId: agency, name }).returning({ id: subAccounts.id })))[0]!.id;
    const live = { broadcastId: "b1", streamId: "s1", watchUrl: "https://www.youtube.com/watch?v=b1", ingestionAddress: "rtmp://x", rtmpsAddress: null, encryptedStreamKey: "v1.k", createdAt: "2026-12-01" };
    const seed = async (sub: string) => {
      await t.admin.insert(youtubeConnections).values({ agencyId: agency, subAccountId: sub, channelId: "UC1", channelTitle: "Chan", encryptedRefreshToken: "v1.r" });
      const [own] = await t.admin.insert(webinars).values({ agencyId: agency, subAccountId: sub, title: "Live", youtube: live, videoUrl: live.watchUrl }).returning({ id: webinars.id });
      const [pasted] = await t.admin.insert(webinars).values({ agencyId: agency, subAccountId: sub, title: "Other", youtube: live, videoUrl: "https://vimeo.com/1" }).returning({ id: webinars.id });
      return [own!.id, pasted!.id] as const;
    };
    const state = async (sub: string, ids: readonly string[]) => ({
      connections: (await t.admin.select().from(youtubeConnections).where(eq(youtubeConnections.subAccountId, sub))).length,
      webinars: (await t.admin.select({ id: webinars.id, youtube: webinars.youtube, videoUrl: webinars.videoUrl }).from(webinars).where(eq(webinars.subAccountId, sub)))
        .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).map((w) => ({ youtube: w.youtube, videoUrl: w.videoUrl })),
    });
    const cleared = { connections: 0, webinars: [{ youtube: null, videoUrl: null }, { youtube: null, videoUrl: "https://vimeo.com/1" }] };

    // Disconnect (the connection row deleted as the admin): every webinar's broadcast goes, a pasted link stays.
    const a = await newSub("YT A");
    const aIds = await seed(a);
    await as(owner, (tx) => tx.delete(youtubeConnections).where(eq(youtubeConnections.subAccountId, a)));
    expect(await state(a, aIds)).toEqual(cleared);

    // Archiving a client account deletes its YouTube data at once, not after the restore window.
    const b = await newSub("YT B");
    const bIds = await seed(b);
    await as(owner, (tx) => tx.execute(sql`select app.archive_sub_account(${b}::uuid, 'YT B')`));
    expect(await state(b, bIds)).toEqual(cleared);

    // Archiving the agency does the same for all its client accounts; the purge then removes everything.
    const c = await newSub("YT C");
    const cIds = await seed(c);
    await as(boss, (tx) => tx.execute(sql`select app.archive_agency(${agency}::uuid, 'YT Agency')`));
    expect(await state(c, cIds)).toEqual(cleared);
    await seed(c); // even if something is left behind, the purge (cascade) still goes through
    await t.admin.update(agencies).set({ deletedAt: new Date(Date.now() - 7 * 86_400_000) }).where(eq(agencies.id, agency));
    await withService(t.admin, (tx) => tx.execute(sql`select app.purge_archived()`));
    expect(await t.admin.select().from(agencies).where(eq(agencies.id, agency))).toEqual([]);
    expect(await t.admin.select().from(youtubeConnections).where(eq(youtubeConnections.agencyId, agency))).toEqual([]);
    expect(await t.admin.select().from(webinars).where(eq(webinars.agencyId, agency))).toEqual([]);
  });
});

describe("client account roles (Team → Roles)", () => {
  const roleIdOf = async (key: string) => (await t.admin.execute<{ id: string }>(sql`select id from roles where key = ${key}`))[0]!.id;
  const visible = (userId: string, id: string) => as(userId, async (tx) => (await tx.execute(sql`select id from roles where id = ${id}::uuid`)).length === 1);

  it("an account's own roles are seen only in that account; agency client roles only by its client accounts; nothing for visitors", async () => {
    const member = await roleIdOf("sub_member");
    const own = await as(ids.clientAdmin, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_sub_account_role(${ids.subA1}::uuid, 'Front desk', ${member}::uuid, 'assigned') as id`))[0]!.id);
    const clientRole = await as(ids.ownerA, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_role(${ids.agencyA}::uuid, 'Agency closer', ${member}::uuid) as id`))[0]!.id);
    const staffSource = await roleIdOf("agency_staff");
    const staffRole = await as(ids.ownerA, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_role(${ids.agencyA}::uuid, 'Agency junior', ${staffSource}::uuid) as id`))[0]!.id);

    expect(await visible(ids.clientUser, own)).toBe(true);
    expect(await visible(ids.ownerA, own)).toBe(true);
    expect(await visible(ids.ownerB, own)).toBe(false);
    expect(await visible(ids.clientUser, clientRole)).toBe(true);
    expect(await visible(ids.ownerB, clientRole)).toBe(false);
    expect(await visible(ids.clientUser, staffRole)).toBe(false); // agency staff roles stay with the agency team
    expect(await as(ids.ownerB, (tx) => tx.execute(sql`select * from role_permissions where role_id = ${own}::uuid`))).toHaveLength(0);
    expect(await withAnon(t.admin, (tx) => tx.execute(sql`select id from roles where id = ${own}::uuid`)).catch(() => [])).toHaveLength(0);

    // No direct writes: only the checked functions change roles.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`insert into roles (level, agency_id, sub_account_id, name, rank) values ('sub_account', ${ids.agencyA}::uuid, ${ids.subA1}::uuid, 'Sneaky', 999)`)))).toBe("42501");
    expect(await as(ids.clientAdmin, (tx) => tx.execute(sql`update roles set rank = 999 where id = ${own}::uuid returning id`)).catch(() => [])).toHaveLength(0);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`insert into role_permissions (role_id, permission_key) values (${own}::uuid, 'settings.billing')`)))).toBe("42501");
    // A client account's role must belong to that account's agency (composite key), and only client-level, non-system.
    expect(await pgError(t.admin.execute(sql`insert into roles (level, agency_id, sub_account_id, name) values ('sub_account', ${ids.agencyB}::uuid, ${ids.subA1}::uuid, 'Cross')`))).toBe("23503");
    expect(await pgError(t.admin.execute(sql`insert into roles (level, agency_id, sub_account_id, name) values ('agency', ${ids.agencyA}::uuid, ${ids.subA1}::uuid, 'Wrong level')`))).toBe("23514");

    // Invitations can't carry another account's role, and the role is checked even on a direct insert.
    const [other] = await as(ids.ownerA, (tx) => tx.execute<{ id: string }>(sql`select app.create_sub_account_role(${ids.subA2}::uuid, 'Other desk', ${member}::uuid, null) as id`));
    expect(
      await pgError(
        as(ids.clientAdmin, (tx) =>
          tx.execute(sql`insert into invitations (agency_id, sub_account_id, email, sub_account_role, token_hash, invited_by, expires_at, role_id)
            values (${ids.agencyA}::uuid, ${ids.subA1}::uuid, 'x@example.com', 'user', 'h-roles-1', ${ids.clientAdmin}::uuid, now() + interval '1 day', ${other!.id}::uuid)`),
        ),
      ),
    ).toBe("22023");
    const ownerRole = await roleIdOf("sub_owner");
    expect(
      await pgError(
        as(ids.clientAdmin, (tx) =>
          tx.execute(sql`insert into invitations (agency_id, sub_account_id, email, sub_account_role, token_hash, invited_by, expires_at, role_id)
            values (${ids.agencyA}::uuid, ${ids.subA1}::uuid, 'y@example.com', 'user', 'h-roles-2', ${ids.clientAdmin}::uuid, now() + interval '1 day', ${ownerRole}::uuid)`),
        ),
      ),
    ).toBe("42501");
  });
});

describe("Library (docs/ONBOARDING-REVAMP.md §4, §9)", () => {
  // Its own agency, so the folder template doesn't reach the other tests' accounts.
  const L = {} as Record<"owner" | "staff" | "other" | "portal" | "contactsOnly" | "agency" | "sub1" | "sub2", string>;
  const template = [
    { key: "ads", name: "01 Ads", children: [{ key: "image_ads", name: "Image Ads", files: ["image_ads"] }] },
    { key: "client_assets", name: "02 Client Assets", children: [{ key: "logos", name: "Logos", files: ["brand"] }, { key: "coach", name: "Coach Images", files: ["coach_images"] }] },
    { key: "funnel", name: "03 Funnel", funnels: true },
    { key: "onboarding", name: "09 Onboarding", responses: true },
  ];

  beforeAll(async () => {
    const { agencyMembers } = await import("../src/schema");
    L.owner = await t.createUser("library-owner@example.com");
    L.staff = await t.createUser("library-staff@example.com");
    L.portal = await t.createUser("library-portal@example.com");
    L.contactsOnly = await t.createUser("library-contacts@example.com");
    L.agency = await as(L.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Library Agency', 'library-agency') as id`))[0]!.id);
    await t.admin.insert(agencyMembers).values({ agencyId: L.agency, userId: L.staff, role: "staff" });
    // "staff" rows map to Agency admin; this person gets Agency staff (no client_delivery.manage).
    await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null) where user_id = ${L.staff} and agency_id = ${L.agency}`);
    [L.sub1, L.sub2] = await as(L.owner, async (tx) =>
      (await tx.insert(subAccounts).values([{ agencyId: L.agency, name: "Lib One" }, { agencyId: L.agency, name: "Lib Two" }]).returning({ id: subAccounts.id })).map((r) => r.id) as [string, string],
    );
    await as(L.owner, (tx) =>
      tx.insert(subAccountMembers).values([
        { agencyId: L.agency, subAccountId: L.sub1, userId: L.portal, role: "user", modules: ["onboarding"] },
        { agencyId: L.agency, subAccountId: L.sub1, userId: L.contactsOnly, role: "user", modules: ["contacts"] },
      ]),
    );
  });

  const folders = (who: string, sub = L.sub1) =>
    as(who, async (tx) => {
      const { mediaFolders } = await import("../src/schema");
      return tx.select().from(mediaFolders).where(eq(mediaFolders.subAccountId, sub));
    });

  it("only agency people with Client delivery setup save the folder template; it is checked; the agency reads it", async () => {
    const { agencyDelivery } = await import("../src/schema");
    const row = { agencyId: L.agency, starter: null, libraryFolders: template };
    // Staff (no client_delivery.manage), the client, and another agency can't.
    expect(await pgError(as(L.staff, (tx) => tx.insert(agencyDelivery).values(row)))).toBe("42501");
    expect(await pgError(as(L.portal, (tx) => tx.insert(agencyDelivery).values(row)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(agencyDelivery).values(row)))).toBe("42501");
    // Bad templates: two levels only, unique names, known categories, one funnels tab.
    const bad = (libraryFolders: unknown) => pgError(as(L.owner, (tx) => tx.insert(agencyDelivery).values({ ...row, libraryFolders: libraryFolders as typeof template })));
    expect(await bad([{ key: "a", name: "A", children: [{ key: "b", name: "B", children: [{ key: "c", name: "C" }] }] }])).toBe("22023");
    expect(await bad([{ key: "a", name: "A" }, { key: "b", name: "a" }])).toBe("22023");
    expect(await bad([{ key: "a", name: "A", files: ["nope"] }])).toBe("22023");
    expect(await bad([{ key: "a", name: "A", funnels: true }, { key: "b", name: "B", funnels: true }])).toBe("22023");
    expect(await bad([{ key: "Bad Key", name: "A" }])).toBe("22023");
    expect(await bad([{ key: "a", name: "A/B" }])).toBe("22023");
    // The owner saves it; updated_by is the person.
    const [saved] = await as(L.owner, (tx) => tx.insert(agencyDelivery).values(row).returning());
    expect(saved!.updatedBy).toBe(L.owner);
    // The agency team reads it; the client and other agencies don't; staff can't change it.
    expect(await as(L.staff, (tx) => tx.select().from(agencyDelivery))).toHaveLength(1);
    expect(await as(L.portal, (tx) => tx.select().from(agencyDelivery))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(agencyDelivery).where(eq(agencyDelivery.agencyId, L.agency)))).toEqual([]);
    expect(await as(L.staff, (tx) => tx.update(agencyDelivery).set({ libraryFolders: [] }).where(eq(agencyDelivery.agencyId, L.agency)).returning())).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(agencyDelivery)))).toBe("42501");
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'agency_delivery' and agency_id = ${L.agency} and actor_user_id = ${L.owner}`);
    expect(audited[0]!.n).toBeGreaterThan(0);
  });

  it("existing accounts get the folders through \"apply\" (owners only); new accounts and new funnels get them on creation", async () => {
    const { funnels } = await import("../src/schema");
    expect(await folders(L.owner)).toEqual([]);
    // A custom top-level folder named like a template tab is adopted, not duplicated.
    await as(L.owner, async (tx) => {
      const { mediaFolders } = await import("../src/schema");
      await tx.insert(mediaFolders).values({ agencyId: L.agency, subAccountId: L.sub1, name: "01 ads", createdBy: L.owner });
    });
    expect(await pgError(as(L.staff, (tx) => tx.execute(sql`select app.library_apply_template_all(${L.agency})`)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.library_apply_template_all(${L.agency})`)))).toBe("42501");
    const [n] = await as(L.owner, (tx) => tx.execute<{ n: number }>(sql`select app.library_apply_template_all(${L.agency}) as n`));
    expect(n!.n).toBe(2);
    const keys = (await folders(L.owner)).map((f) => f.systemKey).sort();
    expect(keys).toEqual(["ads", "ads/image_ads", "client_assets", "client_assets/coach", "client_assets/logos", "funnel", "onboarding"]);
    expect((await folders(L.owner)).find((f) => f.systemKey === "ads")!.name).toBe("01 ads");
    // Applying again changes nothing.
    await as(L.owner, (tx) => tx.execute(sql`select app.library_apply_template_all(${L.agency})`));
    expect(await folders(L.owner)).toHaveLength(7);

    // A new client account starts with them.
    const [sub3] = await as(L.owner, (tx) => tx.insert(subAccounts).values({ agencyId: L.agency, name: "Lib Three" }).returning({ id: subAccounts.id }));
    expect(await folders(L.owner, sub3!.id)).toHaveLength(7);
    // A new funnel gets its folder inside the funnels tab.
    const [fu] = await as(L.owner, (tx) => tx.insert(funnels).values({ agencyId: L.agency, subAccountId: L.sub1, name: "March class", type: "free_webinar", settings: { eventStart: "2030-03-14T13:30:00Z" } }).returning());
    const all = await folders(L.owner);
    const funnelTab = all.find((f) => f.systemKey === "funnel")!;
    expect(all.find((f) => f.funnelId === fu!.id)).toMatchObject({ name: "March class", parentId: funnelTab.id, systemKey: null });
    // The responses tab and folder categories, for people with Library access only.
    const [resp] = await as(L.portal, (tx) => tx.execute<{ id: string | null }>(sql`select app.library_responses_folder(${L.sub1}) as id`));
    expect(resp!.id).toBe(all.find((f) => f.systemKey === "onboarding")!.id);
    const [none] = await as(L.contactsOnly, (tx) => tx.execute<{ id: string | null }>(sql`select app.library_responses_folder(${L.sub1}) as id`));
    expect(none!.id).toBeNull();
    const logos = all.find((f) => f.systemKey === "client_assets/logos")!;
    const cat = (who: string, id: string) => as(who, (tx) => tx.execute<{ c: string }>(sql`select app.library_folder_category(${id}) as c`)).then((r) => r[0]!.c);
    expect(await cat(L.portal, logos.id)).toBe("brand");
    expect(await cat(L.portal, funnelTab.id)).toBe("other");
    expect(await cat(ids.ownerB, logos.id)).toBe("other");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.library_folder_category(${logos.id})`)))).toBe("42501");
  });

  it("the client (Client onboarding) uses the Library: custom folders at any depth, fixed folders stay put", async () => {
    const { mediaFolders } = await import("../src/schema");
    const base = { agencyId: L.agency, subAccountId: L.sub1 };
    const all = await folders(L.portal);
    expect(all.length).toBe(8);
    const ads = all.find((f) => f.systemKey === "ads")!;
    const logos = all.find((f) => f.systemKey === "client_assets/logos")!;
    const add = (who: string, values: Partial<typeof mediaFolders.$inferInsert>) =>
      as(who, (tx) => tx.insert(mediaFolders).values({ ...base, name: "Folder", createdBy: who, ...values }).returning());

    // Custom folders, nested.
    const [shoot] = await add(L.portal, { name: "2025 shoot", parentId: logos.id });
    const [picks] = await add(L.portal, { name: "Picks", parentId: shoot!.id });
    const [deeper] = await add(L.portal, { name: "Final", parentId: picks!.id });
    expect(deeper).toBeTruthy();
    // Names: unique among siblings (case-insensitive), no slash.
    expect(await pgError(add(L.portal, { name: "picks", parentId: shoot!.id }))).toBe("23505");
    expect(await pgError(add(L.portal, { name: "a/b" }))).toBe("23514");
    // People can't make fixed, funnel or hidden folders, or add them as someone else.
    expect(await pgError(add(L.portal, { name: "Fake", systemKey: "fake" }))).toBe("42501");
    expect(await pgError(add(L.portal, { name: "Hidden", hidden: true }))).toBe("42501");
    expect(await pgError(as(L.portal, (tx) => tx.insert(mediaFolders).values({ ...base, name: "As owner", createdBy: L.owner })))).toBe("42501");
    // Another account's folder can't be a parent.
    const other = (await folders(L.owner, L.sub2)).find((f) => f.systemKey === "ads")!;
    expect(await pgError(add(L.owner, { name: "Cross", parentId: other.id }))).toBe("23503");

    // Custom folders: renamed and moved by anyone with access, never into themselves; hidden only by the agency.
    expect(await as(L.portal, (tx) => tx.update(mediaFolders).set({ name: "Shoot 2025" }).where(eq(mediaFolders.id, shoot!.id)).returning())).toHaveLength(1);
    expect(await as(L.portal, (tx) => tx.update(mediaFolders).set({ parentId: ads.id }).where(eq(mediaFolders.id, shoot!.id)).returning())).toHaveLength(1);
    expect(await pgError(as(L.portal, (tx) => tx.update(mediaFolders).set({ parentId: deeper!.id }).where(eq(mediaFolders.id, shoot!.id))))).toBe("23514");
    expect(await pgError(as(L.portal, (tx) => tx.update(mediaFolders).set({ hidden: true }).where(eq(mediaFolders.id, shoot!.id))))).toBe("42501");
    expect(await as(L.staff, (tx) => tx.update(mediaFolders).set({ hidden: true }).where(eq(mediaFolders.id, deeper!.id)).returning())).toHaveLength(1);

    // Fixed folders: never moved or deleted; renamed or hidden by agency people only.
    expect(await pgError(as(L.owner, (tx) => tx.update(mediaFolders).set({ parentId: ads.id }).where(eq(mediaFolders.id, logos.id))))).toBe("42501");
    expect(await pgError(as(L.portal, (tx) => tx.update(mediaFolders).set({ name: "My ads" }).where(eq(mediaFolders.id, ads.id))))).toBe("42501");
    expect(await pgError(as(L.portal, (tx) => tx.update(mediaFolders).set({ hidden: true }).where(eq(mediaFolders.id, ads.id))))).toBe("42501");
    expect(await as(L.staff, (tx) => tx.update(mediaFolders).set({ name: "01 Meta Ads" }).where(eq(mediaFolders.id, ads.id)).returning())).toHaveLength(1);
    expect(await as(L.owner, (tx) => tx.delete(mediaFolders).where(eq(mediaFolders.id, logos.id)).returning())).toEqual([]);
    // Only the database's template functions set the fixed key.
    expect(await pgError(as(L.owner, (tx) => tx.execute(sql`update media_folders set system_key = 'x' where id = ${shoot!.id}`)))).toBe("42501");

    // Only empty folders are deleted.
    expect(await pgError(as(L.portal, (tx) => tx.delete(mediaFolders).where(eq(mediaFolders.id, shoot!.id))))).toBe("23503");
    expect(await as(L.portal, (tx) => tx.delete(mediaFolders).where(eq(mediaFolders.id, deeper!.id)).returning())).toHaveLength(1);

    // People without the Library, and other agencies, see and add nothing.
    expect(await folders(L.contactsOnly)).toEqual([]);
    expect(await folders(ids.ownerB)).toEqual([]);
    expect(await pgError(add(L.contactsOnly, { name: "Nope" }))).toBe("42501");
    expect(await pgError(add(ids.ownerB, { name: "Nope" }))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(mediaFolders)))).toBe("42501");
  });

  it("files are filed automatically, moved between folders, and a folder with files can't be deleted", async () => {
    const { mediaAssets, mediaFolders } = await import("../src/schema");
    const base = { agencyId: L.agency, subAccountId: L.sub1 };
    const all = await folders(L.owner);
    const id = (key: string) => all.find((f) => f.systemKey === key)!.id;
    const file = (who: string, values: Partial<typeof mediaAssets.$inferInsert>) =>
      as(who, (tx) =>
        tx.insert(mediaAssets).values({ ...base, folder: "brand", name: "f", path: `${L.sub1}/brand/${crypto.randomUUID()}.png`, mime: "image/png", sizeBytes: 10, createdBy: who, ...values }).returning(),
      );

    // Auto-filing: by category (template "files"), else the funnel's folder, else Unfiled.
    const [logo] = await file(L.portal, { tags: ["onboarding", "logo"] });
    expect(logo!.folderId).toBe(id("client_assets/logos"));
    const [photo] = await file(L.portal, { folder: "coach_images" });
    expect(photo!.folderId).toBe(id("client_assets/coach"));
    const [loose] = await file(L.owner, { folder: "social" });
    expect(loose!.folderId).toBeNull();
    const fu = all.find((f) => f.funnelId)!;
    const [funnelFile] = await as(L.owner, async (tx) =>
      tx.insert(mediaAssets).values({ ...base, folder: "other", funnelId: fu.funnelId, name: "hero", path: `${L.sub1}/other/${crypto.randomUUID()}.png`, mime: "image/png", sizeBytes: 1, createdBy: L.owner }).returning(),
    );
    expect(funnelFile!.folderId).toBe(fu.id);
    // A folder picked by the person wins.
    const [picked] = await file(L.portal, { folderId: id("ads/image_ads") });
    expect(picked!.folderId).toBe(id("ads/image_ads"));

    // Documents go in the private library bucket only; images in media only.
    const [pdf] = await file(L.portal, { mime: "application/pdf", bucket: "library", path: `${L.sub1}/docs/${crypto.randomUUID()}.pdf`, folderId: id("onboarding") });
    expect(pdf).toBeTruthy();
    expect(await pgError(file(L.portal, { mime: "application/pdf" }))).toBe("23514");
    // Any type can be kept privately (docs/R2.md "File types"); only pictures and videos browsers show are public.
    expect(await pgError(file(L.portal, { mime: "text/html" }))).toBe("23514");
    expect(await pgError(file(L.portal, { mime: "image/svg+xml" }))).toBe("23514");
    // Plain uploads only, as themselves.
    expect(await pgError(file(L.portal, { generated: true }))).toBe("42501");
    expect(await pgError(as(L.portal, (tx) => tx.insert(mediaAssets).values({ ...base, folder: "brand", name: "x", path: `${L.sub1}/brand/x.png`, mime: "image/png", sizeBytes: 1, createdBy: L.owner })))).toBe("42501");

    // Moves: the client and the team, within the account only.
    expect(await as(L.portal, (tx) => tx.update(mediaAssets).set({ folderId: id("ads") }).where(eq(mediaAssets.id, logo!.id)).returning())).toHaveLength(1);
    expect(await as(L.owner, (tx) => tx.update(mediaAssets).set({ folderId: null }).where(eq(mediaAssets.id, logo!.id)).returning())).toHaveLength(1);
    const otherAds = (await folders(L.owner, L.sub2)).find((f) => f.systemKey === "ads")!;
    expect(await pgError(as(L.owner, (tx) => tx.update(mediaAssets).set({ folderId: otherAds.id }).where(eq(mediaAssets.id, logo!.id))))).toBe("23503");
    expect(await as(L.contactsOnly, (tx) => tx.update(mediaAssets).set({ folderId: id("ads") }).where(eq(mediaAssets.id, logo!.id)).returning())).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(mediaAssets).where(eq(mediaAssets.subAccountId, L.sub1)))).toEqual([]);

    // A folder with a live file can't go; once the file is archived it can, and the file goes to Unfiled.
    const [box] = await as(L.portal, (tx) => tx.insert(mediaFolders).values({ ...base, name: "Box", createdBy: L.portal }).returning());
    const [inBox] = await file(L.portal, { folderId: box!.id });
    expect(await pgError(as(L.portal, (tx) => tx.delete(mediaFolders).where(eq(mediaFolders.id, box!.id))))).toBe("23503");
    await as(L.portal, (tx) => tx.update(mediaAssets).set({ deletedAt: new Date() }).where(eq(mediaAssets.id, inBox!.id)));
    expect(await as(L.portal, (tx) => tx.delete(mediaFolders).where(eq(mediaFolders.id, box!.id)).returning())).toHaveLength(1);
    const [after] = await t.admin.select().from(mediaAssets).where(eq(mediaAssets.id, inBox!.id));
    expect(after!.folderId).toBeNull();

    // Storage: the same Library rule for both buckets' paths (storage.objects isn't in the test database).
    const can = (who: string, sub: string) => as(who, (tx) => tx.execute<{ ok: boolean }>(sql`select app.library_can(${sub}) as ok`)).then((r) => r[0]!.ok);
    expect(await can(L.portal, L.sub1)).toBe(true);
    expect(await can(L.portal, L.sub2)).toBe(false);
    expect(await can(L.contactsOnly, L.sub1)).toBe(false);
    expect(await can(ids.ownerB, L.sub1)).toBe(false);
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.library_can(${L.sub1})`)))).toBe("42501");
  });

  it("account types (§6): managed by default; agency owners/admins switch; self-managed accounts get no fixed folders", async () => {
    const { mediaFolders } = await import("../src/schema");
    const mgmt = async (sub: string) => (await t.admin.select({ m: subAccounts.management }).from(subAccounts).where(eq(subAccounts.id, sub)))[0]!.m;
    const set = (who: string, sub: string, m: string | null) => as(who, (tx) => tx.execute(sql`select app.set_sub_account_management(${sub}, ${m})`));
    expect(await mgmt(L.sub2)).toBe("managed");
    // Only through the function: the column can't be updated directly, and it has a check.
    expect(await pgError(as(L.owner, (tx) => tx.update(subAccounts).set({ management: "self" }).where(eq(subAccounts.id, L.sub2))))).toBe("42501");
    expect(await pgError(t.admin.update(subAccounts).set({ management: "nobody" }).where(eq(subAccounts.id, L.sub2)))).toBe("23514");
    // Only agency people who can create client accounts: not staff, the client, or another agency.
    expect(await pgError(set(L.staff, L.sub2, "self"))).toBe("42501");
    expect(await pgError(set(L.portal, L.sub1, "self"))).toBe("42501");
    expect(await pgError(set(ids.ownerB, L.sub2, "self"))).toBe("42501");
    expect(await pgError(set(L.owner, L.sub2, "both"))).toBe("22023");
    expect(await pgError(set(L.owner, L.sub2, null))).toBe("22023");
    expect(await pgError(set(L.owner, "00000000-0000-4000-8000-000000000000", "self"))).toBe("P0002");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.set_sub_account_management(${L.sub2}, 'self')`)))).toBe("42501");

    // To self-managed: the fixed folders become ordinary ones (nothing deleted, hidden ones shown).
    const before = await folders(L.owner, L.sub2);
    expect(before.some((f) => f.systemKey)).toBe(true);
    await set(L.owner, L.sub2, "self");
    expect(await mgmt(L.sub2)).toBe("self");
    const after = await folders(L.owner, L.sub2);
    expect(after).toHaveLength(before.length);
    expect(after.filter((f) => f.systemKey || f.hidden)).toEqual([]);
    // Ordinary folders now: renamed and deleted like any other.
    const ads = after.find((f) => f.name === "01 Ads")!;
    expect(await as(L.owner, (tx) => tx.update(mediaFolders).set({ name: "My Ads" }).where(eq(mediaFolders.id, ads.id)).returning())).toHaveLength(1);
    // The template skips it, one by one and for the whole agency.
    await t.admin.execute(sql`select app.library_apply_template(${L.sub2})`);
    const [n] = await as(L.owner, (tx) => tx.execute<{ n: number }>(sql`select app.library_apply_template_all(${L.agency}) as n`));
    expect(n!.n).toBe(2); // Lib One and Lib Three, not Lib Two
    expect((await folders(L.owner, L.sub2)).filter((f) => f.systemKey)).toEqual([]);
    // A new self-managed account starts with no folders, whether inserted with the type or through onboarding's setting.
    const [own] = await as(L.owner, (tx) => tx.insert(subAccounts).values({ agencyId: L.agency, name: "Lib Self", management: "self" }).returning({ id: subAccounts.id }));
    expect(await folders(L.owner, own!.id)).toEqual([]);
    const viaSetting = await as(L.owner, async (tx) => {
      await tx.execute(sql`select set_config('app.new_account_management', 'self', true)`);
      return (await tx.insert(subAccounts).values({ agencyId: L.agency, name: "Lib Self Two" }).returning({ id: subAccounts.id, management: subAccounts.management }))[0]!;
    });
    expect(viaSetting.management).toBe("self");
    expect(await folders(L.owner, viaSetting.id)).toEqual([]);
    // Unchanged is fine (no-op).
    await set(L.owner, L.sub2, "self");

    // Back to managed: the template is applied again and adopts same-named folders.
    await set(L.owner, L.sub2, "managed");
    const back = await folders(L.owner, L.sub2);
    expect(back.find((f) => f.systemKey === "client_assets")!.id).toBe(after.find((f) => f.name === "02 Client Assets")!.id);
    expect(back.filter((f) => f.parentId === null && f.systemKey === "ads")).toHaveLength(1);
    expect(back.find((f) => f.id === ads.id)!.systemKey).toBeNull(); // renamed, so not adopted; a fresh "01 Ads" was added
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'sub_accounts' and entity_id = ${L.sub2} and actor_user_id = ${L.owner} and action = 'update'`);
    expect(audited[0]!.n).toBeGreaterThan(0);
  });

  it("deleting a client account takes its folders and files with it", async () => {
    const { mediaFolders } = await import("../src/schema");
    await t.admin.delete(subAccounts).where(eq(subAccounts.id, L.sub1));
    expect(await t.admin.select().from(mediaFolders).where(eq(mediaFolders.subAccountId, L.sub1))).toEqual([]);
  });
});

describe("funnel types per agency (docs/ONBOARDING-REVAMP.md §9)", () => {
  const F = {} as Record<"owner" | "staff" | "client" | "agency" | "sub", string>;
  const phases: import("../src/schema").FunnelTemplatePhase[] = [{ name: "Build", dueAfter: "approval", dueDays: 5, tasks: [{ name: "Build the page", owner: "team" }, { name: "Approve it", owner: "client", isApproval: true, taskKey: "approve_copy" }] }];

  beforeAll(async () => {
    const { agencyMembers } = await import("../src/schema");
    F.owner = await t.createUser("funnels-owner@example.com");
    F.staff = await t.createUser("funnels-staff@example.com");
    F.client = await t.createUser("funnels-client@example.com");
    F.agency = await as(F.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Funnel Types Agency', 'funnel-types-agency') as id`))[0]!.id);
    await t.admin.insert(agencyMembers).values({ agencyId: F.agency, userId: F.staff, role: "staff" });
    await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null) where user_id = ${F.staff} and agency_id = ${F.agency}`);
    [F.sub] = await as(F.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId: F.agency, name: "Funnel Client" }).returning({ id: subAccounts.id })).map((r) => r.id) as [string]);
    await as(F.owner, (tx) => tx.insert(subAccountMembers).values({ agencyId: F.agency, subAccountId: F.sub, userId: F.client, role: "user", modules: ["onboarding"] }));
  });

  const setType = (who: string, type: string | null) => as(who, (tx) => tx.execute(sql`select app.set_funnel_type(${F.sub}, ${type})`));

  it("before the agency customises, accounts pick from the built-in list", async () => {
    await setType(F.owner, "vsl_call");
    expect(await pgError(setType(F.owner, "agency_workshop"))).toBe("22023");
    expect(await pgError(setType(F.owner, "Not A Key"))).toBe("22023");
  });

  it("only people with Client delivery setup add and change types; keys and templates are checked; the team reads them", async () => {
    const { agencyFunnelTypes } = await import("../src/schema");
    const row = { agencyId: F.agency, key: "vsl_call", name: "VSL call", projectName: "VSL Call Funnel", template: phases };
    expect(await pgError(as(F.staff, (tx) => tx.insert(agencyFunnelTypes).values(row)))).toBe("42501");
    expect(await pgError(as(F.client, (tx) => tx.insert(agencyFunnelTypes).values(row)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(agencyFunnelTypes).values(row)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.insert(agencyFunnelTypes).values(row)))).toBe("42501");
    // New keys start with agency_ (built-in ones may be copied); names, builder type and the template are checked.
    const bad = (patch: Record<string, unknown>) => pgError(as(F.owner, (tx) => tx.insert(agencyFunnelTypes).values({ ...row, key: "agency_bad", ...patch } as typeof row)));
    expect(await bad({ key: "workshop" })).toBe("22023");
    expect(await bad({ name: " " })).toBe("22023");
    expect(await bad({ builderType: "Not valid" })).toBe("22023");
    expect(await bad({ template: [{ name: "", tasks: [] }] })).toBe("22023");
    expect(await bad({ template: [{ name: "P", tasks: [{ name: "T", owner: "nobody" }] }] })).toBe("22023");
    expect(await bad({ template: [{ name: "P", dueDays: 400, tasks: [] }] })).toBe("22023");
    expect(await bad({ template: [{ name: "P", dueAfter: "launch", tasks: [] }] })).toBe("22023");
    expect(await bad({ template: [{ name: "P", tasks: [{ name: "T", owner: "client", isOnboarding: true }] }] })).toBe("22023");
    expect(await bad({ template: [{ name: "P", tasks: [{ name: "T", owner: "team", taskKey: "Bad Key" }] }] })).toBe("22023");
    // The owner adds the built-in one and an own one; updated_by is the person.
    const [vsl] = await as(F.owner, (tx) => tx.insert(agencyFunnelTypes).values(row).returning());
    expect(vsl!.updatedBy).toBe(F.owner);
    await as(F.owner, (tx) => tx.insert(agencyFunnelTypes).values({ ...row, key: "agency_workshop", name: "Workshop", projectName: "Workshop Funnel", position: 1 }));
    expect(await pgError(as(F.owner, (tx) => tx.insert(agencyFunnelTypes).values({ ...row, key: "agency_workshop" })))).toBe("23505");
    // A key never changes (the column can't even be updated); renaming changes the name.
    expect(await pgError(as(F.owner, (tx) => tx.update(agencyFunnelTypes).set({ key: "agency_other" }).where(eq(agencyFunnelTypes.id, vsl!.id))))).toBe("42501");
    expect(await pgError(t.admin.update(agencyFunnelTypes).set({ key: "agency_other" }).where(eq(agencyFunnelTypes.id, vsl!.id)))).toBe("22023");
    expect(await as(F.owner, (tx) => tx.update(agencyFunnelTypes).set({ name: "VSL booking" }).where(eq(agencyFunnelTypes.id, vsl!.id)).returning())).toHaveLength(1);
    // The agency team reads them; the client and other agencies don't; staff can't change them; no deletes.
    expect(await as(F.staff, (tx) => tx.select().from(agencyFunnelTypes).where(eq(agencyFunnelTypes.agencyId, F.agency)))).toHaveLength(2);
    expect(await as(F.client, (tx) => tx.select().from(agencyFunnelTypes))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(agencyFunnelTypes).where(eq(agencyFunnelTypes.agencyId, F.agency)))).toEqual([]);
    expect(await as(F.staff, (tx) => tx.update(agencyFunnelTypes).set({ name: "X" }).where(eq(agencyFunnelTypes.agencyId, F.agency)).returning())).toEqual([]);
    expect(await pgError(as(F.owner, (tx) => tx.delete(agencyFunnelTypes).where(eq(agencyFunnelTypes.id, vsl!.id))))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(agencyFunnelTypes)))).toBe("42501");
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'agency_funnel_types' and agency_id = ${F.agency} and actor_user_id = ${F.owner}`);
    expect(audited[0]!.n).toBeGreaterThanOrEqual(3);
  });

  it("once customised, accounts pick the agency's live types; the account keeps an archived one; everyone in the account reads its name", async () => {
    const { agencyFunnelTypes } = await import("../src/schema");
    // Built-in keys the agency didn't copy are gone; its own key works.
    expect(await pgError(setType(F.owner, "cam"))).toBe("22023");
    await setType(F.owner, "agency_workshop");
    const name = (who: string) => as(who, (tx) => tx.execute<{ name: string | null }>(sql`select app.funnel_type_name(${F.sub}) as name`)).then((r) => r[0]!.name);
    expect(await name(F.client)).toBe("Workshop");
    expect(await name(F.staff)).toBe("Workshop");
    expect(await name(ids.ownerB)).toBeNull();
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.funnel_type_name(${F.sub})`)))).toBe("42501");
    // Archived: no new picks, but the account on it may keep it.
    await as(F.owner, (tx) => tx.update(agencyFunnelTypes).set({ archivedAt: new Date() }).where(and(eq(agencyFunnelTypes.agencyId, F.agency), eq(agencyFunnelTypes.key, "agency_workshop"))));
    await setType(F.owner, "agency_workshop");
    await setType(F.owner, "vsl_call");
    expect(await pgError(setType(F.owner, "agency_workshop"))).toBe("22023");
    await setType(F.owner, null);
    // Only people who can edit projects there set it.
    expect(await pgError(setType(F.client, "vsl_call"))).toBe("42501");
  });
});

describe("onboarding steps per agency (docs/ONBOARDING-REVAMP.md §9)", () => {
  const O = {} as Record<"owner" | "staff" | "client" | "agency" | "sub", string>;

  beforeAll(async () => {
    const { agencyMembers } = await import("../src/schema");
    O.owner = await t.createUser("steps-owner@example.com");
    O.staff = await t.createUser("steps-staff@example.com");
    O.client = await t.createUser("steps-client@example.com");
    O.agency = await as(O.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Steps Agency', 'steps-agency') as id`))[0]!.id);
    await t.admin.insert(agencyMembers).values({ agencyId: O.agency, userId: O.staff, role: "staff" });
    await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null) where user_id = ${O.staff} and agency_id = ${O.agency}`);
    [O.sub] = await as(O.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId: O.agency, name: "Steps Client" }).returning({ id: subAccounts.id })).map((r) => r.id) as [string]);
    await as(O.owner, (tx) => tx.insert(subAccountMembers).values({ agencyId: O.agency, subAccountId: O.sub, userId: O.client, role: "user", modules: ["onboarding"] }));
  });

  const steps = [
    { key: "fill_worksheet", kind: "form", name: "Fill in the form", required: true },
    { key: "step_kickoff", kind: "link", name: "Book the kickoff call", required: true, url: "https://cal.example.com/kickoff" },
    { key: "step_contract", kind: "custom", name: "Sign the contract", required: false, help: "We email it to you." },
  ];
  const read = (who: string) => as(who, async (tx) => (await tx.execute<{ s: unknown }>(sql`select app.account_onboarding_steps(${O.sub}) as s`))[0]!.s);

  it("only people with Client delivery setup change the steps; every step is checked; the account's people read them", async () => {
    const { agencyDelivery } = await import("../src/schema");
    await as(O.owner, (tx) => tx.insert(agencyDelivery).values({ agencyId: O.agency }));
    expect(await read(O.client)).toBeNull(); // the built-in steps
    const set = (who: string, value: unknown) => as(who, (tx) => tx.update(agencyDelivery).set({ onboardingSteps: value as never }).where(eq(agencyDelivery.agencyId, O.agency)).returning());
    expect(await set(O.staff, steps)).toEqual([]);
    expect(await set(O.client, steps)).toEqual([]);
    expect(await set(ids.ownerB, steps)).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.update(agencyDelivery).set({ onboardingSteps: steps as never })))).toBe("42501");

    const bad = (value: unknown) => pgError(set(O.owner, value));
    expect(await bad([{ ...steps[0], key: "worksheet" }])).toBe("22023"); // built-in kinds keep their key
    expect(await bad([{ ...steps[1], key: "kickoff" }])).toBe("22023"); // own steps are step_<slug>
    expect(await bad([steps[0], steps[0]])).toBe("22023");
    expect(await bad([{ ...steps[1], url: "http://insecure.example.com" }])).toBe("22023");
    expect(await bad([{ ...steps[2], url: "https://example.com" }])).toBe("22023");
    expect(await bad([{ ...steps[2], name: " " }])).toBe("22023");
    expect(await bad([{ ...steps[2], required: "yes" }])).toBe("22023");
    expect(await bad([{ ...steps[2], kind: "video" }])).toBe("22023");
    expect(await bad([{ ...steps[2], extra: 1 }])).toBe("22023");
    expect(await bad([{ ...steps[2], help: "x".repeat(501) }])).toBe("22023");
    expect(await bad(Array.from({ length: 31 }, (_, i) => ({ key: `step_s${i}`, kind: "custom", name: `S${i}`, required: true })))).toBe("22023");
    expect(await bad({ not: "a list" })).toBe("22023");

    expect(await set(O.owner, steps)).toHaveLength(1);
    expect(await read(O.client)).toEqual(steps);
    expect(await read(O.staff)).toEqual(steps);
    expect(await read(ids.ownerB)).toBeNull(); // another agency gets nothing
    expect(await withAnon(t.admin, (tx) => tx.execute(sql`select app.account_onboarding_steps(${O.sub})`)).catch((e: { cause?: { code?: string } }) => e.cause?.code)).toBe("42501");
    // Back to the built-in steps; audited.
    expect(await set(O.owner, null)).toHaveLength(1);
    const audit = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'agency_delivery' and agency_id = ${O.agency} and actor_user_id = ${O.owner}`);
    expect(audit[0]!.n).toBeGreaterThanOrEqual(3);
  });
});

describe("onboarding form per agency (docs/ONBOARDING-REVAMP.md §9)", () => {
  const F = {} as Record<"owner" | "staff" | "client" | "agency" | "sub", string>;

  beforeAll(async () => {
    const { agencyMembers } = await import("../src/schema");
    F.owner = await t.createUser("form-owner@example.com");
    F.staff = await t.createUser("form-staff@example.com");
    F.client = await t.createUser("form-client@example.com");
    F.agency = await as(F.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Form Agency', 'form-agency') as id`))[0]!.id);
    await t.admin.insert(agencyMembers).values({ agencyId: F.agency, userId: F.staff, role: "staff" });
    await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null) where user_id = ${F.staff} and agency_id = ${F.agency}`);
    [F.sub] = await as(F.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId: F.agency, name: "Form Client" }).returning({ id: subAccounts.id })).map((r) => r.id) as [string]);
    await as(F.owner, (tx) => tx.insert(subAccountMembers).values({ agencyId: F.agency, subAccountId: F.sub, userId: F.client, role: "user", modules: ["onboarding"] }));
  });

  const form = [
    { key: "contact", title: "About you", fields: [{ key: "firstName", label: "Your first name", kind: "text", counted: true }] },
    { key: "domain", title: "Domain", fields: [{ key: "loginId", label: "Login", kind: "secret", counted: true }] },
    {
      key: "sec_goals",
      title: "Your goals",
      description: "What you want from us.",
      fields: [
        { key: "f_goal", label: "Main goal", kind: "textarea", counted: true, placeholder: "e.g. 50 calls a month" },
        { key: "f_channels", label: "Where you sell", kind: "multiselect", counted: false, options: [{ value: "instagram", label: "Instagram" }, { value: "youtube", label: "YouTube" }] },
        { key: "f_team", label: "Your team", kind: "table", counted: false, columns: [{ key: "name", label: "Name" }], maxRows: 5 },
      ],
    },
  ];
  const read = (who: string) => as(who, async (tx) => (await tx.execute<{ f: unknown }>(sql`select app.account_intake_form(${F.sub}) as f`))[0]!.f);

  it("only people with Client delivery setup change the form; every section and question is checked; the account's people read it", async () => {
    const { agencyDelivery } = await import("../src/schema");
    await as(F.owner, (tx) => tx.insert(agencyDelivery).values({ agencyId: F.agency }));
    expect(await read(F.client)).toBeNull(); // the built-in form
    const set = (who: string, value: unknown) => as(who, (tx) => tx.update(agencyDelivery).set({ intakeForm: value as never }).where(eq(agencyDelivery.agencyId, F.agency)).returning());
    expect(await set(F.staff, form)).toEqual([]);
    expect(await set(F.client, form)).toEqual([]);
    expect(await set(ids.ownerB, form)).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.update(agencyDelivery).set({ intakeForm: form as never })))).toBe("42501");

    const goals = form[2]!;
    const q = (field: Record<string, unknown>) => [{ ...goals, fields: [field] }];
    const bad = (value: unknown) => pgError(set(F.owner, value));
    expect(await bad({ not: "a list" })).toBe("22023");
    expect(await bad([{ ...goals, key: "goals" }])).toBe("22023"); // own sections are sec_<slug>
    expect(await bad([goals, goals])).toBe("22023");
    expect(await bad([{ ...goals, title: " " }])).toBe("22023");
    expect(await bad([{ ...goals, extra: 1 }])).toBe("22023");
    expect(await bad(q({ key: "goal", label: "Goal", kind: "text", counted: true }))).toBe("22023"); // own questions are f_<slug>
    expect(await bad(q({ key: "f_x", label: "X", kind: "upload", counted: true }))).toBe("22023");
    expect(await bad(q({ key: "f_x", label: "X", kind: "text", counted: "yes" }))).toBe("22023");
    expect(await bad(q({ key: "f_x", label: "X", kind: "text", counted: true, help: "x".repeat(501) }))).toBe("22023");
    // Logins only in the built-in domain and payment sections.
    expect(await bad(q({ key: "f_pw", label: "Password", kind: "secret", counted: true }))).toBe("22023");
    expect(await bad([{ key: "contact", title: "About you", fields: [{ key: "password", label: "Password", kind: "secret", counted: true }] }])).toBe("22023");
    // Choices and tables.
    expect(await bad(q({ key: "f_c", label: "C", kind: "select", counted: false }))).toBe("22023");
    expect(await bad(q({ key: "f_c", label: "C", kind: "select", counted: false, options: [{ value: "a", label: "A" }, { value: "a", label: "B" }] }))).toBe("22023");
    expect(await bad(q({ key: "f_c", label: "C", kind: "text", counted: false, options: [{ value: "a", label: "A" }] }))).toBe("22023");
    expect(await bad(q({ key: "f_t", label: "T", kind: "table", counted: false, columns: [{ key: "a", label: "A" }], maxRows: 51 }))).toBe("22023");
    expect(await bad(q({ key: "f_t", label: "T", kind: "table", counted: false }))).toBe("22023");
    expect(await bad(Array.from({ length: 31 }, (_, i) => ({ key: `sec_s${i}`, title: `S${i}`, fields: [] })))).toBe("22023");

    expect(await set(F.owner, form)).toHaveLength(1);
    expect(await read(F.client)).toEqual(form);
    expect(await read(F.staff)).toEqual(form);
    expect(await read(ids.ownerB)).toBeNull(); // another agency gets nothing
    expect(await withAnon(t.admin, (tx) => tx.execute(sql`select app.account_intake_form(${F.sub})`)).catch((e: { cause?: { code?: string } }) => e.cause?.code)).toBe("42501");
    // Back to the built-in form; audited.
    expect(await set(F.owner, null)).toHaveLength(1);
    const audit = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'agency_delivery' and agency_id = ${F.agency} and actor_user_id = ${F.owner}`);
    expect(audit[0]!.n).toBeGreaterThanOrEqual(3);
  });
});

describe("client onboarding intake", () => {
  it("the client and the team read and fill the answers; nobody else does", async () => {
    const { clientIntake } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const portal = await t.createUser("intake-portal@example.com");
    await as(ids.ownerA, (tx) => tx.insert(subAccountMembers).values({ ...base, userId: portal, role: "user", modules: ["onboarding"] }));

    // A client with the onboarding module starts it, as themselves only.
    expect(await pgError(as(portal, (tx) => tx.insert(clientIntake).values({ ...base, answers: { contact: { firstName: "Asha" } }, updatedBy: ids.ownerA })))).toBe("42501");
    const [row] = await as(portal, (tx) => tx.insert(clientIntake).values({ ...base, answers: { contact: { firstName: "Asha" } }, status: "in_progress", completion: 5, updatedBy: portal }).returning());
    expect(row).toMatchObject({ status: "in_progress", completion: 5 });
    // The team sees and corrects it; the client sees the change.
    expect(await as(ids.ownerA, (tx) => tx.update(clientIntake).set({ completion: 6, updatedBy: ids.ownerA }).where(eq(clientIntake.id, row!.id)).returning())).toHaveLength(1);
    expect((await as(portal, (tx) => tx.select().from(clientIntake)))[0]).toMatchObject({ completion: 6 });
    // Without onboarding or projects: nothing. Another agency, visitors: nothing, and no writes.
    expect(await as(ids.clientUser, (tx) => tx.select().from(clientIntake))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.update(clientIntake).set({ completion: 0, updatedBy: ids.clientUser }).returning())).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(clientIntake))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(clientIntake).values({ ...base, updatedBy: ids.ownerB })))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(clientIntake)))).toBe("42501");
    // One per account; a client can't delete it, the agency can.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(clientIntake).values({ ...base, updatedBy: ids.ownerA })))).toBe("23505");
    expect(await as(portal, (tx) => tx.delete(clientIntake).returning())).toEqual([]);
    // Changes are audited (which columns, not the answers).
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "client_intake"), eq(auditLog.entityId, row!.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["insert", "update"]);
    expect(JSON.stringify(audits)).not.toContain("Asha");
    expect(await as(ids.ownerA, (tx) => tx.delete(clientIntake).where(eq(clientIntake.id, row!.id)).returning())).toHaveLength(1);
  });

  it("shared logins: the client saves them but can't read them back; only agency owners and admins can", async () => {
    const { clientIntakeSecrets, memberships, agencyMembers: am } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const save = (who: string, kind: string, sealed: string | null, sub = ids.subA1) => as(who, (tx) => tx.execute(sql`select app.save_intake_secret(${sub}::uuid, ${kind}, ${sealed})`));
    const readable = (who: string) => as(who, async (tx) => (await tx.select({ kind: clientIntakeSecrets.kind, value: clientIntakeSecrets.encryptedValue }).from(clientIntakeSecrets)).map((r) => `${r.kind}=${r.value}`).sort());
    const saved = (who: string) => as(who, async (tx) => (await tx.execute<{ kind: string }>(sql`select kind from app.intake_secrets_saved(${ids.subA1}::uuid)`)).map((r) => r.kind));

    // Agency staff: an admin and a manager (added as staff, then given those roles).
    const admin = await t.createUser("intake-agency-admin@example.com");
    const manager = await t.createUser("intake-agency-manager@example.com");
    await t.admin.insert(am).values([{ agencyId: ids.agencyA, userId: admin, role: "staff" }, { agencyId: ids.agencyA, userId: manager, role: "staff" }]);
    const roleId = async (key: string) => (await t.admin.execute<{ id: string }>(sql`select id from roles where key = ${key} and is_system`))[0]!.id;
    await t.admin.update(memberships).set({ roleId: await roleId("agency_admin") }).where(and(eq(memberships.userId, admin), eq(memberships.agencyId, ids.agencyA)));
    await t.admin.update(memberships).set({ roleId: await roleId("agency_manager") }).where(and(eq(memberships.userId, manager), eq(memberships.agencyId, ids.agencyA)));

    // The client account's admin saves logins (sealed by the app; the database only takes sealed values).
    await save(ids.clientAdmin, "domain_login", "v1.aaa.bbb.ccc");
    await save(ids.clientAdmin, "domain_password", "v1.ddd.eee.fff");
    expect(await pgError(save(ids.clientAdmin, "domain_password", "hunter2"))).toBe("22023");
    expect(await pgError(save(ids.clientAdmin, "bank_pin", "v1.x.y.z"))).toBe("22023");
    // ...and can't read them back, not even through a direct write (none are granted).
    expect(await readable(ids.clientAdmin)).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(clientIntakeSecrets).values({ ...base, kind: "gateway_login", encryptedValue: "v1.a.b.c" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(clientIntakeSecrets).set({ encryptedValue: "v1.a.b.c" })))).toBe("42501");
    // Both sides see which logins are saved, never the values.
    expect(await saved(ids.clientAdmin)).toEqual(["domain_login", "domain_password"]);
    expect(await saved(ids.ownerA)).toEqual(["domain_login", "domain_password"]);
    // Agency owner and admin read them; a manager, a client member, another agency and visitors don't.
    expect(await readable(ids.ownerA)).toEqual(["domain_login=v1.aaa.bbb.ccc", "domain_password=v1.ddd.eee.fff"]);
    expect(await readable(admin)).toEqual(["domain_login=v1.aaa.bbb.ccc", "domain_password=v1.ddd.eee.fff"]);
    expect(await readable(manager)).toEqual([]);
    expect(await readable(ids.clientUser)).toEqual([]);
    expect(await readable(ids.ownerB)).toEqual([]);
    expect(await saved(ids.ownerB)).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(clientIntakeSecrets)))).toBe("42501");
    // Saving needs the onboarding form: a client member without it and another agency are refused.
    expect(await pgError(save(ids.clientUser, "gateway_login", "v1.a.b.c"))).toBe("42501");
    expect(await pgError(save(ids.ownerB, "gateway_login", "v1.a.b.c"))).toBe("42501");
    // A new value replaces the old one; an empty one removes it.
    await save(ids.clientAdmin, "domain_login", "v1.new.new.new");
    await save(ids.clientAdmin, "domain_password", "");
    expect(await readable(ids.ownerA)).toEqual(["domain_login=v1.new.new.new"]);
    // The audit log names the change, never the value.
    const audits = await t.admin.select().from(auditLog).where(eq(auditLog.entityType, "client_intake_secrets"));
    expect(audits.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(audits)).not.toMatch(/v1\.(aaa|ddd|new)/);
    // Client-side roles never hold the key (it's an agency-level permission).
    const clientRoles = await t.admin.execute<{ key: string }>(sql`select r.key from roles r join role_permissions rp on rp.role_id = r.id where rp.permission_key = 'onboarding.view_secrets' order by 1`);
    expect(clientRoles.map((r) => r.key)).toEqual(["agency_admin", "agency_owner"]);
    await save(ids.ownerA, "domain_login", null);
  });
});

describe("custom reports", () => {
  it("everyone with Reporting reads them and saves their own; the author or an admin changes them; audited", async () => {
    const { customReports } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const reporter = await t.createUser("custom-reports-reporter@example.com");
    await as(ids.ownerA, (tx) => tx.insert(subAccountMembers).values({ ...base, userId: reporter, role: "user", modules: ["reporting"] }));
    const definition = { source: "contacts", groupBy: "source" };

    const [mine] = await as(reporter, (tx) => tx.insert(customReports).values({ ...base, name: "Mine", definition, createdBy: reporter }).returning());
    const [admins] = await as(ids.clientAdmin, (tx) => tx.insert(customReports).values({ ...base, name: "Admin's", definition, createdBy: ids.clientAdmin }).returning());
    // Can't save one in someone else's name.
    expect(await pgError(as(reporter, (tx) => tx.insert(customReports).values({ ...base, name: "Forged", definition, createdBy: ids.clientAdmin })))).toBe("42501");
    expect(await as(reporter, (tx) => tx.select().from(customReports))).toHaveLength(2);
    // The reporter changes their own, not the admin's; the admin changes both.
    expect(await as(reporter, (tx) => tx.update(customReports).set({ name: "Mine 2" }).where(eq(customReports.id, mine!.id)).returning())).toHaveLength(1);
    expect(await as(reporter, (tx) => tx.update(customReports).set({ name: "Taken" }).where(eq(customReports.id, admins!.id)).returning())).toEqual([]);
    expect(await as(reporter, (tx) => tx.delete(customReports).where(eq(customReports.id, admins!.id)).returning())).toEqual([]);
    expect(await as(ids.ownerA, (tx) => tx.update(customReports).set({ name: "Renamed" }).where(eq(customReports.id, mine!.id)).returning())).toHaveLength(1);
    // Without Reporting, from another agency, signed out: nothing.
    expect(await as(ids.clientUser, (tx) => tx.select().from(customReports))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(customReports))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(customReports).values({ ...base, name: "B", definition, createdBy: ids.ownerB })))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(customReports)))).toBe("42501");
    // The database checks the shape.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(customReports).values({ ...base, name: " ", definition, createdBy: ids.ownerA })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(customReports).values({ ...base, name: "No source", definition: { groupBy: "day" }, createdBy: ids.ownerA })))).toBe("23514");
    // Audited; updated_at moves.
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "custom_reports"), eq(auditLog.entityId, mine!.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["insert", "update", "update"]);
    const [after] = await t.admin.select().from(customReports).where(eq(customReports.id, mine!.id));
    expect(+after!.updatedAt).toBeGreaterThanOrEqual(+mine!.updatedAt);
    expect(await as(ids.clientAdmin, (tx) => tx.delete(customReports).where(eq(customReports.id, mine!.id)).returning())).toHaveLength(1);
    expect(await as(reporter, (tx) => tx.delete(customReports).where(eq(customReports.id, admins!.id)).returning())).toEqual([]);
  });
});

describe("contact call log", () => {
  it("people with Contacts log calls for contacts they can see; only the logger or an admin changes one; others see nothing", async () => {
    const { contactCalls, contacts } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [c] = await t.admin.insert(contacts).values({ ...base, firstName: "Caller" }).returning();
    const call = { ...base, contactId: c!.id, outcome: "connected" };

    // Logged as yourself only.
    const [mine] = await as(ids.clientUser, (tx) => tx.insert(contactCalls).values({ ...call, loggedBy: ids.clientUser }).returning());
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(contactCalls).values({ ...call, loggedBy: ids.clientAdmin })))).toBe("42501");
    const [admins] = await as(ids.clientAdmin, (tx) => tx.insert(contactCalls).values({ ...call, loggedBy: ids.clientAdmin, durationSeconds: 120 }).returning());
    expect(await as(ids.clientUser, (tx) => tx.select().from(contactCalls))).toHaveLength(2);
    // Someone else's call: not the member's to change; an admin changes anyone's.
    expect(await as(ids.clientUser, (tx) => tx.update(contactCalls).set({ notes: "x" }).where(eq(contactCalls.id, admins!.id)).returning())).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.delete(contactCalls).where(eq(contactCalls.id, admins!.id)).returning())).toEqual([]);
    expect(await as(ids.clientAdmin, (tx) => tx.update(contactCalls).set({ notes: "Checked" }).where(eq(contactCalls.id, mine!.id)).returning())).toHaveLength(1);
    // The database checks what a call can be.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(contactCalls).values({ ...call, loggedBy: ids.clientAdmin, outcome: "hung_up" })))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(contactCalls).values({ ...call, loggedBy: ids.clientAdmin, durationSeconds: -5 })))).toBe("23514");
    // Another agency, signed out, without the Contacts module: nothing.
    expect(await as(ids.ownerB, (tx) => tx.select().from(contactCalls))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(contactCalls).values({ ...call, loggedBy: ids.ownerB })))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(contactCalls)))).toBe("42501");
    await t.admin.update(subAccountMembers).set({ modules: [] }).where(eq(subAccountMembers.userId, ids.clientUser));
    try {
      expect(await as(ids.clientUser, (tx) => tx.select().from(contactCalls))).toEqual([]);
    } finally {
      await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(eq(subAccountMembers.userId, ids.clientUser));
    }
    // Audited.
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "contact_calls"), eq(auditLog.entityId, mine!.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["insert", "update"]);
    // Deleting the contact deletes its calls.
    await t.admin.delete(contacts).where(eq(contacts.id, c!.id));
    expect(await t.admin.select().from(contactCalls).where(eq(contactCalls.contactId, c!.id))).toEqual([]);
  });
});

describe("contact files", () => {
  it("people with Contacts see a contact's files; adding and removing need Edit contacts, in their own name and the contact's folder", async () => {
    const { contactFiles, contacts, memberships } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [c] = await t.admin.insert(contacts).values({ ...base, firstName: "Filer" }).returning();
    const [dup] = await t.admin.insert(contacts).values({ ...base, firstName: "Filer dup" }).returning();
    const folder = `${ids.subA1}/${c!.id}/`;
    const file = (by: string, extra: Partial<typeof contactFiles.$inferInsert> = {}) => ({
      ...base, contactId: c!.id, path: `${folder}${crypto.randomUUID()}/brief.pdf`, name: "brief.pdf", sizeBytes: 1200, mimeType: "application/pdf", uploadedBy: by, ...extra,
    });

    const [mine] = await as(ids.clientUser, (tx) => tx.insert(contactFiles).values(file(ids.clientUser)).returning());
    // In someone else's name, outside the contact's folder, or climbing out of it: refused.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(contactFiles).values(file(ids.clientAdmin))))).toBe("42501");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(contactFiles).values(file(ids.clientUser, { path: `${ids.subA1}/${dup!.id}/x/brief.pdf` }))))).toBe("42501");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(contactFiles).values(file(ids.clientUser, { path: `${folder}../../x/brief.pdf` }))))).toBe("42501");
    // The database checks the shape.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(contactFiles).values(file(ids.clientUser, { sizeBytes: 0 }))))).toBe("23514");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(contactFiles).values(file(ids.clientUser, { sizeBytes: 26214401 }))))).toBe("23514");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(contactFiles).values(file(ids.clientUser, { name: "" }))))).toBe("23514");
    const [admins] = await as(ids.clientAdmin, (tx) => tx.insert(contactFiles).values(file(ids.clientAdmin)).returning());
    expect(await as(ids.clientUser, (tx) => tx.select().from(contactFiles))).toHaveLength(2);
    // Files can't be changed, only removed.
    expect(await pgError(as(ids.clientUser, (tx) => tx.update(contactFiles).set({ name: "x.pdf" }).where(eq(contactFiles.id, mine!.id))))).toBe("42501");

    // The Storage rules' helpers: the folder's contact, and whether the person's own read lists the path.
    const pathContact = (user: string, path: string) =>
      as(user, async (tx) => (await tx.execute<{ c: string | null }>(sql`select app.contact_file_path_contact(${path}) as c`))[0]!.c);
    const listed = (user: string, path: string) =>
      as(user, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.contact_file_listed(${path}) as ok`))[0]!.ok);
    expect(await pathContact(ids.clientUser, mine!.path)).toBe(c!.id);
    expect(await pathContact(ids.clientUser, `${ids.subA2}/${c!.id}/x/a.pdf`)).toBeNull();
    expect(await pathContact(ids.clientUser, `${ids.subA1}/not-a-uuid/a.pdf`)).toBeNull();
    expect(await pathContact(ids.clientUser, "nothing")).toBeNull();
    expect(await listed(ids.clientUser, mine!.path)).toBe(true);
    expect(await listed(ids.ownerB, mine!.path)).toBe(false);

    // Without Edit contacts: read-only.
    const [m] = await t.admin.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, ids.clientUser), eq(memberships.subAccountId, ids.subA1)));
    const [before] = await t.admin.execute<{ effect: string }>(sql`select effect from public.membership_overrides where membership_id = ${m!.id} and permission_key = 'contacts.edit'`);
    await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'contacts.edit', 'deny')
      on conflict (membership_id, permission_key) do update set effect = 'deny'`);
    try {
      expect(await as(ids.clientUser, (tx) => tx.select({ id: contactFiles.id }).from(contactFiles))).toHaveLength(2);
      expect(await pgError(as(ids.clientUser, (tx) => tx.insert(contactFiles).values(file(ids.clientUser))))).toBe("42501");
      expect(await as(ids.clientUser, (tx) => tx.delete(contactFiles).where(eq(contactFiles.id, admins!.id)).returning())).toEqual([]);
    } finally {
      if (before) await t.admin.execute(sql`update public.membership_overrides set effect = ${before.effect} where membership_id = ${m!.id} and permission_key = 'contacts.edit'`);
      else await t.admin.execute(sql`delete from public.membership_overrides where membership_id = ${m!.id} and permission_key = 'contacts.edit'`);
    }

    // Another agency, signed out, without the Contacts module: nothing.
    expect(await as(ids.ownerB, (tx) => tx.select().from(contactFiles))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(contactFiles).values(file(ids.ownerB))))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.delete(contactFiles).returning())).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(contactFiles)))).toBe("42501");
    await t.admin.update(subAccountMembers).set({ modules: [] }).where(eq(subAccountMembers.userId, ids.clientUser));
    try {
      expect(await as(ids.clientUser, (tx) => tx.select().from(contactFiles))).toEqual([]);
      expect(await pathContact(ids.clientUser, mine!.path)).toBeNull();
    } finally {
      await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(eq(subAccountMembers.userId, ids.clientUser));
    }

    // An editor removes anyone's file; audited.
    expect(await as(ids.clientUser, (tx) => tx.delete(contactFiles).where(eq(contactFiles.id, admins!.id)).returning())).toHaveLength(1);
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "contact_files"), eq(auditLog.entityId, admins!.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["delete", "insert"]);

    // Merging keeps the duplicate's files on the contact that stays; they stay readable at their old path.
    const [dupFile] = await t.admin.insert(contactFiles).values(file(ids.clientAdmin, { contactId: dup!.id, path: `${ids.subA1}/${dup!.id}/${crypto.randomUUID()}/id.png`, name: "id.png", mimeType: "image/png" })).returning();
    await as(ids.clientAdmin, (tx) => tx.execute(sql`select app.merge_contacts(${c!.id}::uuid, ${dup!.id}::uuid)`));
    const [moved] = await t.admin.select().from(contactFiles).where(eq(contactFiles.id, dupFile!.id));
    expect(moved!.contactId).toBe(c!.id);
    expect(await listed(ids.clientUser, dupFile!.path)).toBe(true);

    // Deleting the contact deletes its files' rows (the jobs tick sweeps the Storage files).
    await t.admin.delete(contacts).where(eq(contacts.id, c!.id));
    expect(await t.admin.select().from(contactFiles).where(eq(contactFiles.contactId, c!.id))).toEqual([]);
    const fn = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('authenticated', 'app.orphan_storage_files(int)', 'execute') as ok`);
    expect(fn[0]!.ok).toBe(false);
  });
});

describe("library storage and Google Drive imports", () => {
  const GB = 1024 ** 3;
  const one = async <T extends Record<string, unknown>>(p: Promise<Iterable<T>>) => [...(await p)][0]!;
  const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
  const asset = (sub: string, extra: Record<string, unknown> = {}) => ({ agencyId: ids.agencyA, subAccountId: sub, folder: "other", name: "a.zip", bucket: "library", storage: "r2", path: `${sub}/uploads/${crypto.randomUUID()}.zip`, mime: "application/zip", sizeBytes: 10, createdBy: ids.ownerA, ...extra }) as typeof mediaAssets.$inferInsert;
  const setLimit = (user: string, sub: string, bytes: number | null) => as(user, (tx) => tx.execute(sql`select app.set_sub_account_storage_limit(${sub}::uuid, ${bytes}::bigint)`));
  const status = (user: string, sub: string) => as(user, async (tx) => one(tx.execute<{ used_bytes: string; archived_bytes: string; limit_bytes: string | null }>(sql`select * from app.storage_status(${sub}::uuid)`)));

  it("keeps files up to 20 GB of any type privately, and only pictures and videos browsers show in the public bucket", async () => {
    const add = (v: Record<string, unknown>) => as(ids.ownerA, (tx) => tx.insert(mediaAssets).values(asset(ids.subA2, v)).returning());
    const [big] = await add({ sizeBytes: 20 * GB, mime: "video/x-matroska", name: "course.mkv" });
    expect(big!.sizeBytes).toBe(20 * GB);
    // Nothing a browser could run is ever in the public bucket.
    for (const mime of ["text/html", "image/svg+xml", "application/zip", "application/javascript", "application/pdf"]) expect(await pgError(add({ bucket: "media", mime }))).toBe("23514");
    expect(await pgError(add({ mime: "not a type" }))).toBe("23514");
    expect(await add({ bucket: "media", mime: "video/webm", path: `${ids.subA2}/other/a.webm` })).toHaveLength(1);
    await t.admin.delete(mediaAssets).where(eq(mediaAssets.subAccountId, ids.subA2));
  });

  it("storage limits: a client's own, else its plan's, else none; set only by whoever manages the plans", async () => {
    // No limit by default.
    expect((await status(ids.ownerA, ids.subA2)).limit_bytes).toBeNull();
    expect(await pgError(setLimit(ids.clientAdmin, ids.subA1, GB))).toBe("42501");
    expect(await pgError(setLimit(ids.ownerB, ids.subA1, GB))).toBe("42501");
    expect(await pgError(setLimit(ids.ownerA, ids.subA2, 0))).toBe("22023");

    const plan = await one(as(ids.ownerA, (tx) => tx.execute<{ id: string }>(sql`select app.save_client_plan(${ids.agencyA}::uuid, null, 'Storage plan', 0, 'INR', 'month') as id`)));
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.set_plan_storage_limit(${plan.id}::uuid, 1000)`)))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.set_plan_storage_limit(${plan.id}::uuid, 1000)`));
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.set_sub_account_plan(${ids.subA2}::uuid, ${plan.id}::uuid)`));
    expect((await status(ids.ownerA, ids.subA2)).limit_bytes).toBe("1000");
    await setLimit(ids.ownerA, ids.subA2, 100);

    const put = (size: number, extra = {}) => as(ids.ownerA, (tx) => tx.insert(mediaAssets).values(asset(ids.subA2, { sizeBytes: size, ...extra })).returning());
    const [first] = await put(60);
    const [c] = await t.admin.insert(contacts).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, firstName: "Storage" }).returning();
    const contactFile = (size: number) => as(ids.ownerA, (tx) => tx.insert(contactFiles).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, contactId: c!.id, path: `${ids.subA2}/${c!.id}/${crypto.randomUUID()}.pdf`, storage: "r2", name: "a.pdf", sizeBytes: size, mimeType: "application/pdf", uploadedBy: ids.ownerA }).returning());
    const [file] = await contactFile(30);
    expect(await status(ids.ownerA, ids.subA2)).toMatchObject({ used_bytes: "90", archived_bytes: "0", limit_bytes: "100" });
    // Contact files and Library files share the limit.
    expect(await pgError(put(11))).toBe("22023");
    expect(await pgError(contactFile(11))).toBe("22023");
    expect(await put(10)).toHaveLength(1);
    // Archiving makes room; bringing it back needs the room again.
    await as(ids.ownerA, (tx) => tx.update(mediaAssets).set({ deletedAt: new Date() }).where(eq(mediaAssets.id, first!.id)));
    expect(await status(ids.ownerA, ids.subA2)).toMatchObject({ used_bytes: "40", archived_bytes: "60" });
    const [second] = await put(60);
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(mediaAssets).set({ deletedAt: null }).where(eq(mediaAssets.id, first!.id))))).toBe("22023");
    // Renaming a file never trips the limit, even after it was lowered.
    await setLimit(ids.ownerA, ids.subA2, 1);
    expect(await as(ids.ownerA, (tx) => tx.update(mediaAssets).set({ name: "b.zip" }).where(eq(mediaAssets.id, second!.id)).returning())).toHaveLength(1);

    const rows = await as(ids.ownerA, (tx) => tx.execute<{ sub_account_id: string; library_bytes: string; contact_bytes: string; archived_bytes: string; own_limit: string; plan_limit: string }>(sql`select * from app.agency_storage(${ids.agencyA}::uuid)`));
    expect([...rows].find((r) => r.sub_account_id === ids.subA2)).toMatchObject({ library_bytes: "70", contact_bytes: "30", archived_bytes: "60", own_limit: "1", plan_limit: "1000" });
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select * from app.agency_storage(${ids.agencyA}::uuid)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select * from app.agency_storage(${ids.agencyA}::uuid)`)))).toBe("42501");
    expect(await pgError(status(ids.ownerB, ids.subA2))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.storage_status(${ids.subA2}::uuid)`)))).toBe("42501");

    // A contact's R2 file is queued for removal, also when only the contact is deleted; nobody signed in sees the queue.
    await t.admin.delete(contacts).where(eq(contacts.id, c!.id));
    const due = () => service((tx) => tx.execute<{ p: string }>(sql`select p from app.storage_trash_due(100) p`));
    expect([...(await due())].map((r) => r.p)).toContain(file!.path);
    for (const q of [sql`select * from public.storage_trash`, sql`select app.storage_trash_due(1)`, sql`select app.storage_trash_done(array['x'])`]) expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
    await service((tx) => tx.execute(sql`select app.storage_trash_done(array[${file!.path}])`));
    expect([...(await due())].map((r) => r.p)).not.toContain(file!.path);

    await setLimit(ids.ownerA, ids.subA2, null);
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.set_sub_account_plan(${ids.subA2}::uuid, null)`));
    await t.admin.delete(mediaAssets).where(eq(mediaAssets.subAccountId, ids.subA2));
  });

  it("Drive connections: only the person's own, and never the token", async () => {
    const save = (user: string, email: string) => as(user, (tx) => tx.execute(sql`select app.save_drive_connection(${email}, 'sealed')`));
    await save(ids.ownerA, "Team@Example.com");
    await save(ids.ownerB, "other@example.com");
    const seen = await as(ids.ownerA, (tx) => tx.execute<{ google_email: string }>(sql`select google_email from public.drive_connections`));
    expect([...seen]).toEqual([{ google_email: "team@example.com" }]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select refresh_token_encrypted from public.drive_connections`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.drive_token(${ids.ownerA}::uuid)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`insert into public.drive_connections (user_id, google_email, refresh_token_encrypted) values (${ids.ownerA}, 'x@example.com', 'x')`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`update public.drive_connections set google_email = 'x@example.com'`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.save_drive_connection('a@example.com', 'x')`)))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.execute(sql`delete from public.drive_connections`));
    expect([...(await t.admin.execute<{ user_id: string }>(sql`select user_id from public.drive_connections`))]).toEqual([{ user_id: ids.ownerB }]);
    await save(ids.ownerA, "team@example.com");
  });

  it("Drive imports: started by the agency's team, worked by the server only, resumable and safe to run again", async () => {
    const insert = (user: string, sub: string, extra: Record<string, unknown> = {}) =>
      as(user, async (tx) => {
        const v = { createdBy: user, googleEmail: "team@example.com", folderId: null, ...extra } as { createdBy: string; googleEmail: string; folderId: string | null };
        return [...(await tx.execute<{ id: string }>(sql`insert into public.drive_import_jobs (agency_id, sub_account_id, created_by, google_email, folder_id, sources)
          values (${ids.agencyA}, ${sub}, ${v.createdBy}, ${v.googleEmail}, ${v.folderId}, '[{"id":"f1","name":"Course","folder":true}]'::jsonb) returning id`))];
      });
    // The client's own people (even admins), other agencies, someone else's name or Google account, another account's folder: refused.
    expect(await pgError(insert(ids.clientAdmin, ids.subA1))).toBe("42501");
    expect(await pgError(insert(ids.ownerB, ids.subA1))).toBe("42501");
    expect(await pgError(insert(ids.ownerA, ids.subA1, { createdBy: ids.clientAdmin }))).toBe("42501");
    expect(await pgError(insert(ids.ownerA, ids.subA1, { googleEmail: "other@example.com" }))).toBe("42501");
    const [elsewhere] = await t.admin.insert(mediaFolders).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, name: "Elsewhere" }).returning();
    expect(["42501", "23503"]).toContain(await pgError(insert(ids.ownerA, ids.subA1, { folderId: elsewhere!.id })));
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`insert into public.drive_import_jobs (agency_id, sub_account_id, created_by, google_email, sources, status) values (${ids.agencyA}, ${ids.subA1}, ${ids.ownerA}, 'team@example.com', '[]'::jsonb, 'copying')`)))).toBe("42501");

    const [job] = await insert(ids.ownerA, ids.subA1);
    expect(await as(ids.clientAdmin, (tx) => tx.select({ id: driveImportJobs.id }).from(driveImportJobs))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select({ id: driveImportJobs.id }).from(driveImportJobs))).toEqual([]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(driveImportJobs).set({ status: "done" }).where(eq(driveImportJobs.id, job!.id))))).toBe("42501");
    for (const q of [
      sql`select * from app.drive_claim_job('me')`,
      sql`select app.drive_heartbeat(${job!.id}::uuid, 'me')`,
      sql`select app.drive_ensure_folder(${job!.id}::uuid, 'me', array['x'])`,
      sql`select app.drive_add_items(${job!.id}::uuid, 'me', '[]')`,
      sql`select app.drive_scan_done(${job!.id}::uuid, 'me')`,
      sql`select * from app.drive_next_item(${job!.id}::uuid, 'me')`,
      sql`select app.drive_item_progress(${job!.id}::uuid, 'me', 'p', 'u', 1)`,
      sql`select app.drive_room(${job!.id}::uuid, 1)`,
      sql`select app.drive_item_copied(${job!.id}::uuid, 'me', 'p', 'n', 'a/b', 'library', 1, null, null)`,
      sql`select app.drive_item_stop(${job!.id}::uuid, 'me', 'failed', 'x')`,
      sql`select app.drive_finish_job(${job!.id}::uuid, 'me')`,
      sql`select app.drive_others_waiting(${job!.id}::uuid)`,
      sql`select app.drive_release_job(${job!.id}::uuid, 'me')`,
      sql`select app.drive_connection_error(${ids.ownerB}::uuid, 'x')`,
      sql`select app.drive_user_can_add(${ids.subA1}::uuid, ${ids.ownerA}::uuid)`,
    ]) expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");

    type Item = { id: string; drive_file_id: string; path: string | null; upload_id: string | null; bytes_done: string };
    const claim = (w: string) => service(async (tx) => [...(await tx.execute<{ id: string }>(sql`select * from app.drive_claim_job(${w})`))]);
    const next = (id: string, w: string) => service(async (tx) => [...(await tx.execute<Item>(sql`select * from app.drive_next_item(${id}::uuid, ${w})`))][0]);
    const add = (id: string, w: string, items: object[]) => service(async (tx) => (await one(tx.execute<{ n: number }>(sql`select app.drive_add_items(${id}::uuid, ${w}, ${JSON.stringify(items)}::jsonb) as n`))).n);
    const file = (id: string, version = "v1", extra = {}) => ({ id, name: `${id}.zip`, folder_path: "Course", folder_id: null, mime: "application/zip", version, size: 100, ...extra });
    const copied = (id: string, w: string, path: string) => service((tx) => tx.execute(sql`select app.drive_item_copied(${id}::uuid, ${w}, ${path}, 'x.zip', 'application/zip', 'library', 100, null, null)`));

    expect((await claim("w1"))[0]!.id).toBe(job!.id);
    // Held by one worker at a time.
    expect(await claim("w2")).toEqual([]);
    expect(await pgError(add(job!.id, "w2", [file("a")]))).toBe("55000");
    const folder = () => service((tx) => one(tx.execute<{ id: string }>(sql`select app.drive_ensure_folder(${job!.id}::uuid, 'w1', array['Course', 'Week 1/2', '  ']) as id`)));
    const made = await folder();
    expect(await folder()).toEqual(made);
    const chain = await t.admin.execute<{ name: string }>(sql`with recursive up as (select * from public.media_folders where id = ${made.id}::uuid union all select f.* from public.media_folders f join up on f.id = up.parent_id) select name from up`);
    expect([...chain].map((r) => r.name)).toEqual(["Folder", "Week 1-2", "Course"]);

    expect(await add(job!.id, "w1", [file("a", "v1", { folder_id: made.id }), file("b"), file("c", "v1", { skip: "A Google Form can't be copied" }), file("d")])).toBe(4);
    expect(await add(job!.id, "w1", [file("a")])).toBe(0);
    await service((tx) => tx.execute(sql`select app.drive_scan_done(${job!.id}::uuid, 'w1')`));
    // Files of one list have the same time, and then any of them comes first.
    await t.admin.execute(sql`update public.drive_import_items set created_at = created_at - interval '1 second' where job_id = ${job!.id}::uuid and drive_file_id = 'a'`);
    const a = (await next(job!.id, "w1"))!;
    expect(a.drive_file_id).toBe("a");
    await service((tx) => tx.execute(sql`select app.drive_item_progress(${a.id}::uuid, 'w1', ${`${ids.subA1}/drive/a.zip`}, 'up-1', 50)`));
    // The worker died: another takes over once the hold ran out, with what arrived.
    await t.admin.update(driveImportJobs).set({ leaseUntil: new Date(Date.now() - 1000) }).where(eq(driveImportJobs.id, job!.id));
    expect((await claim("w2"))[0]!.id).toBe(job!.id);
    expect(await pgError(copied(a.id, "w1", `${ids.subA1}/drive/a.zip`))).toBe("55000");
    const items: Item[] = [];
    for (let i; (i = await next(job!.id, "w2")); ) items.push(i);
    expect(items.map((i) => i.drive_file_id).sort()).toEqual(["a", "b", "d"]);
    expect(items.find((i) => i.id === a.id)).toMatchObject({ upload_id: "up-1", bytes_done: "50" });
    const byId = (id: string) => items.find((i) => i.drive_file_id === id)!;
    // Only inside the account's own files.
    expect(await pgError(copied(byId("a").id, "w2", `${ids.subB1}/drive/a.zip`))).toBe("22023");
    // The path the upload was recorded at, and no other (a late answer from an earlier try).
    expect(await pgError(copied(byId("a").id, "w2", `${ids.subA1}/drive/elsewhere.zip`))).toBe("55000");
    // Sent several times, at once or after a lost answer: one Library row, and the same answer.
    const same3 = await Promise.all([1, 2, 3].map(() => copied(byId("a").id, "w2", `${ids.subA1}/drive/a.zip`)));
    const ids3 = [...same3, await copied(byId("a").id, "w2", `${ids.subA1}/drive/a.zip`)].map((r) => Object.values(r[0]!)[0]);
    expect(new Set(ids3).size).toBe(1);
    expect(await t.admin.select({ id: mediaAssets.id }).from(mediaAssets).where(eq(mediaAssets.path, `${ids.subA1}/drive/a.zip`))).toEqual([{ id: ids3[0] }]);
    // Steps of one import and its heartbeat don't wait for each other.
    await service(async (tx) => {
      await tx.execute(sql`select app.drive_add_items(${job!.id}::uuid, 'w2', '[]'::jsonb)`);
      const beat = await service(async (other) => {
        await other.execute(sql`select set_config('lock_timeout', '500', true)`);
        await other.execute(sql`select app.drive_add_items(${job!.id}::uuid, 'w2', '[]'::jsonb)`);
        return one(other.execute<{ ok: boolean }>(sql`select app.drive_heartbeat(${job!.id}::uuid, 'w2') as ok`));
      });
      expect(beat.ok).toBe(true);
    });
    const [row] = await t.admin.select().from(mediaAssets).where(eq(mediaAssets.path, `${ids.subA1}/drive/a.zip`));
    expect(row).toMatchObject({ folderId: made.id, createdBy: ids.ownerA, bucket: "library", storage: "r2" });
    // Over the account's limit: said before copying, and refused at the end.
    await setLimit(ids.ownerA, ids.subA1, Number((await status(ids.ownerA, ids.subA1)).used_bytes) + 50);
    const room = await one(service((tx) => tx.execute<{ why: string | null }>(sql`select app.drive_room(${job!.id}::uuid, 100) as why`)));
    expect(room.why).toMatch(/storage limit/);
    expect(await pgError(copied(byId("b").id, "w2", `${ids.subA1}/drive/b.zip`))).toBe("22023");
    await setLimit(ids.ownerA, ids.subA1, null);
    const stop = (id: string, retry: boolean) => service(async (tx) => (await one(tx.execute<{ s: string }>(sql`select app.drive_item_stop(${id}::uuid, 'w2', 'failed', 'Google was busy', ${retry}) as s`))).s);
    expect(await stop(byId("b").id, true)).toBe("pending");
    expect(await stop(byId("d").id, false)).toBe("failed");
    await service((tx) => tx.execute(sql`select app.drive_finish_job(${job!.id}::uuid, 'w2')`));
    expect(await as(ids.clientAdmin, (tx) => tx.select({ id: driveImportItems.id }).from(driveImportItems))).toEqual([]);
    const [done] = await as(ids.ownerA, (tx) => tx.select({ status: driveImportJobs.status }).from(driveImportJobs).where(eq(driveImportJobs.id, job!.id)));
    expect(done!.status).toBe("done");

    // Again: the unchanged file is skipped, a changed one comes in, and one deleted from the Library comes back.
    const again = async (version: string) => {
      const [j] = await insert(ids.ownerA, ids.subA1);
      await claim("w3");
      await add(j!.id, "w3", [file("a", version)]);
      const got = await next(j!.id, "w3");
      const [it] = await as(ids.ownerA, (tx) => tx.select().from(driveImportItems).where(eq(driveImportItems.jobId, j!.id)));
      await as(ids.ownerA, (tx) => tx.execute(sql`select app.drive_cancel_import(${j!.id}::uuid)`));
      return { got: !!got, item: it!, id: j!.id };
    };
    const same = await again("v1");
    expect(same.got).toBe(false);
    expect(same.item).toMatchObject({ status: "skipped", reason: expect.stringMatching(/^Already in the Library, unchanged/) });
    expect((await again("v2")).got).toBe(true);
    await t.admin.update(mediaAssets).set({ deletedAt: new Date() }).where(eq(mediaAssets.id, row!.id));
    const back = await again("v1");
    expect(back.got).toBe(true);
    // Stopped: the worker's hold ends at once; only the team can stop one.
    expect((await one(service((tx) => tx.execute<{ ok: boolean }>(sql`select app.drive_heartbeat(${back.id}::uuid, 'w3') as ok`)))).ok).toBe(false);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.drive_cancel_import(${back.id}::uuid)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.drive_cancel_import(${back.id}::uuid)`)))).toBe("42501");
    const [audited] = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "drive_import_jobs"), eq(auditLog.entityId, back.id), eq(auditLog.action, "insert")));
    expect(audited).toBeTruthy();

    // The same file twice (another import recorded it while this one was copying): no second Library row, and this
    // copy's bytes go to the trash.
    const [twin] = await insert(ids.ownerA, ids.subA1);
    await claim("w5");
    await add(twin!.id, "w5", [file("twin")]);
    const mine = (await next(twin!.id, "w5"))!;
    const [earlier] = await t.admin.insert(mediaAssets).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "twin.zip", bucket: "library", storage: "r2", path: `${ids.subA1}/drive/twin-1.zip`, mime: "application/zip", sizeBytes: 100 }).returning();
    await t.admin.execute(sql`update public.drive_import_items set drive_file_id = 'twin', version = 'v1', status = 'copied', media_asset_id = ${earlier!.id}::uuid where id = ${byId("d").id}::uuid`);
    const twice = [await copied(mine.id, "w5", `${ids.subA1}/drive/twin-2.zip`), await copied(mine.id, "w5", `${ids.subA1}/drive/twin-2.zip`)];
    expect(twice.map((r) => Object.values(r[0]!)[0])).toEqual([earlier!.id, earlier!.id]);
    const trash = () => service((tx) => tx.execute<{ p: string }>(sql`select p from app.storage_trash_due(100) p`));
    expect([...(await trash())].map((r) => r.p)).toContain(`${ids.subA1}/drive/twin-2.zip`);
    // Never a file the Library lists.
    await t.admin.execute(sql`insert into public.storage_trash (path) values (${`${ids.subA1}/drive/twin-1.zip`})`);
    expect([...(await trash())].map((r) => r.p)).not.toContain(`${ids.subA1}/drive/twin-1.zip`);
    await t.admin.execute(sql`delete from public.storage_trash`);
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.drive_cancel_import(${twin!.id}::uuid)`));

    // Someone who left the agency: their import adds nothing more.
    const left = await t.createUser("drive-left@example.com");
    await t.admin.insert(agencyMembers).values({ agencyId: ids.agencyA, userId: left, role: "staff" });
    await as(left, (tx) => tx.execute(sql`select app.save_drive_connection('team@example.com', 'sealed')`));
    const [theirs] = await insert(left, ids.subA1);
    await claim("w4");
    await add(theirs!.id, "w4", [file("z")]);
    const z = (await next(theirs!.id, "w4"))!;
    await t.admin.delete(agencyMembers).where(eq(agencyMembers.userId, left));
    expect(await pgError(copied(z.id, "w4", `${ids.subA1}/drive/z.zip`))).toBe("42501");
    await t.admin.delete(driveImportJobs).where(eq(driveImportJobs.subAccountId, ids.subA1));
    await t.admin.delete(mediaAssets).where(eq(mediaAssets.subAccountId, ids.subA1));
    // From the inside out: a folder with something in it can't be deleted.
    for (const name of ["Folder", "Week 1-2", "Course", "Elsewhere"]) await t.admin.delete(mediaFolders).where(eq(mediaFolders.name, name));
  });
});

describe("goals", () => {
  it("everyone with Reporting reads them, only admins write, nobody else sees them; changes are audited", async () => {
    const { goals, opportunities, pipelines, pipelineStages, contacts } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const reporter = await t.createUser("goals-reporter@example.com");
    await as(ids.ownerA, (tx) => tx.insert(subAccountMembers).values({ ...base, userId: reporter, role: "user", modules: ["reporting"] }));
    const goal = { ...base, name: "Revenue (RLS)", metric: "revenue", target: 5_00_000_00 };

    // Admins of the account (and the agency) write; a member with Reporting reads but can't write.
    const [g] = await as(ids.clientAdmin, (tx) => tx.insert(goals).values({ ...goal, createdBy: ids.clientAdmin }).returning());
    expect(await as(reporter, (tx) => tx.select().from(goals))).toHaveLength(1);
    expect(await pgError(as(reporter, (tx) => tx.insert(goals).values({ ...goal, name: "Mine" })))).toBe("42501");
    expect(await as(reporter, (tx) => tx.update(goals).set({ target: 1 }).returning())).toEqual([]);
    expect(await as(reporter, (tx) => tx.delete(goals).returning())).toEqual([]);
    expect(await as(ids.ownerA, (tx) => tx.update(goals).set({ target: 6_00_000_00 }).where(eq(goals.id, g!.id)).returning())).toHaveLength(1);
    // Without Reporting, from another agency, signed out: nothing.
    expect(await as(ids.clientUser, (tx) => tx.select().from(goals))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(goals))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(goals).values(goal)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(goals)))).toBe("42501");
    // The database checks what a goal can be.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(goals).values({ ...goal, name: "Bad metric", metric: "vibes" })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(goals).values({ ...goal, name: "No dates", period: "custom" })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(goals).values({ ...goal, name: "Dates on a month", startsOn: "2026-01-01", endsOn: "2026-01-31" })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(goals).values(goal)))).toBe("23505");
    // Audited; updated_at moves.
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "goals"), eq(auditLog.entityId, g!.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["insert", "update"]);
    const [after] = await t.admin.select().from(goals).where(eq(goals.id, g!.id));
    expect(+after!.updatedAt).toBeGreaterThanOrEqual(+g!.updatedAt);
    expect(await as(ids.clientAdmin, (tx) => tx.delete(goals).where(eq(goals.id, g!.id)).returning())).toHaveLength(1);

    // Deals get the time they were won, whoever marks them won; it can't be written by hand.
    const [pipe] = await t.admin.insert(pipelines).values({ ...base, name: "Goals pipe" }).returning();
    const [stage] = await t.admin.insert(pipelineStages).values({ ...base, pipelineId: pipe!.id, name: "New", position: 0 }).returning();
    const [c] = await t.admin.insert(contacts).values({ ...base, firstName: "Won" }).returning();
    const [o] = await as(ids.clientAdmin, (tx) => tx.insert(opportunities).values({ ...base, pipelineId: pipe!.id, stageId: stage!.id, contactId: c!.id, title: "Deal", status: "won", wonAt: new Date("2001-01-01") }).returning());
    expect(+o!.wonAt!).toBeGreaterThan(Date.now() - 60_000);
    const [lost] = await as(ids.clientAdmin, (tx) => tx.update(opportunities).set({ status: "lost" }).where(eq(opportunities.id, o!.id)).returning());
    expect(lost!.wonAt).toBeNull();
  });

  it("deal stage history is written by the database and read with the Opportunities module", async () => {
    const { dealStageMoves, opportunities, pipelines, pipelineStages, contacts } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [pipe] = await t.admin.insert(pipelines).values({ ...base, name: "Moves pipe" }).returning();
    const [s1, s2] = await t.admin.insert(pipelineStages).values([
      { ...base, pipelineId: pipe!.id, name: "New", position: 0 },
      { ...base, pipelineId: pipe!.id, name: "Booked", position: 1 },
    ]).returning();
    const [c] = await t.admin.insert(contacts).values({ ...base, firstName: "Mover" }).returning();
    const [o] = await as(ids.clientAdmin, (tx) => tx.insert(opportunities).values({ ...base, pipelineId: pipe!.id, stageId: s1!.id, contactId: c!.id, title: "Moving deal" }).returning());
    await as(ids.clientAdmin, (tx) => tx.update(opportunities).set({ title: "Renamed" }).where(eq(opportunities.id, o!.id)));
    await as(ids.clientAdmin, (tx) => tx.update(opportunities).set({ stageId: s2!.id }).where(eq(opportunities.id, o!.id)));
    const mine = (userId: string) => as(userId, (tx) => tx.select().from(dealStageMoves).where(eq(dealStageMoves.opportunityId, o!.id)));
    const seen = await mine(ids.clientAdmin);
    expect(seen.map((m) => [m.fromStageId, m.stageId, m.movedBy])).toEqual(expect.arrayContaining([
      [null, s1!.id, ids.clientAdmin],
      [s1!.id, s2!.id, ids.clientAdmin],
    ]));
    expect(seen).toHaveLength(2);
    // Nobody writes it by hand.
    const row = { ...base, opportunityId: o!.id, pipelineId: pipe!.id, stageId: s1!.id };
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(dealStageMoves).values(row)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(dealStageMoves).set({ stageId: s1!.id })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(dealStageMoves)))).toBe("42501");
    // Without Opportunities, from another agency, signed out: nothing.
    const plain = await t.createUser("moves-plain@example.com");
    await as(ids.ownerA, (tx) => tx.insert(subAccountMembers).values({ ...base, userId: plain, role: "user", modules: ["contacts"] }));
    expect(await mine(plain)).toEqual([]);
    expect(await mine(ids.ownerB)).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(dealStageMoves)))).toBe("42501");
    // Deleting the deal removes its history (audited).
    await as(ids.clientAdmin, (tx) => tx.delete(opportunities).where(eq(opportunities.id, o!.id)));
    expect(await t.admin.select().from(dealStageMoves).where(eq(dealStageMoves.opportunityId, o!.id))).toEqual([]);
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "deal_stage_moves"), eq(auditLog.entityId, seen[0]!.id)));
    expect(audits.map((a) => a.action)).toEqual(["delete"]);
  });

  it("deal value, owner and status changes are written by the database with who made them, and read with the Opportunities module", async () => {
    const { dealChanges, opportunities, pipelines, pipelineStages, contacts } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [pipe] = await t.admin.insert(pipelines).values({ ...base, name: "Changes pipe" }).returning();
    const [s1] = await t.admin.insert(pipelineStages).values({ ...base, pipelineId: pipe!.id, name: "New", position: 0 }).returning();
    const [c] = await t.admin.insert(contacts).values({ ...base, firstName: "Changer" }).returning();
    const [o] = await as(ids.clientAdmin, (tx) => tx.insert(opportunities).values({ ...base, pipelineId: pipe!.id, stageId: s1!.id, contactId: c!.id, title: "Changing deal", value: "1000" }).returning());
    // Adding the deal and changing other fields (title) write nothing here.
    await as(ids.clientAdmin, (tx) => tx.update(opportunities).set({ title: "Renamed" }).where(eq(opportunities.id, o!.id)));
    await as(ids.clientAdmin, (tx) => tx.update(opportunities).set({ value: "2500.50", ownerUserId: ids.clientAdmin }).where(eq(opportunities.id, o!.id)));
    await as(ids.ownerA, (tx) => tx.update(opportunities).set({ status: "lost" }).where(eq(opportunities.id, o!.id)));
    // A change made by the server (an automation): no person.
    await t.admin.update(opportunities).set({ status: "open" }).where(eq(opportunities.id, o!.id));
    const mine = (userId: string) => as(userId, (tx) => tx.select().from(dealChanges).where(eq(dealChanges.opportunityId, o!.id)).orderBy(dealChanges.changedAt));
    const seen = await mine(ids.clientAdmin);
    expect(seen.map((r) => [r.field, r.oldValue, r.newValue, r.changedBy])).toEqual(expect.arrayContaining([
      ["value", "1000.00", "2500.50", ids.clientAdmin],
      ["owner", null, ids.clientAdmin, ids.clientAdmin],
      ["status", "open", "lost", ids.ownerA],
      ["status", "lost", "open", null],
    ]));
    expect(seen).toHaveLength(4);
    // Nobody writes it by hand.
    const row = { ...base, opportunityId: o!.id, field: "value", oldValue: "1", newValue: "2" };
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(dealChanges).values(row)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(dealChanges).set({ newValue: "0" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(dealChanges)))).toBe("42501");
    // Without Opportunities, from another agency, signed out: nothing.
    const plain = await t.createUser("changes-plain@example.com");
    await as(ids.ownerA, (tx) => tx.insert(subAccountMembers).values({ ...base, userId: plain, role: "user", modules: ["contacts"] }));
    expect(await mine(plain)).toEqual([]);
    expect(await mine(ids.ownerB)).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(dealChanges)))).toBe("42501");
    // Deleting the deal removes its history (audited).
    await as(ids.clientAdmin, (tx) => tx.delete(opportunities).where(eq(opportunities.id, o!.id)));
    expect(await t.admin.select().from(dealChanges).where(eq(dealChanges.opportunityId, o!.id))).toEqual([]);
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "deal_changes"), eq(auditLog.entityId, seen[0]!.id)));
    expect(audits.map((a) => a.action)).toEqual(["delete"]);
  });
});

describe("conversation AI (docs/CONVERSATIONS.md \"AI replies\")", () => {
  it("everyone with Conversations reads the settings, only admins write; the AI columns and server functions stay server-side", async () => {
    const { conversationAi } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const agent = await t.createUser("ai-agent@example.com");
    await as(ids.ownerA, (tx) => tx.insert(subAccountMembers).values({ ...base, userId: agent, role: "user", modules: ["conversations"] }));
    const row = { ...base, enabled: true, channels: ["chat"], instructions: "Help people book a class." };

    const [s] = await as(ids.clientAdmin, (tx) => tx.insert(conversationAi).values({ ...row, createdBy: ids.clientAdmin }).returning());
    expect(await as(agent, (tx) => tx.select().from(conversationAi))).toHaveLength(1);
    expect(await as(agent, (tx) => tx.update(conversationAi).set({ enabled: false }).returning())).toEqual([]);
    expect(await as(agent, (tx) => tx.delete(conversationAi).returning())).toEqual([]);
    expect(await as(ids.ownerA, (tx) => tx.update(conversationAi).set({ maxReplies: 5 }).where(eq(conversationAi.id, s!.id)).returning())).toHaveLength(1);
    // Others: nothing.
    expect(await as(ids.ownerB, (tx) => tx.select().from(conversationAi))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(conversationAi).values({ ...row, subAccountId: ids.subA1 })))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(conversationAi)))).toBe("42501");
    // The database checks the settings: one row per account, known channels, 1–50 replies.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(conversationAi).values(row)))).toBe("23505");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(conversationAi).set({ channels: ["email"] }).where(eq(conversationAi.id, s!.id))))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(conversationAi).set({ maxReplies: 0 }).where(eq(conversationAi.id, s!.id))))).toBe("23514");
    // Audited.
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "conversation_ai"), eq(auditLog.entityId, s!.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["insert", "update"]);

    const fns = await t.admin.execute<{ a: boolean; b: boolean; c: boolean }>(sql`select
      has_function_privilege('authenticated', 'app.conversation_ai_claim(int)', 'execute') as a,
      has_function_privilege('authenticated', 'app.conversation_ai_reply(uuid, text, text, boolean, text, int, text, text)', 'execute') as b,
      has_function_privilege('authenticated', 'app.on_message_conversation_ai()', 'execute') as c`);
    expect(fns[0]).toEqual({ a: false, b: false, c: false });
    await as(ids.ownerA, (tx) => tx.delete(conversationAi).where(eq(conversationAi.id, s!.id)));
  });
});

describe("custom menu links (docs/HIERARCHY.md \"Custom menu links\")", () => {
  it("the agency owner writes them; a client account's people read only the ones for them; audited", async () => {
    const { agencyMenuLinks } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, label: "Report", url: "https://reports.example.com" };
    const [all] = await as(ids.ownerA, (tx) => tx.insert(agencyMenuLinks).values({ ...base, label: "Help" }).returning());
    const [onlyA2] = await as(ids.ownerA, (tx) => tx.insert(agencyMenuLinks).values({ ...base, subAccountIds: [ids.subA2] }).returning());
    // subA1's people see the link for every account, not subA2's.
    expect((await as(ids.clientAdmin, (tx) => tx.select().from(agencyMenuLinks))).map((l) => l.id)).toEqual([all!.id]);
    expect((await as(ids.clientUser, (tx) => tx.select().from(agencyMenuLinks))).map((l) => l.id)).toEqual([all!.id]);
    // Client admins can't write them; another agency and signed-out visitors see nothing.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(agencyMenuLinks).values(base)))).toBe("42501");
    expect(await as(ids.clientAdmin, (tx) => tx.update(agencyMenuLinks).set({ label: "x" }).returning())).toEqual([]);
    expect(await as(ids.clientAdmin, (tx) => tx.delete(agencyMenuLinks).returning())).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(agencyMenuLinks))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(agencyMenuLinks).values(base)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(agencyMenuLinks)))).toBe("42501");
    // Only this agency's accounts, https only, a known way to open.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(agencyMenuLinks).values({ ...base, subAccountIds: [ids.subB1] })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(agencyMenuLinks).values({ ...base, url: "javascript:alert(1)" })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(agencyMenuLinks).values({ ...base, openIn: "popup" })))).toBe("23514");
    await as(ids.ownerA, (tx) => tx.update(agencyMenuLinks).set({ label: "Monthly report" }).where(eq(agencyMenuLinks.id, onlyA2!.id)));
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "agency_menu_links"), eq(auditLog.entityId, onlyA2!.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["insert", "update"]);
    await as(ids.ownerA, (tx) => tx.delete(agencyMenuLinks).where(eq(agencyMenuLinks.agencyId, ids.agencyA)));
  });
});

describe("template copies (docs/HIERARCHY.md \"Pushing updates\")", () => {
  it("people who manage the agency's templates read them; client accounts' people, other agencies and visitors don't; nobody writes them", async () => {
    const { snapshotCopies, forms } = await import("../src/schema");
    await t.admin.insert(forms).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Copies RLS form", fields: [] });
    const snap = (
      await as(ids.ownerA, (tx) => tx.execute<{ id: string }>(sql`select app.capture_snapshot(${ids.agencyA}::uuid, 'Copies RLS', null, ${ids.subA1}::uuid, '{forms,pipelines}'::text[]) as id`))
    )[0]!.id;
    await as(ids.ownerA, (tx) => tx.execute(sql`select app.load_snapshot(${snap}::uuid, ${ids.subA2}::uuid)`));
    const mine = await as(ids.ownerA, (tx) => tx.select().from(snapshotCopies).where(eq(snapshotCopies.snapshotId, snap)));
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((c) => c.subAccountId === ids.subA2)).toBe(true);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(snapshotCopies))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(snapshotCopies))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(snapshotCopies)))).toBe("42501");
    const row = { agencyId: ids.agencyA, subAccountId: ids.subA2, snapshotId: snap, kind: "forms", sourceId: mine[0]!.sourceId, copyId: mine[0]!.copyId, copyHash: "x", version: 1 };
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(snapshotCopies).values({ ...row, kind: "pipelines" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(snapshotCopies).set({ copyHash: "y" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(snapshotCopies)))).toBe("42501");
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "snapshot_copies"), eq(auditLog.entityId, mine[0]!.id)));
    expect(audits.map((a) => a.action)).toEqual(["insert"]);
  });
});

describe("page views (docs/FUNNELS.md \"Stats\")", () => {
  it("only the server counts views; the account's Funnels users read them; a cascade is audited", async () => {
    const { pages, pageVisits } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [p] = await t.admin.insert(pages).values({ ...base, title: "Stats page", slug: "stats-rls", content: { sections: [] }, publishedAt: new Date() }).returning();
    const visitor = "00000000-0000-4000-8000-000000000001";
    await withService(t.admin, (tx) => tx.execute(sql`select app.record_page_view(${p!.id}::uuid, ${visitor}::uuid)`));
    await withService(t.admin, (tx) => tx.execute(sql`select app.record_page_view(${p!.id}::uuid, ${visitor}::uuid)`));
    const [row] = await t.admin.select().from(pageVisits).where(eq(pageVisits.pageId, p!.id));
    expect(row!.views).toBe(2);

    // Admins (Funnels) read; a member without Funnels, another agency and visitors don't.
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(pageVisits))).toHaveLength(1);
    expect(await as(ids.clientUser, (tx) => tx.select().from(pageVisits))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(pageVisits))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(pageVisits)))).toBe("42501");
    // Nobody writes them by hand or calls the counter.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(pageVisits).values({ ...base, pageId: p!.id, visitorId: visitor, day: "2026-01-01" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(pageVisits).set({ views: 99 })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(pageVisits)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.record_page_view(${p!.id}::uuid, ${visitor}::uuid)`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.record_page_view(${p!.id}::uuid, ${visitor}::uuid)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.page_visits_prune(10)`)))).toBe("42501");

    // Deleting the page removes its views, logged.
    await as(ids.ownerA, (tx) => tx.delete(pages).where(eq(pages.id, p!.id)));
    expect(await t.admin.select().from(pageVisits).where(eq(pageVisits.pageId, p!.id))).toEqual([]);
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "page_visits"), eq(auditLog.subAccountId, ids.subA1)));
    expect(audits.map((a) => a.action)).toEqual(["delete"]);
  });
});

describe("pop-up numbers (docs/FUNNELS.md \"Pop-up numbers\")", () => {
  it("only the server counts them; the account's Funnels users read them; a cascade is audited", async () => {
    const { pages, pagePopupVisits } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const live = { sections: [], popups: [{ id: "pp-rls00001", name: "Exit", formId: null, message: { heading: "Wait" } }] };
    const [p] = await t.admin.insert(pages).values({ ...base, title: "Pop-up page", slug: "popup-rls", content: live, publishedContent: live, publishedAt: new Date() }).returning();
    const visitor = "00000000-0000-4000-8000-000000000003";
    const record = (popup: string, e: string) => sql`select app.record_popup_event(${p!.id}::uuid, ${popup}, ${visitor}::uuid, ${e})`;
    await withService(t.admin, (tx) => tx.execute(record("pp-rls00001", "open")));
    await withService(t.admin, (tx) => tx.execute(record("pp-rls00001", "convert")));
    await withService(t.admin, (tx) => tx.execute(record("pp-other001", "open"))); // not on the page
    const rows = await t.admin.select().from(pagePopupVisits).where(eq(pagePopupVisits.pageId, p!.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ popupId: "pp-rls00001", opens: 1, converted: true });

    expect(await as(ids.clientAdmin, (tx) => tx.select().from(pagePopupVisits))).toHaveLength(1);
    expect(await as(ids.clientUser, (tx) => tx.select().from(pagePopupVisits))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(pagePopupVisits))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(pagePopupVisits)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(pagePopupVisits).values({ ...base, pageId: p!.id, popupId: "pp-rls00001", visitorId: visitor, day: "2026-01-01" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(pagePopupVisits).set({ opens: 99 })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(pagePopupVisits)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(record("pp-rls00001", "open"))))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(record("pp-rls00001", "open"))))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.page_popup_visits_prune(10)`)))).toBe("42501");

    await as(ids.ownerA, (tx) => tx.delete(pages).where(eq(pages.id, p!.id)));
    expect(await t.admin.select().from(pagePopupVisits).where(eq(pagePopupVisits.pageId, p!.id))).toEqual([]);
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "page_popup_visits"), eq(auditLog.subAccountId, ids.subA1)));
    expect(audits.map((a) => a.action)).toEqual(["delete"]);
  });
});

describe("form views (docs/FORMS.md \"Analytics\")", () => {
  it("only the server records them; the account's Funnels users read them; a cascade is audited", async () => {
    const { forms, formVisits } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [f] = await t.admin.insert(forms).values({ ...base, name: "Stats form" }).returning();
    const visitor = "00000000-0000-4000-8000-000000000002";
    const record = (e: string, step: number | null = null) => sql`select app.record_form_event(${f!.id}::uuid, ${visitor}::uuid, ${e}, ${step}::int)`;
    await withService(t.admin, (tx) => tx.execute(record("view")));
    await withService(t.admin, (tx) => tx.execute(record("start")));
    await withService(t.admin, (tx) => tx.execute(record("step", 2)));
    const [row] = await t.admin.select().from(formVisits).where(eq(formVisits.formId, f!.id));
    expect(row).toMatchObject({ views: 1, started: true, maxStep: 2, submitted: false });

    expect(await as(ids.clientAdmin, (tx) => tx.select().from(formVisits))).toHaveLength(1);
    expect(await as(ids.clientUser, (tx) => tx.select().from(formVisits))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(formVisits))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(formVisits)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(formVisits).values({ ...base, formId: f!.id, visitorId: visitor, day: "2026-01-01" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(formVisits).set({ views: 99 })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(formVisits)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(record("view"))))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(record("view"))))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.form_visits_prune(10)`)))).toBe("42501");

    await as(ids.ownerA, (tx) => tx.delete(forms).where(eq(forms.id, f!.id)));
    expect(await t.admin.select().from(formVisits).where(eq(formVisits.formId, f!.id))).toEqual([]);
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "form_visits"), eq(auditLog.subAccountId, ids.subA1)));
    expect(audits.map((a) => a.action)).toEqual(["delete"]);
  });
});

describe("global sections (docs/FUNNELS.md \"Global sections\")", () => {
  it("the account's Funnels users read and change them; nobody else; changes are audited", async () => {
    const { globalSections } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const section = { type: "footer", heading: "Clinic", body: "", links: [] };
    const [g] = await as(ids.ownerA, (tx) => tx.insert(globalSections).values({ ...base, name: "Footer", section }).returning());
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(globalSections))).toHaveLength(1);
    expect(await as(ids.clientUser, (tx) => tx.select().from(globalSections))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(globalSections))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(globalSections)))).toBe("42501");
    // Another agency can't add one to this account, or change or delete this one.
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(globalSections).values({ ...base, name: "X", section })))).toBe("42501");
    await as(ids.ownerB, (tx) => tx.update(globalSections).set({ name: "Hijacked" }));
    await as(ids.ownerB, (tx) => tx.delete(globalSections));
    const [still] = await t.admin.select().from(globalSections).where(eq(globalSections.id, g!.id));
    expect(still!.name).toBe("Footer");
    // A section needs a type, and a name.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(globalSections).values({ ...base, name: " ", section })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(globalSections).values({ ...base, name: "No type", section: { heading: "x" } })))).toBe("23514");
    await as(ids.clientAdmin, (tx) => tx.update(globalSections).set({ name: "Site footer" }).where(eq(globalSections.id, g!.id)));
    await as(ids.ownerA, (tx) => tx.delete(globalSections).where(eq(globalSections.id, g!.id)));
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "global_sections"), eq(auditLog.entityId, g!.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["delete", "insert", "update"]);
  });
});

describe("client-account logo uploads (branding bucket)", () => {
  // storage.objects isn't in the test database, so the policies' check is tested through the function they call.
  const canWrite = (userId: string, path: string) =>
    as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.branding_account_can_write(${path}) as ok`))[0]!.ok);

  it("lets people who edit the account's settings upload under <agency>/<account>/, nobody else", async () => {
    const logo = `${ids.agencyA}/${ids.subA1}/logo-1.png`;
    // The client account's admin (not the agency owner): this used to be refused because the policy compared the
    // business name instead of the file path.
    expect(await canWrite(ids.clientAdmin, logo)).toBe(true);
    expect(await canWrite(ids.ownerA, logo)).toBe(true);
    // No settings permission, another account, another agency's path, or a path that isn't an account's.
    expect(await canWrite(ids.clientUser, logo)).toBe(false);
    expect(await canWrite(ids.clientAdmin, `${ids.agencyA}/${ids.subA2}/logo-1.png`)).toBe(false);
    expect(await canWrite(ids.ownerB, logo)).toBe(false);
    expect(await canWrite(ids.clientAdmin, `${ids.agencyB}/${ids.subA1}/logo-1.png`)).toBe(false);
    expect(await canWrite(ids.clientAdmin, `${ids.agencyA}/logo-1.png`)).toBe(false);
    expect(await canWrite(ids.clientAdmin, "not-a-path")).toBe(false);
  });
});

describe("brand kits", () => {
  it("everyone in the account reads the kit; settings.edit saves it; nobody deletes it; other agencies and visitors see nothing", async () => {
    const { brandKits } = await import("../src/schema");
    const kit = { agencyId: ids.agencyA, subAccountId: ids.subA1, colors: ["#1f6feb", "#f97316"], font: "serif", tagline: "Smiles", voice: "Warm" };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(brandKits).values(kit)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(brandKits).values(kit)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(brandKits).values({ ...kit, colors: ["#1F6FEB"] })))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(brandKits).values({ ...kit, colors: ["red"] })))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(brandKits).values({ ...kit, font: "comic" })))).toBe("23514");
    await as(ids.clientAdmin, (tx) => tx.insert(brandKits).values(kit));
    expect((await as(ids.clientUser, (tx) => tx.select().from(brandKits)))[0]?.colors).toEqual(["#1f6feb", "#f97316"]);
    expect(await as(ids.clientUser, (tx) => tx.update(brandKits).set({ tagline: "x" }).returning())).toEqual([]);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(brandKits)))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select().from(brandKits))).toEqual([]);
    expect(await withAnon(t.admin, (tx) => tx.select().from(brandKits)).catch(() => [])).toEqual([]);
  });
});

describe("workflow versions", () => {
  it("a save that changes the workflow keeps the old version; only the database writes them; 50 kept; other agencies see nothing", async () => {
    const { workflows, workflowVersions } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [wf] = await as(ids.clientAdmin, (tx) => tx.insert(workflows).values({ ...base, name: "Versioned v1", steps: [{ id: "a", type: "add_tag", tag: "one" }] }).returning());
    // A change that touches none of name / trigger / steps / goals keeps nothing.
    await as(ids.clientAdmin, (tx) => tx.update(workflows).set({ folder: "Sales" }).where(eq(workflows.id, wf!.id)));
    await as(ids.clientAdmin, (tx) => tx.update(workflows).set({ name: "Versioned v1" }).where(eq(workflows.id, wf!.id)));
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(workflowVersions).where(eq(workflowVersions.workflowId, wf!.id)))).toEqual([]);
    await as(ids.clientAdmin, (tx) => tx.update(workflows).set({ name: "Versioned v2", steps: [{ id: "b", type: "add_tag", tag: "two" }] }).where(eq(workflows.id, wf!.id)));
    const [v] = await as(ids.clientAdmin, (tx) => tx.select().from(workflowVersions).where(eq(workflowVersions.workflowId, wf!.id)));
    expect(await as(ids.clientUser, (tx) => tx.select().from(workflowVersions))).toEqual([]); // no automations module
    expect(v).toMatchObject({ name: "Versioned v1", steps: [{ id: "a", type: "add_tag", tag: "one" }], replacedBy: ids.clientAdmin, subAccountId: ids.subA1 });
    // Nobody writes versions directly.
    const row = { ...base, workflowId: wf!.id, name: "fake", trigger: {}, steps: [], exitOn: [], savedAt: new Date() };
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(workflowVersions).values(row)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(workflowVersions).set({ name: "x" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(workflowVersions)))).toBe("42501");
    expect(await as(ids.ownerB, (tx) => tx.select().from(workflowVersions))).toEqual([]);
    expect(await withAnon(t.admin, (tx) => tx.select().from(workflowVersions)).catch(() => [])).toEqual([]);
    // Newest 50 per workflow.
    for (let i = 3; i <= 55; i++) await t.admin.update(workflows).set({ name: `Versioned v${i}` }).where(eq(workflows.id, wf!.id));
    const kept = await t.admin.select({ name: workflowVersions.name }).from(workflowVersions).where(eq(workflowVersions.workflowId, wf!.id));
    expect(kept).toHaveLength(50);
    expect(kept.map((k) => k.name)).not.toContain("Versioned v1");
    expect(kept.map((k) => k.name)).toContain("Versioned v54");
    // Deleting the workflow removes its history.
    await t.admin.delete(workflows).where(eq(workflows.id, wf!.id));
    expect(await t.admin.select().from(workflowVersions).where(eq(workflowVersions.workflowId, wf!.id))).toEqual([]);
  });

  it("test runs: only people who edit automations start one, for a contact they can see; only the runner claims them", async () => {
    const { workflows, contacts: contactsT } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [wf] = await t.admin.insert(workflows).values({ ...base, name: "Testable", steps: [{ id: "a", type: "add_tag", tag: "one" }] }).returning();
    const [c] = await t.admin.insert(contactsT).values({ ...base, firstName: "Tester" }).returning();
    const start = (who: string) => as(who, (tx) => tx.execute(sql`select app.test_workflow(${wf!.id}::uuid, ${c!.id}::uuid)`));
    expect(await pgError(start(ids.clientUser))).toBe("42501"); // no automations
    expect(await pgError(start(ids.ownerB))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.test_workflow(${wf!.id}::uuid, ${c!.id}::uuid)`)))).toBe("42501");
    await start(ids.clientAdmin);
    expect(await pgError(start(ids.clientAdmin))).toBe("23505"); // already running
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select * from app.claim_test_enrollments(10)`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.test_enrollment_ids('{}'::uuid[])`)))).toBe("42501");
    await t.admin.delete(workflows).where(eq(workflows.id, wf!.id));
    await t.admin.delete(contactsT).where(eq(contactsT.id, c!.id));
  });
});

describe("page versions (docs/FUNNELS.md \"Version history\")", () => {
  it("only the pages trigger writes them; the account's Funnels users read them; people can't change or remove them", async () => {
    const { pageVersions } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const content = (heading: string) => ({ theme: {}, seo: { title: "", description: "" }, sections: [{ id: "s1", type: "text", heading, body: "" }] });
    const [p] = await as(ids.ownerA, (tx) => tx.insert(pages).values({ ...base, title: "Versioned", slug: "versioned-rls", content: content("One") }).returning());
    await as(ids.ownerA, (tx) => tx.update(pages).set({ content: content("Two") }).where(eq(pages.id, p!.id)));
    await as(ids.ownerA, (tx) => tx.update(pages).set({ publishedContent: content("Two"), publishedAt: new Date() }).where(eq(pages.id, p!.id)));
    const rows = await t.admin.select().from(pageVersions).where(eq(pageVersions.pageId, p!.id));
    expect(rows.map((r) => r.kind).sort()).toEqual(["publish", "save"]);
    expect(rows.every((r) => r.createdBy === ids.ownerA && r.subAccountId === ids.subA1)).toBe(true);

    expect(await as(ids.clientAdmin, (tx) => tx.select().from(pageVersions).where(eq(pageVersions.pageId, p!.id)))).toHaveLength(2);
    expect(await as(ids.ownerB, (tx) => tx.select().from(pageVersions))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(pageVersions)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(pageVersions).values({ ...base, pageId: p!.id, title: "x", content: {}, kind: "save" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(pageVersions).set({ title: "x" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(pageVersions)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.page_version()`)))).toBe("42501");

    // Deleting the page removes its versions, logged.
    await as(ids.ownerA, (tx) => tx.delete(pages).where(eq(pages.id, p!.id)));
    expect(await t.admin.select().from(pageVersions).where(eq(pageVersions.pageId, p!.id))).toEqual([]);
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "page_versions"), eq(auditLog.subAccountId, ids.subA1)));
    expect(audits.map((a) => a.action)).toEqual(["delete", "delete"]);
  });
});

describe("docs", () => {
  it("docs.view reads, docs.edit writes, docs.delete bins and deletes; members get Docs one by one; other agencies and visitors see nothing", async () => {
    const { docs, docVersions } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const sam = subAccountMembers;
    // A team member without Docs can't read or write.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(docs).values({ ...base, title: "Nope", createdBy: ids.clientUser })))).toBe("42501");
    const [doc] = await as(ids.clientAdmin, (tx) => tx.insert(docs).values({ ...base, title: "Landing copy", html: "<p>Hi</p>", text: "Hi", createdBy: ids.clientAdmin }).returning());
    expect(doc!.updatedBy).toBe(ids.clientAdmin);
    // created_by must be the person.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(docs).values({ ...base, title: "Spoof", createdBy: ids.ownerA })))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.select().from(docs))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(docs))).toEqual([]);
    expect(await withAnon(t.admin, (tx) => tx.select().from(docs)).catch(() => [])).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(docs).values({ ...base, title: "X", createdBy: ids.ownerB })))).toBe("42501");

    // Given Docs, a member reads and edits (and becomes the last editor), but can't bin or delete (sensitive).
    await t.admin.update(sam).set({ modules: ["contacts", "docs"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    try {
      expect((await as(ids.clientUser, (tx) => tx.select().from(docs))).map((d) => d.title)).toEqual(["Landing copy"]);
      const [edited] = await as(ids.clientUser, (tx) => tx.update(docs).set({ html: "<p>Hello</p>", updatedBy: ids.clientAdmin }).where(eq(docs.id, doc!.id)).returning());
      expect(edited!.updatedBy).toBe(ids.clientUser);
      expect(await pgError(as(ids.clientUser, (tx) => tx.update(docs).set({ archivedAt: new Date() }).where(eq(docs.id, doc!.id))))).toBe("42501");
      expect(await as(ids.clientUser, (tx) => tx.delete(docs).where(eq(docs.id, doc!.id)).returning())).toEqual([]);
      // Versions: the member adds and updates their own snapshot, never someone else's, and can't delete history.
      const [v] = await as(ids.clientUser, (tx) => tx.insert(docVersions).values({ ...base, docId: doc!.id, revision: 2, title: "Landing copy", html: "<p>Hello</p>", createdBy: ids.clientUser }).returning());
      expect(await as(ids.clientAdmin, (tx) => tx.update(docVersions).set({ html: "x" }).where(eq(docVersions.id, v!.id)).returning())).toEqual([]);
      expect(await as(ids.clientUser, (tx) => tx.delete(docVersions).where(eq(docVersions.id, v!.id)).returning())).toEqual([]);
      expect(await pgError(as(ids.clientUser, (tx) => tx.update(docVersions).set({ docId: ids.subA2 }).where(eq(docVersions.id, v!.id))))).toBe("42501");
    } finally {
      await t.admin.update(sam).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    }
    expect(await as(ids.clientUser, (tx) => tx.select().from(docVersions))).toEqual([]);

    // A doc never moves to another account or changes its creator.
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(docs).set({ subAccountId: ids.subA2 }).where(eq(docs.id, doc!.id))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(docs).set({ createdBy: ids.ownerA }).where(eq(docs.id, doc!.id))))).toBe("42501");
    // Admins bin, restore and delete.
    await as(ids.clientAdmin, (tx) => tx.update(docs).set({ archivedAt: new Date() }).where(eq(docs.id, doc!.id)));
    await as(ids.clientAdmin, (tx) => tx.update(docs).set({ archivedAt: null }).where(eq(docs.id, doc!.id)));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(docs).values({ ...base, title: "", createdBy: ids.clientAdmin })))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(docs).values({ ...base, title: "Bad", source: "pdf", createdBy: ids.clientAdmin })))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(docs).values({ ...base, title: "Bad", originalPath: `${ids.subA2}/x/a.docx`, originalName: "a.docx", createdBy: ids.clientAdmin })))).toBe("23514");
    expect((await as(ids.clientAdmin, (tx) => tx.delete(docs).where(eq(docs.id, doc!.id)).returning())).length).toBe(1);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(docVersions).where(eq(docVersions.docId, doc!.id)))).toEqual([]);
  });

  it("docs and sheets sit in Library folders of their own account; a folder with live ones can't be deleted", async () => {
    const { docs, sheets, mediaFolders } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const data = { id: "wb", sheetOrder: ["s1"], sheets: { s1: { id: "s1", name: "Sheet1", rowCount: 10, columnCount: 5, cellData: {} } } };
    const [box] = await t.admin.insert(mediaFolders).values({ ...base, name: "Docs box" }).returning();
    const [elsewhere] = await t.admin.insert(mediaFolders).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, name: "Other account" }).returning();
    // Only a folder of the same account.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(docs).values({ ...base, title: "Away", folderId: elsewhere!.id, createdBy: ids.clientAdmin })))).toBe("23503");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(sheets).values({ ...base, title: "Away", data, folderId: crypto.randomUUID(), createdBy: ids.clientAdmin })))).toBe("23503");
    const [doc] = await as(ids.clientAdmin, (tx) => tx.insert(docs).values({ ...base, title: "In the box", folderId: box!.id, createdBy: ids.clientAdmin }).returning());
    const [sheet] = await as(ids.clientAdmin, (tx) => tx.insert(sheets).values({ ...base, title: "In the box", data, folderId: box!.id, createdBy: ids.clientAdmin }).returning());
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(docs).set({ folderId: elsewhere!.id }).where(eq(docs.id, doc!.id))))).toBe("23503");

    // Live ones keep the folder; binned ones fall back to no folder when it goes.
    expect(await pgError(t.admin.delete(mediaFolders).where(eq(mediaFolders.id, box!.id)))).toBe("23503");
    await as(ids.clientAdmin, (tx) => tx.update(docs).set({ archivedAt: new Date() }).where(eq(docs.id, doc!.id)));
    expect(await pgError(t.admin.delete(mediaFolders).where(eq(mediaFolders.id, box!.id)))).toBe("23503");
    await as(ids.clientAdmin, (tx) => tx.update(sheets).set({ archivedAt: new Date() }).where(eq(sheets.id, sheet!.id)));
    expect(await t.admin.delete(mediaFolders).where(eq(mediaFolders.id, box!.id)).returning()).toHaveLength(1);
    const [d] = await t.admin.select().from(docs).where(eq(docs.id, doc!.id));
    const [s] = await t.admin.select().from(sheets).where(eq(sheets.id, sheet!.id));
    expect([d!.folderId, d!.subAccountId, s!.folderId, s!.subAccountId]).toEqual([null, ids.subA1, null, ids.subA1]);
    await t.admin.delete(docs).where(eq(docs.id, doc!.id));
    await t.admin.delete(sheets).where(eq(sheets.id, sheet!.id));
    await t.admin.delete(mediaFolders).where(eq(mediaFolders.id, elsewhere!.id));
  });

  it("keeps the newest 100 versions of a doc", async () => {
    const { docs, docVersions } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [doc] = await as(ids.clientAdmin, (tx) => tx.insert(docs).values({ ...base, title: "Many", createdBy: ids.clientAdmin }).returning());
    await as(ids.clientAdmin, async (tx) => {
      for (let i = 1; i <= 103; i++) await tx.insert(docVersions).values({ ...base, docId: doc!.id, revision: i, title: "Many", html: `<p>${i}</p>`, createdBy: ids.clientAdmin, createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)) });
    });
    const left = await t.admin.select({ revision: docVersions.revision }).from(docVersions).where(eq(docVersions.docId, doc!.id));
    expect(left.length).toBe(100);
    expect(Math.min(...left.map((r) => r.revision))).toBe(4);
    await t.admin.delete(docs).where(eq(docs.id, doc!.id));
  });

  it("comments: viewers comment and resolve, writers edit their own, docs.delete removes anyone's; highlights don't count as edits", async () => {
    const { docs, docComments, teamNotifications } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const sam = subAccountMembers;
    const id = "3f6a4f0e-0000-4000-8000-000000000001";
    const [doc] = await as(ids.clientAdmin, (tx) => tx.insert(docs).values({ ...base, title: "Copy", html: "<p>Buy the course</p>", text: "Buy the course", createdBy: ids.clientAdmin }).returning());
    // A comment highlight isn't an edit: the last editor and time stay.
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`); // edited_at is the database's own
      await tx.update(docs).set({ editedAt: new Date("2026-01-01T00:00:00Z") }).where(eq(docs.id, doc!.id));
    });
    const [marked] = await as(ids.ownerA, (tx) => tx.update(docs).set({ html: `<p>Buy <span data-comment="${id}">the course</span></p>` }).where(eq(docs.id, doc!.id)).returning());
    expect([marked!.updatedBy, marked!.editedAt.toISOString()]).toEqual([ids.clientAdmin, "2026-01-01T00:00:00.000Z"]);
    const [edited] = await as(ids.ownerA, (tx) => tx.update(docs).set({ html: `<p>Buy <span data-comment="${id}">the course</span> now</p>` }).where(eq(docs.id, doc!.id)).returning());
    expect(edited!.updatedBy).toBe(ids.ownerA);
    expect(edited!.editedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);

    // A member with Docs but without docs.edit: view only. They comment, and save only highlights.
    await t.admin.update(sam).set({ modules: ["contacts", "docs"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    const [m] = await t.admin.execute<{ id: string }>(sql`select id from memberships where user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    await t.admin.execute(sql`insert into membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'docs.edit', 'deny') on conflict (membership_id, permission_key) do update set effect = 'deny'`);
    try {
      expect(await as(ids.clientUser, (tx) => tx.update(docs).set({ html: "<p>x</p>" }).where(eq(docs.id, doc!.id)).returning())).toEqual([]);
      const [root] = await as(ids.clientUser, (tx) => tx.insert(docComments).values({ ...base, docId: doc!.id, body: "Price? @Owner A", quote: "the course", mentions: [ids.ownerA], createdBy: ids.clientUser, resolvedAt: new Date() }).returning());
      expect(root!.resolvedAt).toBeNull();
      expect(await pgError(as(ids.clientUser, (tx) => tx.insert(docComments).values({ ...base, docId: doc!.id, body: "Spoof", createdBy: ids.clientAdmin })))).toBe("42501");
      // Highlights through app.doc_save_comment_marks: only marks may change, on the current revision.
      const rev = edited!.revision;
      const html = `<p>Buy <span data-comment="${id}">the course</span> <span data-comment="${root!.id}">now</span></p>`;
      const save = (h: string, r: number) => as(ids.clientUser, (tx) => tx.execute<{ r: number }>(sql`select app.doc_save_comment_marks(${doc!.id}::uuid, ${h}, ${r}) as r`)).then((x) => x[0]!.r);
      expect(await pgError(save(html.replace("now", "later"), rev))).toBe("22023");
      expect(await save(html, rev - 1)).toBe(-rev);
      expect(await save(html, rev)).toBe(rev + 1);
      const [after] = await t.admin.select().from(docs).where(eq(docs.id, doc!.id));
      expect([after!.html, after!.updatedBy]).toEqual([html, ids.ownerA]);
      // The writer is alerted to no one but the people mentioned and the doc's creator (once each).
      await as(ids.clientUser, (tx) => tx.execute(sql`select app.notify_doc_comment(${root!.id}::uuid)`));
      await as(ids.clientUser, (tx) => tx.execute(sql`select app.notify_doc_comment(${root!.id}::uuid)`));
      const sent = await t.admin.select({ userId: teamNotifications.userId, kind: teamNotifications.kind, link: teamNotifications.link }).from(teamNotifications).where(sql`link like ${`/s/${ids.subA1}/docs/${doc!.id}%`}`);
      expect(sent.map((n) => `${n.kind}:${n.userId}`).sort()).toEqual([`doc_comment:${ids.clientAdmin}`, `doc_mention:${ids.ownerA}`].sort());
      expect(sent[0]!.link).toBe(`/s/${ids.subA1}/docs/${doc!.id}?comment=${root!.id}#comment-${root!.id}`);
      // Someone else's comment can't be alerted on by another person.
      expect((await as(ids.clientAdmin, (tx) => tx.execute<{ n: number }>(sql`select app.notify_doc_comment(${root!.id}::uuid) as n`)))[0]!.n).toBe(0);

      // Replies: one level, same doc. The admin replies and resolves; the member can't edit the admin's reply.
      const [reply] = await as(ids.clientAdmin, (tx) => tx.insert(docComments).values({ ...base, docId: doc!.id, parentId: root!.id, body: "₹699", createdBy: ids.clientAdmin }).returning());
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(docComments).values({ ...base, docId: doc!.id, parentId: reply!.id, body: "Deep", createdBy: ids.clientAdmin })))).toBe("22023");
      expect(await pgError(as(ids.clientUser, (tx) => tx.update(docComments).set({ body: "Changed" }).where(eq(docComments.id, reply!.id))))).toBe("42501");
      const [resolved] = await as(ids.clientAdmin, (tx) => tx.update(docComments).set({ resolvedAt: new Date("2020-01-01"), resolvedBy: ids.ownerA }).where(eq(docComments.id, root!.id)).returning());
      expect(resolved!.resolvedBy).toBe(ids.clientAdmin);
      expect(resolved!.resolvedAt!.getFullYear()).toBeGreaterThan(2020);
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(docComments).set({ resolvedAt: new Date() }).where(eq(docComments.id, reply!.id))))).toBe("23514");
      // The member reopens, edits their own comment (edited_at set), but deletes only their own.
      const [reopened] = await as(ids.clientUser, (tx) => tx.update(docComments).set({ resolvedAt: null, body: "Price for the course?" }).where(eq(docComments.id, root!.id)).returning());
      expect([reopened!.resolvedAt, reopened!.resolvedBy, !!reopened!.editedAt]).toEqual([null, null, true]);
      expect(await pgError(as(ids.clientUser, (tx) => tx.update(docComments).set({ quote: "x" }).where(eq(docComments.id, root!.id))))).toBe("42501");
      expect(await as(ids.clientUser, (tx) => tx.delete(docComments).where(eq(docComments.id, reply!.id)).returning())).toEqual([]);
      // Comments off: no new comments (from anyone), the old ones stay; highlights only from editors.
      await as(ids.clientAdmin, (tx) => tx.update(docs).set({ allowComments: false }).where(eq(docs.id, doc!.id)));
      expect(await pgError(as(ids.clientUser, (tx) => tx.insert(docComments).values({ ...base, docId: doc!.id, body: "More", createdBy: ids.clientUser })))).toBe("42501");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(docComments).values({ ...base, docId: doc!.id, body: "More", createdBy: ids.clientAdmin })))).toBe("42501");
      expect(await pgError(save(html, rev + 1))).toBe("42501");
      expect((await as(ids.clientUser, (tx) => tx.select().from(docComments).where(eq(docComments.docId, doc!.id)))).length).toBe(2);
      // Another agency and visitors see nothing; nobody outside can save highlights.
      expect(await as(ids.ownerB, (tx) => tx.select().from(docComments))).toEqual([]);
      expect(await withAnon(t.admin, (tx) => tx.select().from(docComments)).catch(() => [])).toEqual([]);
      expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.doc_save_comment_marks(${doc!.id}::uuid, ${html}, ${rev + 1})`)))).toBe("42501");
      // The member deletes their own thread (its replies go with it); docs.delete removes anyone's.
      expect((await as(ids.clientUser, (tx) => tx.delete(docComments).where(eq(docComments.id, root!.id)).returning())).length).toBe(1);
      expect(await t.admin.select().from(docComments).where(eq(docComments.docId, doc!.id))).toEqual([]);
      const [other] = await as(ids.ownerA, (tx) => tx.insert(docComments).values({ ...base, docId: doc!.id, body: "x", createdBy: ids.ownerA }).returning()).catch(() => [undefined]);
      expect(other).toBeUndefined(); // comments are off
      await as(ids.clientAdmin, (tx) => tx.update(docs).set({ allowComments: true }).where(eq(docs.id, doc!.id)));
      const [mine] = await as(ids.clientUser, (tx) => tx.insert(docComments).values({ ...base, docId: doc!.id, body: "Mine", createdBy: ids.clientUser }).returning());
      expect((await as(ids.clientAdmin, (tx) => tx.delete(docComments).where(eq(docComments.id, mine!.id)).returning())).length).toBe(1);
    } finally {
      await t.admin.execute(sql`delete from membership_overrides where membership_id = ${m!.id} and permission_key like 'docs.%'`);
      await t.admin.update(sam).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
      await t.admin.delete(teamNotifications).where(sql`link like ${`/s/${ids.subA1}/docs/${doc!.id}%`}`);
      await t.admin.delete(docs).where(eq(docs.id, doc!.id));
    }
  });
});

describe("manual actions", () => {
  it("only the runner adds them; people with the contacts module finish, skip or hand over open ones; others see nothing", async () => {
    const { workflows, workflowEnrollments, manualActions } = await import("../src/schema");
    const [c] = await t.admin.insert(contacts).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, firstName: "Callme", phone: "+919800000123" }).returning({ id: contacts.id });
    const [wf] = await t.admin
      .insert(workflows)
      .values({ agencyId: ids.agencyA, subAccountId: ids.subA1, name: "Calls", status: "active", trigger: { type: "contact_created" }, steps: [{ id: "m", type: "manual_action", kind: "call", title: "Call", instructions: "", assignTo: "none", userId: "" }] })
      .returning({ id: workflows.id });
    const [e] = await t.admin.insert(workflowEnrollments).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, workflowId: wf!.id, contactId: c!.id }).returning({ id: workflowEnrollments.id });
    const add = (step: number) =>
      withService(t.admin, (tx) => tx.execute<{ r: { status: string; id: string } }>(sql`select app.workflow_manual_action(${e!.id}::uuid, ${step}, 'call', 'Call Callme', '', null, false, 'Manual call') as r`));
    const r = (await add(0))[0]!.r;
    expect(r.status).toBe("created");
    // People can't add, delete or rewrite them.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(manualActions).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, workflowId: wf!.id, enrollmentId: e!.id, stepIndex: 1, contactId: c!.id, title: "x" })))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.delete(manualActions).where(eq(manualActions.id, r.id))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(manualActions).set({ title: "Hacked" }).where(eq(manualActions.id, r.id))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.workflow_manual_action(${e!.id}::uuid, 0, 'call', 'x', '', null, false, 'x')`)))).toBe("42501");
    // The Goal event step's runner functions (0828) are for the runner only.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.workflow_goal_take(${e!.id}::uuid)`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.workflow_goal_jump(${e!.id}::uuid, 0, 'x')`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.workflow_goal_take(${e!.id}::uuid)`)))).toBe("42501");
    // The time window lookup (0830) too: the runner's only; people read it from the workflow (RLS).
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.workflow_send_window(${e!.id}::uuid)`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.workflow_send_window(${e!.id}::uuid)`)))).toBe("42501");
    expect((await withService(t.admin, (tx) => tx.execute<{ w: unknown }>(sql`select app.workflow_send_window(${e!.id}::uuid) as w`)))[0]!.w).toBeNull();
    // "Stop when they pay" goals: the runner's check (0874) is a trusted server step only.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.workflow_paid_goal(${e!.id}::uuid)`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.workflow_paid_goal(${e!.id}::uuid)`)))).toBe("42501");
    expect((await withService(t.admin, (tx) => tx.execute<{ ok: boolean }>(sql`select app.workflow_paid_goal(${e!.id}::uuid) as ok`)))[0]!.ok).toBe(false);
    for (const q of [sql`select app.workflow_goal_product(${e!.id}::uuid)`, sql`select app.contact_paid_product(${e!.id}::uuid, ${e!.id}::uuid, ${e!.id}::uuid)`]) {
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(q)))).toBe("42501");
      expect(await pgError(withService(t.admin, (tx) => tx.execute(q)))).toBe("42501");
    }

    expect(await as(ids.clientUser, (tx) => tx.select().from(manualActions))).toHaveLength(1);
    expect(await as(ids.ownerB, (tx) => tx.select().from(manualActions))).toHaveLength(0);
    expect(await as(ids.ownerB, (tx) => tx.update(manualActions).set({ status: "done" }).where(eq(manualActions.id, r.id)).returning())).toHaveLength(0);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(manualActions)))).toBe("42501");
    // Only teammates can be given one; people can't cancel one.
    expect(await pgError(as(ids.clientUser, (tx) => tx.update(manualActions).set({ assignedUserId: ids.ownerB }).where(eq(manualActions.id, r.id))))).toBe("23514");
    expect(await pgError(as(ids.clientUser, (tx) => tx.update(manualActions).set({ status: "cancelled" }).where(eq(manualActions.id, r.id))))).toBe("23514");
    // Without the contacts module: nothing.
    await t.admin.update(subAccountMembers).set({ modules: [] }).where(eq(subAccountMembers.userId, ids.clientUser));
    expect(await as(ids.clientUser, (tx) => tx.select().from(manualActions))).toHaveLength(0);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(eq(subAccountMembers.userId, ids.clientUser));

    // Done stamps who and when, wakes the run, and can't be undone.
    await t.admin.update(workflowEnrollments).set({ nextRunAt: new Date(Date.now() + 3_600_000) }).where(eq(workflowEnrollments.id, e!.id));
    await as(ids.clientUser, (tx) => tx.update(manualActions).set({ status: "done", note: "Spoke to them" }).where(eq(manualActions.id, r.id)));
    const [row] = await t.admin.select().from(manualActions).where(eq(manualActions.id, r.id));
    expect(row).toMatchObject({ status: "done", completedBy: ids.clientUser, note: "Spoke to them" });
    const [en] = await t.admin.select({ next: workflowEnrollments.nextRunAt }).from(workflowEnrollments).where(eq(workflowEnrollments.id, e!.id));
    expect(en!.next.getTime()).toBeLessThanOrEqual(Date.now() + 1_000);
    expect(await pgError(as(ids.clientUser, (tx) => tx.update(manualActions).set({ status: "pending" }).where(eq(manualActions.id, r.id))))).toBe("23514");
    expect(await pgError(as(ids.clientUser, (tx) => tx.update(manualActions).set({ note: "Changed" }).where(eq(manualActions.id, r.id))))).toBe("23514");

    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'manual_actions' and entity_id = ${r.id}`);
    expect(audited[0]!.n).toBeGreaterThanOrEqual(2);
    for (const fn of ["app.manual_action_guard()", "app.manual_action_wake()", "app.manual_actions_close()"]) {
      const g = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('authenticated', ${fn}, 'execute') as ok`);
      expect(g[0]!.ok).toBe(false);
    }
    await t.admin.delete(workflows).where(eq(workflows.id, wf!.id));
    await t.admin.delete(contacts).where(eq(contacts.id, c!.id));
  });
});

describe("social planner RSS feeds (docs/SOCIAL.md \"RSS feeds\")", () => {
  it("social writers add feeds for their own accounts; items and the reader functions are server-only", async () => {
    const { socialAccounts, socialFeeds, socialFeedItems } = await import("../src/schema");
    const scope = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [acct] = await t.admin.insert(socialAccounts).values({ ...scope, platform: "facebook", externalId: "9101", pageId: "9101", name: "Feed page", encryptedToken: "sealed" }).returning({ id: socialAccounts.id });
    const [other] = await t.admin.insert(socialAccounts).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, platform: "facebook", externalId: "9102", pageId: "9102", name: "Other", encryptedToken: "sealed" }).returning({ id: socialAccounts.id });
    const cols = { id: socialFeeds.id, createdBy: socialFeeds.createdBy, postsMade: socialFeeds.postsMade };

    const [feed] = await as(ids.ownerA, (tx) => tx.insert(socialFeeds).values({ ...scope, name: "Blog", url: "https://blog.example.com/rls-feed", accountIds: [acct!.id], action: "schedule", postsMade: 50, createdBy: ids.ownerB }).returning(cols));
    expect(feed).toMatchObject({ createdBy: ids.ownerA, postsMade: 0 });
    // Not another client's account; not for people without the social planner, another agency or signed-out visitors.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(socialFeeds).values({ ...scope, name: "x", url: "https://x.example.com/rls", accountIds: [other!.id] })))).toBe("23514");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(socialFeeds).values({ ...scope, name: "x", url: "https://y.example.com/rls" })))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.select(cols).from(socialFeeds))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select(cols).from(socialFeeds))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.delete(socialFeeds).where(eq(socialFeeds.id, feed!.id)).returning(cols))).toEqual([]);
    expect(await withAnon(t.admin, (tx) => tx.select(cols).from(socialFeeds)).catch(() => [])).toEqual([]);
    // The counters and check times are the reader's.
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(socialFeeds).set({ postsMade: 9 }).where(eq(socialFeeds.id, feed!.id))))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(socialFeedItems).values({ ...scope, feedId: feed!.id, guid: "g", status: "posted" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.social_feeds_due(10)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.social_feed_record(${feed!.id}::uuid, '[]'::jsonb, null)`)))).toBe("42501");

    // The reader: first read remembers, the next makes a post; the owner sees the items, the other agency doesn't.
    await withService(t.admin, (tx) => tx.execute(sql`select app.social_feed_record(${feed!.id}::uuid, '[{"guid":"a","title":"Old","link":"https://blog.example.com/a"}]'::jsonb, null)`));
    await withService(t.admin, (tx) => tx.execute(sql`select app.social_feed_record(${feed!.id}::uuid, '[{"guid":"b","title":"New","link":"https://blog.example.com/b"},{"guid":"a","title":"Old"}]'::jsonb, null)`));
    const items = await as(ids.ownerA, (tx) => tx.select({ guid: socialFeedItems.guid, status: socialFeedItems.status }).from(socialFeedItems).where(eq(socialFeedItems.feedId, feed!.id)));
    expect(items.sort((a, b) => a.guid.localeCompare(b.guid))).toEqual([{ guid: "a", status: "seen" }, { guid: "b", status: "posted" }]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(socialFeedItems))).toEqual([]);
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.audit_log where entity_type = 'social_feeds' and entity_id = ${feed!.id}`);
    expect(audited[0]!.n).toBeGreaterThan(0);
    await t.admin.delete(socialFeeds).where(eq(socialFeeds.id, feed!.id));
    await t.admin.delete(socialAccounts).where(eq(socialAccounts.id, acct!.id));
    await t.admin.delete(socialAccounts).where(eq(socialAccounts.id, other!.id));
  });
});

describe("images in docs (doc-images bucket, docs/DOCS.md \"Images\")", () => {
  // storage.objects isn't in the test database: the policies (migration 0805) are tested through the expression they use.
  const can = (userId: string, path: string, key: "docs.view" | "docs.edit" | "docs.delete") =>
    as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select coalesce(app.can(app.attachment_path_sub(${path}), ${key}), false) as ok`))[0]!.ok);

  it("people who edit docs add images, who open docs list them, who delete docs remove them; only in their accounts", async () => {
    const image = `${ids.subA1}/0b5c1c47-6c8e-4c39-9a51-6f0b0f0b0f0b/5d1c1c47-6c8e-4c39-9a51-6f0b0f0b0f0b.webp`;
    for (const key of ["docs.view", "docs.edit", "docs.delete"] as const) expect(await can(ids.clientAdmin, image, key)).toBe(true);
    // Without Docs, in another agency, in an account they aren't in, outside any account's folder: nothing.
    expect(await can(ids.clientUser, image, "docs.edit")).toBe(false);
    expect(await can(ids.ownerB, image, "docs.edit")).toBe(false);
    expect(await can(ids.clientAdmin, `${ids.subA2}/x/y.webp`, "docs.edit")).toBe(false);
    expect(await can(ids.clientAdmin, "y.webp", "docs.edit")).toBe(false);
    // Given Docs, a member adds and lists images but can't remove them (docs.delete is sensitive).
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "docs"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    try {
      expect([await can(ids.clientUser, image, "docs.view"), await can(ids.clientUser, image, "docs.edit"), await can(ids.clientUser, image, "docs.delete")]).toEqual([true, true, false]);
    } finally {
      await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    }
  });
});

describe("imported Word files (docs bucket, docs/DOCS.md \"Import and export\")", () => {
  // storage.objects isn't in the test database, so the policies' check is tested through the expression they use.
  const can = (userId: string, path: string, key: "docs.view" | "docs.edit" | "docs.delete") =>
    as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select coalesce(app.can(app.attachment_path_sub(${path}), ${key}), false) as ok`))[0]!.ok);

  it("people who open docs download, who edit docs add, who delete docs remove; nobody else, and only under <account>/", async () => {
    const file = `${ids.subA1}/0b5c1c47-6c8e-4c39-9a51-6f0b0f0b0f0b/Offer.docx`;
    for (const key of ["docs.view", "docs.edit", "docs.delete"] as const) expect(await can(ids.clientAdmin, file, key)).toBe(true);
    // A team member without Docs, another agency, a path that isn't an account's.
    expect(await can(ids.clientUser, file, "docs.view")).toBe(false);
    expect(await can(ids.ownerB, file, "docs.view")).toBe(false);
    expect(await can(ids.clientAdmin, `${ids.subA2}/x/Offer.docx`, "docs.edit")).toBe(false); // an account they aren't in
    expect(await can(ids.ownerA, `${ids.subA2}/x/Offer.docx`, "docs.edit")).toBe(true); // the agency's owner is in every account
    expect(await can(ids.clientAdmin, "not-an-account/Offer.docx", "docs.view")).toBe(false);
    // Given Docs, a member downloads and adds files but can't remove them (docs.delete is sensitive).
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "docs"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    try {
      expect([await can(ids.clientUser, file, "docs.view"), await can(ids.clientUser, file, "docs.edit"), await can(ids.clientUser, file, "docs.delete")]).toEqual([true, true, false]);
    } finally {
      await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    }
  });
});

describe("Docs and Sheets during support access and owner visits (migration 1487)", () => {
  it("a live grant opens the granted account's docs, sheets, comments and doc files; nothing else, and nothing once it ends", async () => {
    const { docs, docComments, sheets, supportGrants, platformAdmins } = await import("../src/schema");
    const visitor = await t.createUser("docs-visitor@example.com");
    await t.admin.insert(platformAdmins).values({ userId: visitor, role: "owner" });
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const fileCan = (path: string, key: "docs.view" | "docs.edit" | "docs.delete") =>
      as(visitor, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select coalesce(app.can(app.attachment_path_sub(${path}), ${key}) or app.platform_sub_access(app.attachment_path_sub(${path})), false) as ok`))[0]!.ok);
    const file = `${ids.subA1}/0b5c1c47-6c8e-4c39-9a51-6f0b0f0b0f0b/Offer.docx`;
    // Before any visit: nothing ("Open in Docs" failed with "The file couldn't be saved").
    expect(await pgError(as(visitor, (tx) => tx.insert(docs).values({ ...base, title: "Too early", createdBy: visitor })))).toBe("42501");
    expect(await fileCan(file, "docs.edit")).toBe(false);

    const [grant] = await t.admin.insert(supportGrants).values({ ...base, platformUserId: visitor, kind: "owner_visit", expiresAt: new Date(Date.now() + 3_600_000) }).returning();
    try {
      // The Word file goes to the docs bucket, images to doc-images (same rule), then the doc with its comments.
      for (const key of ["docs.view", "docs.edit", "docs.delete"] as const) expect(await fileCan(file, key)).toBe(true);
      expect(await fileCan(`${ids.subA2}/x/Offer.docx`, "docs.edit")).toBe(false);
      const [doc] = await as(visitor, (tx) => tx.insert(docs).values({ ...base, title: "Opened from the Library", html: "<p>Hi</p>", text: "Hi", source: "docx", originalPath: file, originalName: "Offer.docx", createdBy: visitor }).returning());
      await as(visitor, (tx) => tx.insert(docComments).values({ ...base, docId: doc!.id, body: "Asha (Word): check this", createdBy: visitor }));
      expect((await as(visitor, (tx) => tx.select().from(docs))).map((d) => d.title)).toContain("Opened from the Library");
      expect(await as(visitor, (tx) => tx.select().from(docComments).where(eq(docComments.docId, doc!.id)))).toHaveLength(1);
      await as(visitor, (tx) => tx.update(docs).set({ html: "<p>Hello</p>" }).where(eq(docs.id, doc!.id)));
      // Binning goes through the trigger's docs.delete check.
      await as(visitor, (tx) => tx.update(docs).set({ archivedAt: new Date() }).where(eq(docs.id, doc!.id)));
      const data = { id: "wb", sheetOrder: ["s1"], sheets: { s1: { id: "s1", name: "Sheet1", rowCount: 10, columnCount: 5, cellData: {} } } };
      await as(visitor, (tx) => tx.insert(sheets).values({ ...base, title: "Visit sheet", data, createdBy: visitor }));
      // Only the granted account: not another one of the agency, nor another agency's.
      expect(await pgError(as(visitor, (tx) => tx.insert(docs).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, title: "X", createdBy: visitor })))).toBe("42501");
      expect(new Set((await as(visitor, (tx) => tx.select().from(docs))).map((d) => d.subAccountId))).toEqual(new Set([ids.subA1]));
      // Others are unchanged: another agency and a member without Docs still see nothing.
      expect(await as(ids.ownerB, (tx) => tx.select().from(docs).where(eq(docs.id, doc!.id)))).toEqual([]);
      expect(await as(ids.clientUser, (tx) => tx.select().from(docs).where(eq(docs.id, doc!.id)))).toEqual([]);

      // Once the visit ends (End visit), nothing again.
      await t.admin.update(supportGrants).set({ revokedAt: new Date() }).where(eq(supportGrants.id, grant!.id));
      expect(await as(visitor, (tx) => tx.select().from(docs).where(eq(docs.id, doc!.id)))).toEqual([]);
      expect(await fileCan(file, "docs.view")).toBe(false);
      expect(await pgError(as(visitor, (tx) => tx.insert(docs).values({ ...base, title: "Too late", createdBy: visitor })))).toBe("42501");
      await t.admin.delete(docs).where(eq(docs.id, doc!.id));
      await t.admin.delete(sheets).where(eq(sheets.createdBy, visitor));
    } finally {
      await t.admin.delete(supportGrants).where(eq(supportGrants.id, grant!.id));
    }
  });
});

describe("help articles (kb_articles, docs/SUPPORT.md)", () => {
  it("everyone signed in reads published agency / account articles; drafts, admin articles and writes are for support staff", async () => {
    const { kbArticles, platformAdmins } = await import("../src/schema");
    const support = await t.createUser("kb-support@example.com");
    const platformOnlyAdmin = await t.createUser("kb-admin@example.com");
    await t.admin.insert(platformAdmins).values([{ userId: support, role: "support" }, { userId: platformOnlyAdmin, role: "admin" }]);
    const article = (slug: string, audience: string, published = true) => ({ slug, title: slug, audience, published, bodyMd: `About ${slug}` });
    // Staff write (and are recorded as the writer, whatever the app sends).
    await as(support, (tx) => tx.insert(kbArticles).values([article("kb-contacts", "account"), article("kb-clients", "agency"), article("kb-admin", "admin"), article("kb-draft", "account", false)]));
    const [row] = await t.admin.select().from(kbArticles).where(eq(kbArticles.slug, "kb-contacts"));
    expect([row!.createdBy, row!.updatedBy]).toEqual([support, support]);
    const slugs = async (user: string) => (await as(user, (tx) => tx.select({ slug: kbArticles.slug }).from(kbArticles))).map((r) => r.slug).filter((s) => s.startsWith("kb-")).sort();
    expect(await slugs(ids.clientUser)).toEqual(["kb-clients", "kb-contacts"]);
    expect(await slugs(ids.ownerB)).toEqual(["kb-clients", "kb-contacts"]);
    expect(await slugs(support)).toEqual(["kb-admin", "kb-clients", "kb-contacts", "kb-draft"]);
    expect(await slugs(platformOnlyAdmin)).toEqual(["kb-admin", "kb-clients", "kb-contacts", "kb-draft"]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(kbArticles)))).toBe("42501");
    // Customers and agency owners can't write; their updates and deletes touch nothing.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(kbArticles).values(article("kb-mine", "account"))))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.update(kbArticles).set({ title: "Hacked" }).where(eq(kbArticles.slug, "kb-contacts")).returning())).toEqual([]);
    expect(await as(ids.ownerA, (tx) => tx.delete(kbArticles).where(eq(kbArticles.slug, "kb-contacts")).returning())).toEqual([]);
    // Staff edit and delete; the creator stays.
    await as(platformOnlyAdmin, (tx) => tx.update(kbArticles).set({ title: "Contacts", createdBy: platformOnlyAdmin }).where(eq(kbArticles.slug, "kb-contacts")));
    const [edited] = await t.admin.select().from(kbArticles).where(eq(kbArticles.slug, "kb-contacts"));
    expect([edited!.title, edited!.createdBy, edited!.updatedBy]).toEqual(["Contacts", support, platformOnlyAdmin]);
    expect(await as(support, (tx) => tx.delete(kbArticles).where(eq(kbArticles.slug, "kb-draft")).returning())).toHaveLength(1);
    // Search runs over title, summary and body; staff roles are checked; actions are audited.
    const found = await as(ids.clientUser, (tx) => tx.select({ slug: kbArticles.slug }).from(kbArticles).where(sql`${kbArticles.search} @@ websearch_to_tsquery('english', 'clients')`));
    expect(found.map((r) => r.slug)).toEqual(["kb-clients"]);
    expect(await pgError(t.admin.insert(platformAdmins).values({ userId: ids.clientAdmin, role: "boss" }))).toBe("23514");
    expect((await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "kb_articles"), eq(auditLog.actorUserId, platformOnlyAdmin)))).length).toBe(1);
    await t.admin.delete(platformAdmins).where(sql`${platformAdmins.userId} in (${support}, ${platformOnlyAdmin})`);
  });
});

describe("support chat (docs/SUPPORT.md \"Support chat\")", () => {
  it("only the assistant answers a new chat, quietly; a handoff tells staff; answers are the server's, per person and limited", async () => {
    const { platformAdmins, supportThreads, supportMessages, supportNotifications } = await import("../src/schema");
    const staff = await t.createUser("chat-agent@example.com");
    await t.admin.insert(platformAdmins).values({ userId: staff, role: "support" });
    const one = async <T,>(user: string, q: ReturnType<typeof sql>) => (await as(user, (tx) => tx.execute<T & Record<string, unknown>>(q)))[0]!;
    const start = (user: string, agency: string, sub: string | null, body: string) =>
      one<{ id: string }>(user, sql`select app.support_chat_start(${agency}::uuid, ${sub}::uuid, ${body}, 'chat') as id`).then((r) => r.id);
    const aiReply = (thread: string, user: string, body: string, slugs: string[], model = true) =>
      withService(t.admin, (tx) =>
        tx.execute<{ r: string }>(sql`select app.support_chat_ai_reply(${thread}::uuid, ${user}::uuid, ${body}, ${sql`array[${sql.join(slugs.map((x) => sql`${x}`), sql`, `)}]::text[]`}, ${model}) as r`),
      ).then((r) => r[0]!.r);
    const notices = async (thread: string) => (await t.admin.select().from(supportNotifications).where(eq(supportNotifications.threadId, thread))).length;
    try {
      // The agency's people chat with ASR's assistant, about the agency or a client account; others can't start one there.
      const chat = await start(ids.ownerA, ids.agencyA, ids.subA1, "  How do I   import\ncontacts?  ");
      expect(await pgError(start(ids.ownerB, ids.agencyA, ids.subA1, "x"))).toBe("42501");
      expect(await pgError(start(ids.ownerA, ids.agencyA, ids.subA1, ""))).toBe("22023");
      const [row] = await t.admin.select().from(supportThreads).where(eq(supportThreads.id, chat));
      expect(row).toMatchObject({ kind: "chat", status: "bot", channel: "chat", subject: "How do I import contacts?", desk: "asr" });
      // Nobody on staff is told while the assistant has it, not even after the next question.
      await as(ids.ownerA, (tx) => tx.execute(sql`select app.support_customer_reply(${chat}::uuid, 'And from a CSV?', 'chat')`));
      expect(await notices(chat)).toBe(0);
      expect((await t.admin.select().from(supportThreads).where(eq(supportThreads.id, chat)))[0]!.status).toBe("bot");

      // Only the server writes the assistant's answers, only in the person's own chat; slugs are cleaned.
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.support_chat_ai_reply(${chat}::uuid, ${ids.ownerA}::uuid, 'fake', '{}'::text[], true)`)))).toBe("42501");
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.support_chat_ai_left(${ids.ownerA}::uuid)`)))).toBe("42501");
      expect(await pgError(as(ids.ownerA, (tx) => tx.insert(supportMessages).values({ threadId: chat, authorKind: "ai", body: "fake" })))).toBe("42501");
      expect(await aiReply(chat, ids.clientUser, "Wrong person", [])).toBe("not_found");
      expect(await aiReply(chat, ids.ownerA, "Use Contacts > Import.", ["import-contacts", "import-contacts", "Bad Slug!", "a"])).toBe("added");
      const answers = await t.admin.select().from(supportMessages).where(and(eq(supportMessages.threadId, chat), eq(supportMessages.authorKind, "ai")));
      expect(answers.map((m) => [m.articleSlugs?.slice().sort(), m.via, m.authorId])).toEqual([[["a", "import-contacts"], "chat", null]]);

      // 50 AI answers a day per person; answers that only list articles don't count and aren't limited.
      const left = () => withService(t.admin, (tx) => tx.execute<{ n: number }>(sql`select app.support_chat_ai_left(${ids.ownerA}::uuid) as n`)).then((r) => r[0]!.n);
      expect(await left()).toBe(49);
      expect(await aiReply(chat, ids.ownerA, "These articles may help", [], false)).toBe("added");
      expect(await left()).toBe(49);
      await t.admin.insert(supportMessages).values(Array.from({ length: 49 }, () => ({ threadId: chat, authorKind: "ai", body: "x", via: "chat" })));
      expect(await left()).toBe(0);
      expect(await aiReply(chat, ids.ownerA, "One more", [])).toBe("limit");
      expect(await aiReply(chat, ids.ownerA, "Articles only", [], false)).toBe("added");

      // "Talk to a person": only someone who sees the chat; it goes to the inbox and staff are told, once.
      expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.support_chat_handoff(${chat}::uuid, false)`)))).toBe("42501");
      await as(ids.ownerA, (tx) => tx.execute(sql`select app.support_chat_handoff(${chat}::uuid, false)`));
      await as(ids.ownerA, (tx) => tx.execute(sql`select app.support_chat_handoff(${chat}::uuid, false)`));
      expect((await t.admin.select().from(supportThreads).where(eq(supportThreads.id, chat)))[0]).toMatchObject({ kind: "chat", status: "open" });
      expect(await notices(chat)).toBeGreaterThan(0);
      const told = await notices(chat);
      expect(await aiReply(chat, ids.ownerA, "Too late", [], false)).toBe("not_bot");
      // Staff answer in the chat; turning it into a ticket later sends the first question's ticket email.
      await as(staff, (tx) => tx.execute(sql`select app.support_staff_reply(${chat}::uuid, 'Happy to help', false, null, 'app')`));
      await as(ids.ownerA, (tx) => tx.execute(sql`select app.support_chat_handoff(${chat}::uuid, true)`));
      const after = (await t.admin.select().from(supportThreads).where(eq(supportThreads.id, chat)))[0]!;
      expect(after.kind).toBe("ticket");
      expect(await notices(chat)).toBe(told);
      const first = (await t.admin.select().from(supportMessages).where(and(eq(supportMessages.threadId, chat), eq(supportMessages.authorKind, "customer"))).orderBy(supportMessages.createdAt))[0]!;
      expect(first.emailedAt).toBeNull();

      // "Raise a ticket" straight from the assistant: a ticket, and staff are told it's new.
      const agencyChat = await start(ids.ownerA, ids.agencyA, null, "Billing?");
      await as(ids.ownerA, (tx) => tx.execute(sql`select app.support_chat_handoff(${agencyChat}::uuid, true)`));
      expect((await t.admin.select().from(supportThreads).where(eq(supportThreads.id, agencyChat)))[0]).toMatchObject({ kind: "ticket", status: "open" });
      expect((await t.admin.select().from(supportNotifications).where(eq(supportNotifications.threadId, agencyChat))).map((n) => n.kind)).toContain("new_ticket");
    } finally {
      await t.admin.delete(supportThreads).where(eq(supportThreads.agencyId, ids.agencyA));
      await t.admin.delete(platformAdmins).where(eq(platformAdmins.userId, staff));
    }
  });

  it("client accounts chat only when their agency turns it on, on the agency's own key; ASR's key is set by the owner and never readable", async () => {
    const { platformAdmins, platformSupportAi, supportThreads, supportMessages, supportNotifications, agencySupportSettings, agencyAiKeys, agencyAiRouting } = await import("../src/schema");
    const staff = await t.createUser("chat-agent-2@example.com");
    const owner = await t.createUser("chat-owner-2@example.com");
    await t.admin.insert(platformAdmins).values([{ userId: staff, role: "support" }, { userId: owner, role: "owner" }]);
    const one = async <T,>(user: string, q: ReturnType<typeof sql>) => (await as(user, (tx) => tx.execute<T & Record<string, unknown>>(q)))[0]!;
    const canChat = (user: string, sub: string | null) => one<{ ok: boolean }>(user, sql`select app.support_can_chat(${ids.agencyA}::uuid, ${sub}::uuid) as ok`).then((r) => r.ok);
    const start = (user: string, sub: string | null, body: string) =>
      one<{ id: string }>(user, sql`select app.support_chat_start(${ids.agencyA}::uuid, ${sub}::uuid, ${body}, 'chat') as id`).then((r) => r.id);
    const aiKey = (thread: string) =>
      withService(t.admin, (tx) => tx.execute<{ desk: string; provider: string | null; model: string | null; encrypted_key: string | null }>(sql`select * from app.support_chat_ai_key(${thread}::uuid)`));
    try {
      // Off by default: a client account's people get no chat; the agency's people do.
      expect([await canChat(ids.clientUser, ids.subA1), await canChat(ids.ownerA, ids.subA1), await canChat(ids.ownerA, null)]).toEqual([false, true, true]);
      expect(await pgError(start(ids.clientUser, ids.subA1, "Hi"))).toBe("42501");
      await as(ids.ownerA, (tx) => tx.insert(agencySupportSettings).values({ agencyId: ids.agencyA, clientChat: true }));
      expect(await canChat(ids.clientUser, ids.subA1)).toBe(true);
      const clientChat = await start(ids.clientUser, ids.subA1, "Where are my invoices?");
      const agencyChat = await start(ids.ownerA, null, "How do I add a client?");
      expect((await t.admin.select().from(supportThreads).where(eq(supportThreads.id, clientChat)))[0]!.desk).toBe("agency");

      // ASR's staff don't see the agency's desk; the agency's people do.
      const seen = async (u: string) => (await as(u, (tx) => tx.select({ id: supportThreads.id }).from(supportThreads))).map((r) => r.id);
      expect(await seen(staff)).not.toContain(clientChat);
      expect(await seen(staff)).toContain(agencyChat);
      expect(await seen(ids.ownerA)).toEqual(expect.arrayContaining([clientChat, agencyChat]));

      // ASR's key: only the owner or an admin sets it; staff see the hint, nobody reads the row.
      expect(await aiKey(agencyChat)).toEqual([{ desk: "asr", provider: null, model: null, encrypted_key: null }]);
      expect(await pgError(as(staff, (tx) => tx.execute(sql`select app.platform_set_support_ai('anthropic', 'claude-x', 'v1.sealed-asr', 'wxyz')`)))).toBe("42501");
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.platform_set_support_ai('anthropic', 'claude-x', 'v1.sealed-asr', 'wxyz')`)))).toBe("42501");
      await as(owner, (tx) => tx.execute(sql`select app.platform_set_support_ai('anthropic', 'claude-x', 'v1.sealed-asr', 'wxyz')`));
      expect(await pgError(as(owner, (tx) => tx.select().from(platformSupportAi)))).toBe("42501");
      expect(await as(staff, (tx) => tx.execute<{ provider: string; key_hint: string }>(sql`select provider, model, key_hint from app.platform_support_ai_info()`))).toEqual([
        { provider: "anthropic", model: "claude-x", key_hint: "wxyz" },
      ]);
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.platform_support_ai_info()`)))).toBe("42501");
      expect(await pgError(as(owner, (tx) => tx.execute(sql`select * from app.support_chat_ai_key(${agencyChat}::uuid)`)))).toBe("42501");
      expect(await aiKey(agencyChat)).toEqual([{ desk: "asr", provider: "anthropic", model: "claude-x", encrypted_key: "v1.sealed-asr" }]);
      await as(owner, (tx) => tx.execute(sql`select app.platform_set_support_ai_model('claude-y')`));
      expect((await aiKey(agencyChat))[0]!.model).toBe("claude-y");

      // The client chat never uses ASR's key: the agency's own, preferring the provider its writing routing uses.
      // (Start from no agency keys: earlier tests leave one on agency A.)
      await t.admin.delete(agencyAiRouting).where(eq(agencyAiRouting.agencyId, ids.agencyA));
      await t.admin.delete(agencyAiKeys).where(eq(agencyAiKeys.agencyId, ids.agencyA));
      expect(await aiKey(clientChat)).toEqual([{ desk: "agency", provider: null, model: null, encrypted_key: null }]);
      await t.admin.insert(agencyAiKeys).values([
        { agencyId: ids.agencyA, provider: "anthropic", encryptedKey: "v1.agency-anthropic", keyHint: "aaaa" },
        { agencyId: ids.agencyA, provider: "openai", encryptedKey: "v1.agency-openai", keyHint: "bbbb" },
      ]);
      expect(await aiKey(clientChat)).toEqual([{ desk: "agency", provider: "anthropic", model: null, encrypted_key: "v1.agency-anthropic" }]);
      // A model saved with the agency's key (Agency → AI) is used when its writing routing names none.
      await t.admin.update(agencyAiKeys).set({ model: "claude-k" }).where(and(eq(agencyAiKeys.agencyId, ids.agencyA), eq(agencyAiKeys.provider, "anthropic")));
      expect(await aiKey(clientChat)).toEqual([{ desk: "agency", provider: "anthropic", model: "claude-k", encrypted_key: "v1.agency-anthropic" }]);
      await t.admin.insert(agencyAiRouting).values({ agencyId: ids.agencyA, jobType: "copy", provider: "openai", model: "gpt-x" });
      expect(await aiKey(clientChat)).toEqual([{ desk: "agency", provider: "openai", model: "gpt-x", encrypted_key: "v1.agency-openai" }]);
      // Turning the client chat off stops new chats and the key.
      await as(ids.ownerA, (tx) => tx.update(agencySupportSettings).set({ clientChat: false }).where(eq(agencySupportSettings.agencyId, ids.agencyA)));
      expect(await aiKey(clientChat)).toEqual([{ desk: "agency", provider: null, model: null, encrypted_key: null }]);
      expect(await pgError(start(ids.clientUser, ids.subA1, "Again"))).toBe("42501");
      await as(ids.ownerA, (tx) => tx.update(agencySupportSettings).set({ clientChat: true }).where(eq(agencySupportSettings.agencyId, ids.agencyA)));

      // The agency can leave single client accounts out: no new chats, no key; they still raise tickets.
      const { supportClientChatOff } = await import("../src/schema");
      const leaveOut = (u: string) => as(u, (tx) => tx.insert(supportClientChatOff).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, createdBy: u }));
      expect(await pgError(leaveOut(ids.clientAdmin))).toBe("42501");
      await leaveOut(ids.ownerA);
      expect(await as(ids.clientAdmin, (tx) => tx.select().from(supportClientChatOff))).toEqual([]);
      expect((await as(ids.ownerA, (tx) => tx.select().from(supportClientChatOff))).map((r) => r.subAccountId)).toEqual([ids.subA1]);
      expect(await as(ids.clientUser, (tx) => tx.execute<{ ok: boolean }>(sql`select app.support_can_chat(${ids.agencyA}::uuid, ${ids.subA1}::uuid) as ok`))).toEqual([{ ok: false }]);
      expect(await as(ids.clientUser, (tx) => tx.execute<{ ok: boolean }>(sql`select app.support_can_open(${ids.agencyA}::uuid, ${ids.subA1}::uuid) as ok`))).toEqual([{ ok: true }]);
      expect(await pgError(start(ids.clientUser, ids.subA1, "Again"))).toBe("42501");
      expect(await aiKey(clientChat)).toEqual([{ desk: "agency", provider: null, model: null, encrypted_key: null }]);
      // Agency people still chat with ASR about that client account.
      expect(await as(ids.ownerA, (tx) => tx.execute<{ ok: boolean }>(sql`select app.support_can_chat(${ids.agencyA}::uuid, ${ids.subA1}::uuid) as ok`))).toEqual([{ ok: true }]);
      expect((await as(ids.clientAdmin, (tx) => tx.delete(supportClientChatOff).returning()))).toEqual([]);
      await as(ids.ownerA, (tx) => tx.delete(supportClientChatOff).where(eq(supportClientChatOff.subAccountId, ids.subA1)));
      expect((await aiKey(clientChat))[0]!.provider).toBe("openai");

      // "Talk to a person" on the agency's desk: ASR's staff aren't told; the agency is emailed (its owners, no support email set).
      await as(ids.clientUser, (tx) => tx.execute(sql`select app.support_chat_handoff(${clientChat}::uuid, false)`));
      expect((await t.admin.select().from(supportNotifications).where(eq(supportNotifications.threadId, clientChat))).length).toBe(0);
      const system = (await t.admin.select().from(supportMessages).where(and(eq(supportMessages.threadId, clientChat), eq(supportMessages.authorKind, "system"))))[0]!;
      expect(system.body).toContain(`${(await t.admin.select({ name: agencies.name }).from(agencies).where(eq(agencies.id, ids.agencyA)))[0]!.name}'s support team`);
      const claim = () => withService(t.admin, (tx) => tx.execute<{ thread_id: string; kind: string; to_email: string; requester_email: string }>(sql`select * from app.support_agency_email_claim(50)`));
      expect((await claim()).filter((c) => c.thread_id === clientChat).map((c) => [c.kind, c.to_email, c.requester_email])).toEqual([["handoff", "owner-a@example.com", "client-user@example.com"]]);
      expect((await claim()).length).toBe(0);

      // Clearing ASR's key: owner or admin only.
      expect(await pgError(as(staff, (tx) => tx.execute(sql`select app.platform_clear_support_ai()`)))).toBe("42501");
      await as(owner, (tx) => tx.execute(sql`select app.platform_clear_support_ai()`));
      expect(await aiKey(agencyChat)).toEqual([{ desk: "asr", provider: null, model: null, encrypted_key: null }]);
    } finally {
      await t.admin.delete(supportThreads).where(eq(supportThreads.agencyId, ids.agencyA));
      await t.admin.delete(agencySupportSettings).where(eq(agencySupportSettings.agencyId, ids.agencyA));
      await t.admin.delete(agencyAiRouting).where(eq(agencyAiRouting.agencyId, ids.agencyA));
      await t.admin.delete(agencyAiKeys).where(eq(agencyAiKeys.agencyId, ids.agencyA));
      await t.admin.delete(platformSupportAi);
      await t.admin.delete(platformAdmins).where(sql`${platformAdmins.userId} in (${staff}, ${owner})`);
    }
  });
});

describe("support tickets (support_threads, docs/SUPPORT.md)", () => {
  it("the agency raises tickets with ASR, staff answer; notes, email and the support team are checked", async () => {
    const { platformAdmins, supportThreads, supportMessages, supportNotifications } = await import("../src/schema");
    const staff = await t.createUser("support-agent@example.com");
    const admin = await t.createUser("support-admin@example.com");
    const owner = await t.createUser("support-owner@example.com");
    await t.admin.insert(platformAdmins).values([{ userId: staff, role: "support" }, { userId: admin, role: "admin" }, { userId: owner, role: "owner" }]);
    const one = async <T,>(user: string, q: ReturnType<typeof sql>) => (await as(user, (tx) => tx.execute<T & Record<string, unknown>>(q)))[0]!;
    const open = (user: string, agency: string, sub: string | null, subject: string) =>
      one<{ id: string }>(user, sql`select app.support_open_ticket(${agency}::uuid, ${sub}::uuid, ${subject}, 'It does not work', 'normal', 'app') as id`).then((r) => r.id);
    try {
      // Every platform role is support staff; customers aren't.
      const isStaff = async (u: string) => (await one<{ staff: boolean }>(u, sql`select app.is_support_staff() as staff`)).staff;
      expect([await isStaff(staff), await isStaff(admin), await isStaff(ids.ownerA)]).toEqual([true, true, false]);

      // The agency team writes to ASR, about the agency or one of its client accounts.
      const ticket = await open(ids.ownerA, ids.agencyA, ids.subA1, "Can't import contacts");
      const agencyTicket = await open(ids.ownerA, ids.agencyA, null, "Billing question");
      expect((await t.admin.select().from(supportThreads).where(eq(supportThreads.id, ticket)))[0]!.desk).toBe("asr");
      expect(await pgError(open(ids.clientUser, ids.agencyA, ids.subA2, "x"))).toBe("42501");
      expect(await pgError(open(ids.clientUser, ids.agencyA, null, "x"))).toBe("42501");
      expect(await pgError(open(ids.ownerB, ids.agencyA, null, "x"))).toBe("42501");
      expect(await pgError(open(ids.ownerB, ids.agencyB, ids.subA1, "x"))).toBe("42501");
      expect(await pgError(as(ids.ownerA, (tx) => tx.insert(supportThreads).values({ agencyId: ids.agencyA, subject: "direct" })))).toBe("42501");

      // Who sees it: the requester, the client account's admins (for that account), the agency's managers and support staff.
      const seen = async (u: string) => (await as(u, (tx) => tx.select({ id: supportThreads.id }).from(supportThreads))).map((r) => r.id).sort();
      expect(await seen(ids.clientUser)).toEqual([]);
      expect(await seen(ids.clientAdmin)).toEqual([ticket]);
      expect(await seen(ids.ownerA)).toEqual([ticket, agencyTicket].sort());
      expect(await seen(ids.ownerB)).toEqual([]);
      expect((await seen(staff)).filter((id) => [ticket, agencyTicket].includes(id)).sort()).toEqual([ticket, agencyTicket].sort());
      expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(supportThreads)))).toBe("42501");

      // Every staff member hears about a new ticket.
      const notices = await t.admin.select().from(supportNotifications).where(eq(supportNotifications.threadId, ticket));
      expect(notices.map((n) => n.staffId)).toEqual(expect.arrayContaining([staff, admin, owner]));
      expect(notices.map((n) => n.staffId)).not.toContain(ids.ownerA);

      // Customers can't answer as staff; staff notes stay with staff; a reply takes the ticket and waits on the customer.
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.support_staff_reply(${ticket}::uuid, 'hi', false, null, 'app')`)))).toBe("42501");
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.support_agency_reply(${ticket}::uuid, 'hi', false, null, 'app')`)))).toBe("42501");
      await as(staff, (tx) => tx.execute(sql`select app.support_staff_reply(${ticket}::uuid, 'Checking the file', true, null, 'app')`));
      await as(staff, (tx) => tx.execute(sql`select app.support_staff_reply(${ticket}::uuid, 'Fixed, try again', false, null, 'app')`));
      const bodies = async (u: string) => (await as(u, (tx) => tx.select({ body: supportMessages.body }).from(supportMessages).where(eq(supportMessages.threadId, ticket)).orderBy(supportMessages.createdAt))).map((m) => m.body);
      expect(await bodies(ids.ownerA)).toEqual(["It does not work", "Fixed, try again"]);
      expect(await bodies(admin)).toEqual(["It does not work", "Checking the file", "Fixed, try again"]);
      const [afterReply] = await t.admin.select().from(supportThreads).where(eq(supportThreads.id, ticket));
      expect([afterReply!.status, afterReply!.assignedTo]).toEqual(["pending", staff]);
      expect((await t.admin.select().from(supportNotifications).where(and(eq(supportNotifications.threadId, ticket), eq(supportNotifications.staffId, staff))))[0]!.readAt).not.toBeNull();

      // The customer's reply reopens it and tells the person it's assigned to; others can't reply on it.
      await as(ids.ownerA, (tx) => tx.execute(sql`select app.support_customer_reply(${ticket}::uuid, 'Works now, one more thing', 'app')`));
      expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.support_customer_reply(${ticket}::uuid, 'hi', 'app')`)))).toBe("42501");
      const [reopened] = await t.admin.select().from(supportThreads).where(eq(supportThreads.id, ticket));
      expect(reopened!.status).toBe("open");
      const unread = await t.admin.select().from(supportNotifications).where(and(eq(supportNotifications.threadId, ticket), sql`read_at is null`));
      expect(unread.map((n) => [n.staffId, n.kind]).find(([s]) => s === staff)).toEqual([staff, "customer_reply"]);

      // Assignment is to support staff only; status and priority are staff-only too.
      expect(await pgError(as(staff, (tx) => tx.execute(sql`select app.support_update_thread(${ticket}::uuid, null, null, true, ${ids.ownerA}::uuid)`)))).toBe("22023");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.support_update_thread(${ticket}::uuid, 'solved', null, false, null)`)))).toBe("42501");
      await as(staff, (tx) => tx.execute(sql`select app.support_update_thread(${ticket}::uuid, 'solved', 'high', true, ${admin}::uuid)`));
      const [solved] = await t.admin.select().from(supportThreads).where(eq(supportThreads.id, ticket));
      expect([solved!.status, solved!.priority, solved!.assignedTo, solved!.solvedAt !== null]).toEqual(["solved", "high", admin, true]);

      // People names: customers see their own threads' names only.
      const people = async (u: string) => as(u, (tx) => tx.execute<{ thread_id: string; requester_email: string }>(sql`select * from app.support_thread_people(array[${ticket}::uuid, ${agencyTicket}::uuid])`));
      expect((await people(ids.clientAdmin)).map((p) => p.thread_id)).toEqual([ticket]);
      expect((await people(ids.clientUser)).length).toBe(0);
      expect((await people(staff)).length).toBe(2);

      // Email: the jobs tick claims the new-ticket copies and the staff reply once; replies by email thread back.
      expect(await pgError(as(staff, (tx) => tx.execute(sql`select * from app.support_email_claim(50)`)))).toBe("42501");
      const claimed = await withService(t.admin, (tx) => tx.execute<{ message_id: string; thread_id: string; kind: string; to_email: string; desk: string; team_name: string }>(sql`select * from app.support_email_claim(50)`));
      // The claim returns rows in no set order: sort them by kind ("opened" before "reply").
      const mine = claimed.filter((c) => c.thread_id === ticket).sort((a, b) => a.kind.localeCompare(b.kind));
      expect(mine.map((c) => [c.kind, c.to_email, c.desk, c.team_name])).toEqual([
        ["opened", "owner-a@example.com", "asr", "ASR Support"],
        ["reply", "owner-a@example.com", "asr", "ASR Support"],
      ]);
      expect((await withService(t.admin, (tx) => tx.execute(sql`select * from app.support_email_claim(50)`))).length).toBe(0);
      await withService(t.admin, (tx) => tx.execute(sql`select app.support_email_sent(${mine[1]!.message_id}::uuid, '<support.1@help.example.com>')`));
      const record = (from: string, id: string) =>
        withService(t.admin, (tx) => tx.execute<{ r: string }>(sql`select app.support_record_email(${ticket}::uuid, ${from}, 'Thanks!', ${id}) as r`)).then((r) => r[0]!.r);
      expect(await record("Owner-A@example.com", "<a@mail>")).toBe("customer");
      expect(await record("owner-a@example.com", "<a@mail>")).toBe("duplicate");
      expect(await record("owner-b@example.com", "<b@mail>")).toBe("unknown_sender");
      expect(await record("support-agent@example.com", "<c@mail>")).toBe("staff");
      const [byEmail] = await t.admin.select().from(supportThreads).where(eq(supportThreads.id, ticket));
      expect(byEmail!.status).toBe("pending");
      // ASR's desk never emails the agency's support inbox.
      expect((await withService(t.admin, (tx) => tx.execute<{ thread_id: string }>(sql`select * from app.support_agency_email_claim(50)`))).filter((c) => c.thread_id === ticket)).toEqual([]);

      // The support team: the platform owner adds and removes people; owners can't be changed here.
      expect(await pgError(as(admin, (tx) => tx.execute(sql`select app.platform_set_staff('client-admin@example.com', 'support')`)))).toBe("42501");
      await as(owner, (tx) => tx.execute(sql`select app.platform_set_staff('Client-Admin@example.com', 'support')`));
      expect((await t.admin.select().from(platformAdmins).where(eq(platformAdmins.userId, ids.clientAdmin)))[0]!.role).toBe("support");
      expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.platform_set_staff('support-owner@example.com', 'admin')`)))).toBe("22023");
      expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.platform_set_staff('nobody@example.com', 'support')`)))).toBe("22023");
      await as(owner, (tx) => tx.execute(sql`select app.platform_remove_staff(${ids.clientAdmin}::uuid)`));
      expect(await t.admin.select().from(platformAdmins).where(eq(platformAdmins.userId, ids.clientAdmin))).toEqual([]);
      const staffList = await as(staff, (tx) => tx.execute<{ email: string }>(sql`select * from app.support_staff_list()`));
      expect(staffList.map((s) => s.email).filter((e) => e.startsWith("support-")).sort()).toEqual(["support-admin@example.com", "support-agent@example.com", "support-owner@example.com"]);
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.support_staff_list()`)))).toBe("42501");
    } finally {
      await t.admin.delete(supportThreads).where(eq(supportThreads.agencyId, ids.agencyA));
      await t.admin.delete(platformAdmins).where(sql`${platformAdmins.userId} in (${staff}, ${admin}, ${owner}, ${ids.clientAdmin})`);
    }
  });

  it("a client account's tickets go to its agency's desk: ASR never sees them, the agency answers in the app and by email", async () => {
    const { platformAdmins, supportThreads, supportMessages, supportNotifications, agencySupportSettings } = await import("../src/schema");
    const staff = await t.createUser("support-agent-3@example.com");
    await t.admin.insert(platformAdmins).values({ userId: staff, role: "admin" });
    const one = async <T,>(user: string, q: ReturnType<typeof sql>) => (await as(user, (tx) => tx.execute<T & Record<string, unknown>>(q)))[0]!;
    const open = (user: string, sub: string | null, subject: string) =>
      one<{ id: string }>(user, sql`select app.support_open_ticket(${ids.agencyA}::uuid, ${sub}::uuid, ${subject}, 'It does not work', 'normal', 'app') as id`).then((r) => r.id);
    const agencyClaim = () =>
      withService(t.admin, (tx) => tx.execute<{ thread_id: string; kind: string; to_email: string; body: string; sub_account_name: string }>(sql`select * from app.support_agency_email_claim(50)`));
    try {
      const ticket = await open(ids.clientUser, ids.subA1, "Can't import contacts");
      const [row] = await t.admin.select().from(supportThreads).where(eq(supportThreads.id, ticket));
      expect(row!.desk).toBe("agency");
      expect(await pgError(open(ids.clientUser, ids.subA2, "x"))).toBe("42501");

      // Who sees it: the requester, the account's admins and the agency's team; never ASR's staff, not even the people list.
      const seen = async (u: string) => (await as(u, (tx) => tx.select({ id: supportThreads.id }).from(supportThreads))).map((r) => r.id);
      expect(await seen(ids.clientUser)).toEqual([ticket]);
      expect(await seen(ids.clientAdmin)).toEqual([ticket]);
      expect(await seen(ids.ownerA)).toEqual([ticket]);
      expect(await seen(ids.ownerB)).toEqual([]);
      expect(await seen(staff)).not.toContain(ticket);
      expect(await as(staff, (tx) => tx.select().from(supportMessages).where(eq(supportMessages.threadId, ticket)))).toEqual([]);
      expect(await as(staff, (tx) => tx.execute(sql`select * from app.support_thread_people(array[${ticket}::uuid])`))).toEqual([]);
      expect((await t.admin.select().from(supportNotifications).where(eq(supportNotifications.threadId, ticket))).length).toBe(0);

      // ASR's staff can't answer or change it; only the agency's team (agency-level people) can.
      expect(await pgError(as(staff, (tx) => tx.execute(sql`select app.support_staff_reply(${ticket}::uuid, 'hi', false, null, 'app')`)))).toBe("P0002");
      expect(await pgError(as(staff, (tx) => tx.execute(sql`select app.support_update_thread(${ticket}::uuid, 'solved', null, false, null)`)))).toBe("P0002");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.support_agency_reply(${ticket}::uuid, 'hi', false, null, 'app')`)))).toBe("42501");
      expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select app.support_agency_reply(${ticket}::uuid, 'hi', false, null, 'app')`)))).toBe("42501");
      await as(ids.ownerA, (tx) => tx.execute(sql`select app.support_agency_reply(${ticket}::uuid, 'Looking into it', true, null, 'app')`));
      await as(ids.ownerA, (tx) => tx.execute(sql`select app.support_agency_reply(${ticket}::uuid, 'Fixed, try again', false, null, 'app')`));
      const bodies = async (u: string) => (await as(u, (tx) => tx.select({ body: supportMessages.body }).from(supportMessages).where(eq(supportMessages.threadId, ticket)).orderBy(supportMessages.createdAt))).map((m) => m.body);
      expect(await bodies(ids.clientUser)).toEqual(["It does not work", "Fixed, try again"]);
      expect(await bodies(ids.clientAdmin)).toEqual(["It does not work", "Fixed, try again"]);
      expect(await bodies(ids.ownerA)).toEqual(["It does not work", "Looking into it", "Fixed, try again"]);
      expect((await t.admin.select().from(supportThreads).where(eq(supportThreads.id, ticket)))[0]).toMatchObject({ status: "pending", assignedTo: ids.ownerA });

      // The customer's reply reopens it; ASR's staff still aren't told.
      await as(ids.clientUser, (tx) => tx.execute(sql`select app.support_customer_reply(${ticket}::uuid, 'Still broken', 'app')`));
      expect((await t.admin.select().from(supportThreads).where(eq(supportThreads.id, ticket)))[0]!.status).toBe("open");
      expect((await t.admin.select().from(supportNotifications).where(eq(supportNotifications.threadId, ticket))).length).toBe(0);

      // Status, priority and assignment: the agency's team, to someone on it.
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.support_agency_update(${ticket}::uuid, null, null, true, ${ids.clientAdmin}::uuid)`)))).toBe("22023");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.support_agency_update(${ticket}::uuid, 'solved', null, false, null)`)))).toBe("42501");
      await as(ids.ownerA, (tx) => tx.execute(sql`select app.support_agency_update(${ticket}::uuid, 'solved', 'high', false, null)`));
      expect((await t.admin.select().from(supportThreads).where(eq(supportThreads.id, ticket)))[0]).toMatchObject({ status: "solved", priority: "high" });
      expect((await as(ids.ownerA, (tx) => tx.execute<{ email: string }>(sql`select * from app.support_agency_team(${ids.agencyA}::uuid)`))).map((p) => p.email)).toEqual(expect.arrayContaining(["owner-a@example.com"]));
      expect((await as(ids.ownerA, (tx) => tx.execute<{ email: string }>(sql`select * from app.support_agency_team(${ids.agencyA}::uuid)`))).map((p) => p.email)).not.toContain("client-admin@example.com");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select * from app.support_agency_team(${ids.agencyA}::uuid)`)))).toBe("42501");

      // Email to the client comes from the agency, not ASR. (Earlier tests may rename agency A.)
      const agencyName = (await t.admin.select({ name: agencies.name }).from(agencies).where(eq(agencies.id, ids.agencyA)))[0]!.name;
      const claimed = await withService(t.admin, (tx) => tx.execute<{ thread_id: string; kind: string; to_email: string; desk: string; team_name: string; author_name: string }>(sql`select * from app.support_email_claim(50)`));
      // The claim returns rows in no set order: compare them sorted by kind ("opened" before "reply").
      expect(claimed.filter((c) => c.thread_id === ticket).map((c) => [c.kind, c.to_email, c.desk, c.team_name]).sort((a, b) => a[0]!.localeCompare(b[0]!))).toEqual([
        ["opened", "client-user@example.com", "agency", `${agencyName} Support`],
        ["reply", "client-user@example.com", "agency", `${agencyName} Support`],
      ]);
      // The agency is told about the client's messages: its owners until it sets a support email.
      expect((await agencyClaim()).filter((c) => c.thread_id === ticket).map((c) => [c.kind, c.to_email, c.sub_account_name]).sort()).toEqual([
        ["new", "owner-a@example.com", "Client One"],
        ["reply", "owner-a@example.com", "Client One"],
      ]);
      expect((await agencyClaim()).length).toBe(0);
      expect(await pgError(as(ids.ownerA, (tx) => tx.insert(agencySupportSettings).values({ agencyId: ids.agencyA, supportEmail: "not an email" })))).toBe("23514");
      await as(ids.ownerA, (tx) => tx.insert(agencySupportSettings).values({ agencyId: ids.agencyA, supportEmail: "help@agency-a.example" }));

      // Replies by email: from the client → their reply (and the agency's support email is told); from the agency's support
      // email or its team → the agency's answer; ASR's staff and strangers are ignored.
      const record = (from: string, id: string) =>
        withService(t.admin, (tx) => tx.execute<{ r: string }>(sql`select app.support_record_email(${ticket}::uuid, ${from}, 'By email', ${id}) as r`)).then((r) => r[0]!.r);
      expect(await record("client-user@example.com", "<d1@mail>")).toBe("customer");
      expect((await agencyClaim()).filter((c) => c.thread_id === ticket).map((c) => [c.kind, c.to_email])).toEqual([["reply", "help@agency-a.example"]]);
      expect(await record("Help@Agency-A.example", "<d2@mail>")).toBe("staff");
      expect(await record("owner-a@example.com", "<d3@mail>")).toBe("staff");
      expect(await record("support-agent-3@example.com", "<d4@mail>")).toBe("unknown_sender");
      expect(await record("owner-b@example.com", "<d5@mail>")).toBe("unknown_sender");
      expect((await t.admin.select().from(supportThreads).where(eq(supportThreads.id, ticket)))[0]!.status).toBe("pending");

      // Client tickets off: a client account's people can't raise any; the agency team still can.
      await as(ids.ownerA, (tx) => tx.update(agencySupportSettings).set({ clientSupport: "off" }).where(eq(agencySupportSettings.agencyId, ids.agencyA)));
      expect(await pgError(open(ids.clientUser, ids.subA1, "x"))).toBe("42501");
      expect(typeof (await open(ids.ownerA, ids.subA1, "For my client"))).toBe("string");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(agencySupportSettings).set({ clientSupport: "agency" }).where(eq(agencySupportSettings.agencyId, ids.agencyA))))).toBeUndefined();
      expect((await t.admin.select().from(agencySupportSettings).where(eq(agencySupportSettings.agencyId, ids.agencyA)))[0]!.clientSupport).toBe("off");
    } finally {
      await t.admin.delete(supportThreads).where(eq(supportThreads.agencyId, ids.agencyA));
      await t.admin.delete(agencySupportSettings).where(eq(agencySupportSettings.agencyId, ids.agencyA));
      await t.admin.delete(platformAdmins).where(eq(platformAdmins.userId, staff));
    }
  });
});

describe("sheets (docs/SHEETS.md)", () => {
  it("comments: viewers comment and resolve, writers edit their own, only editors move threads, docs.delete removes anyone's", async () => {
    const { sheets, sheetComments, teamNotifications } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const sam = subAccountMembers;
    const data = { id: "wb", sheetOrder: ["s1"], sheets: { s1: { id: "s1", name: "Sheet1", rowCount: 10, columnCount: 5, cellData: {} } } };
    const [sheet] = await as(ids.clientAdmin, (tx) => tx.insert(sheets).values({ ...base, title: "Prices", data, createdBy: ids.clientAdmin }).returning());
    await t.admin.update(sam).set({ modules: ["contacts", "docs"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    const [m] = await t.admin.execute<{ id: string }>(sql`select id from memberships where user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    await t.admin.execute(sql`insert into membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'docs.edit', 'deny') on conflict (membership_id, permission_key) do update set effect = 'deny'`);
    try {
      // View only: comments on a cell (resolved_at is the database's), not as someone else, not without a cell.
      const [root] = await as(ids.clientUser, (tx) => tx.insert(sheetComments).values({ ...base, sheetId: sheet!.id, tabId: "s1", cell: "B3", body: "Price? @Owner A", mentions: [ids.ownerA], createdBy: ids.clientUser, resolvedAt: new Date() }).returning());
      expect(root!.resolvedAt).toBeNull();
      expect(await pgError(as(ids.clientUser, (tx) => tx.insert(sheetComments).values({ ...base, sheetId: sheet!.id, tabId: "s1", cell: "B3", body: "Spoof", createdBy: ids.clientAdmin })))).toBe("42501");
      expect(await pgError(as(ids.clientUser, (tx) => tx.insert(sheetComments).values({ ...base, sheetId: sheet!.id, body: "Where?", createdBy: ids.clientUser })))).toBe("23514");
      expect(await pgError(as(ids.clientUser, (tx) => tx.insert(sheetComments).values({ ...base, sheetId: sheet!.id, tabId: "s1", cell: "b3", body: "x", createdBy: ids.clientUser })))).toBe("23514");
      // Only editors move a thread to another cell.
      expect(await pgError(as(ids.clientUser, (tx) => tx.update(sheetComments).set({ cell: "B4" }).where(eq(sheetComments.id, root!.id))))).toBe("42501");
      const [moved] = await as(ids.clientAdmin, (tx) => tx.update(sheetComments).set({ cell: "B4" }).where(eq(sheetComments.id, root!.id)).returning());
      expect(moved!.cell).toBe("B4");
      // Alerts: the people mentioned and the sheet's creator, once each; nobody else can send them for this comment.
      await as(ids.clientUser, (tx) => tx.execute(sql`select app.notify_sheet_comment(${root!.id}::uuid)`));
      await as(ids.clientUser, (tx) => tx.execute(sql`select app.notify_sheet_comment(${root!.id}::uuid)`));
      const sent = await t.admin.select({ userId: teamNotifications.userId, kind: teamNotifications.kind, link: teamNotifications.link, body: teamNotifications.body }).from(teamNotifications).where(sql`link like ${`/s/${ids.subA1}/sheets/${sheet!.id}%`}`);
      expect(sent.map((n) => `${n.kind}:${n.userId}`).sort()).toEqual([`doc_comment:${ids.clientAdmin}`, `doc_mention:${ids.ownerA}`].sort());
      expect(sent[0]!.link).toBe(`/s/${ids.subA1}/sheets/${sheet!.id}?comment=${root!.id}#comment-${root!.id}`);
      expect(sent[0]!.body).toContain('On "Prices" (B4)');
      expect((await as(ids.clientAdmin, (tx) => tx.execute<{ n: number }>(sql`select app.notify_sheet_comment(${root!.id}::uuid) as n`)))[0]!.n).toBe(0);

      // Replies: one level, same sheet, no cell. The admin replies and resolves; the member can't edit the admin's reply.
      const [reply] = await as(ids.clientAdmin, (tx) => tx.insert(sheetComments).values({ ...base, sheetId: sheet!.id, parentId: root!.id, body: "₹699", createdBy: ids.clientAdmin }).returning());
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(sheetComments).values({ ...base, sheetId: sheet!.id, parentId: reply!.id, body: "Deep", createdBy: ids.clientAdmin })))).toBe("22023");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(sheetComments).values({ ...base, sheetId: sheet!.id, parentId: root!.id, tabId: "s1", cell: "A1", body: "x", createdBy: ids.clientAdmin })))).toBe("23514");
      expect(await pgError(as(ids.clientUser, (tx) => tx.update(sheetComments).set({ body: "Changed" }).where(eq(sheetComments.id, reply!.id))))).toBe("42501");
      const [resolved] = await as(ids.clientAdmin, (tx) => tx.update(sheetComments).set({ resolvedAt: new Date("2020-01-01"), resolvedBy: ids.ownerA }).where(eq(sheetComments.id, root!.id)).returning());
      expect(resolved!.resolvedBy).toBe(ids.clientAdmin);
      const [reopened] = await as(ids.clientUser, (tx) => tx.update(sheetComments).set({ resolvedAt: null, body: "Price for Pro?" }).where(eq(sheetComments.id, root!.id)).returning());
      expect([reopened!.resolvedAt, reopened!.resolvedBy, !!reopened!.editedAt]).toEqual([null, null, true]);
      expect(await pgError(as(ids.clientUser, (tx) => tx.update(sheetComments).set({ sheetId: sheet!.id, createdBy: ids.ownerA }).where(eq(sheetComments.id, root!.id))))).toBe("42501");
      expect(await as(ids.clientUser, (tx) => tx.delete(sheetComments).where(eq(sheetComments.id, reply!.id)).returning())).toEqual([]);
      // Another agency and visitors see nothing; no comments on a sheet in the bin.
      expect(await as(ids.ownerB, (tx) => tx.select().from(sheetComments))).toEqual([]);
      expect(await withAnon(t.admin, (tx) => tx.select().from(sheetComments)).catch(() => [])).toEqual([]);
      expect(await pgError(as(ids.ownerB, (tx) => tx.insert(sheetComments).values({ ...base, sheetId: sheet!.id, tabId: "s1", cell: "A1", body: "x", createdBy: ids.ownerB })))).toBe("42501");
      await as(ids.clientAdmin, (tx) => tx.update(sheets).set({ archivedAt: new Date() }).where(eq(sheets.id, sheet!.id)));
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(sheetComments).values({ ...base, sheetId: sheet!.id, tabId: "s1", cell: "A1", body: "x", createdBy: ids.clientAdmin })))).toBe("42501");
      await as(ids.clientAdmin, (tx) => tx.update(sheets).set({ archivedAt: null }).where(eq(sheets.id, sheet!.id)));
      // The member deletes their own thread (its replies go with it); docs.delete removes anyone's.
      expect((await as(ids.clientUser, (tx) => tx.delete(sheetComments).where(eq(sheetComments.id, root!.id)).returning())).length).toBe(1);
      expect(await t.admin.select().from(sheetComments).where(eq(sheetComments.sheetId, sheet!.id))).toEqual([]);
      const [mine] = await as(ids.clientUser, (tx) => tx.insert(sheetComments).values({ ...base, sheetId: sheet!.id, tabId: "s1", cell: "A1", body: "Mine", createdBy: ids.clientUser }).returning());
      expect((await as(ids.clientAdmin, (tx) => tx.delete(sheetComments).where(eq(sheetComments.id, mine!.id)).returning())).length).toBe(1);
    } finally {
      await t.admin.execute(sql`delete from membership_overrides where membership_id = ${m!.id} and permission_key like 'docs.%'`);
      await t.admin.update(sam).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
      await t.admin.delete(sheets).where(eq(sheets.id, sheet!.id));
    }
  });

  it("same access as docs: docs.view reads, docs.edit writes, docs.delete bins and deletes; other agencies and visitors see nothing", async () => {
    const { sheets, sheetVersions } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const sam = subAccountMembers;
    const data = { id: "wb", sheetOrder: ["s1"], sheets: { s1: { id: "s1", name: "Sheet1", rowCount: 10, columnCount: 5, cellData: {} } } };
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(sheets).values({ ...base, title: "Nope", data, createdBy: ids.clientUser })))).toBe("42501");
    const [sheet] = await as(ids.clientAdmin, (tx) => tx.insert(sheets).values({ ...base, title: "Leads", data, createdBy: ids.clientAdmin }).returning());
    expect(sheet!.updatedBy).toBe(ids.clientAdmin);
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(sheets).values({ ...base, title: "Spoof", data, createdBy: ids.ownerA })))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.select().from(sheets))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(sheets))).toEqual([]);
    expect(await withAnon(t.admin, (tx) => tx.select().from(sheets)).catch(() => [])).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(sheets).values({ ...base, title: "X", data, createdBy: ids.ownerB })))).toBe("42501");

    // A member given Docs reads and edits (and becomes the last editor), but can't bin or delete.
    await t.admin.update(sam).set({ modules: ["contacts", "docs"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    try {
      expect((await as(ids.clientUser, (tx) => tx.select().from(sheets))).map((s) => s.title)).toEqual(["Leads"]);
      const [edited] = await as(ids.clientUser, (tx) => tx.update(sheets).set({ title: "Leads 2026", updatedBy: ids.clientAdmin }).where(eq(sheets.id, sheet!.id)).returning());
      expect(edited!.updatedBy).toBe(ids.clientUser);
      // Moving it to a folder isn't an edit: the last editor stays.
      const [moved] = await as(ids.clientAdmin, (tx) => tx.update(sheets).set({ libraryFolder: "general" }).where(eq(sheets.id, sheet!.id)).returning());
      expect(moved!.updatedBy).toBe(ids.clientUser);
      expect(await pgError(as(ids.clientUser, (tx) => tx.update(sheets).set({ archivedAt: new Date() }).where(eq(sheets.id, sheet!.id))))).toBe("42501");
      expect(await as(ids.clientUser, (tx) => tx.delete(sheets).where(eq(sheets.id, sheet!.id)).returning())).toEqual([]);
      const [v] = await as(ids.clientUser, (tx) => tx.insert(sheetVersions).values({ ...base, sheetId: sheet!.id, revision: 2, title: "Leads", data, createdBy: ids.clientUser }).returning());
      expect(await as(ids.clientAdmin, (tx) => tx.update(sheetVersions).set({ label: "x" }).where(eq(sheetVersions.id, v!.id)).returning())).toEqual([]);
      expect(await as(ids.clientUser, (tx) => tx.delete(sheetVersions).where(eq(sheetVersions.id, v!.id)).returning())).toEqual([]);
      expect(await pgError(as(ids.clientUser, (tx) => tx.update(sheetVersions).set({ sheetId: ids.subA2 }).where(eq(sheetVersions.id, v!.id))))).toBe("42501");
    } finally {
      await t.admin.update(sam).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    }
    expect(await as(ids.clientUser, (tx) => tx.select().from(sheetVersions))).toEqual([]);

    expect(await pgError(as(ids.ownerA, (tx) => tx.update(sheets).set({ subAccountId: ids.subA2 }).where(eq(sheets.id, sheet!.id))))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(sheets).set({ createdBy: ids.ownerA }).where(eq(sheets.id, sheet!.id))))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.update(sheets).set({ archivedAt: new Date() }).where(eq(sheets.id, sheet!.id)));
    await as(ids.clientAdmin, (tx) => tx.update(sheets).set({ archivedAt: null }).where(eq(sheets.id, sheet!.id)));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(sheets).values({ ...base, title: " ", data, createdBy: ids.clientAdmin })))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(sheets).values({ ...base, title: "Bad", data: [1], createdBy: ids.clientAdmin })))).toBe("23514");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(sheets).values({ ...base, title: "Bad", data, source: "pdf", createdBy: ids.clientAdmin })))).toBe("23514");
    expect((await as(ids.clientAdmin, (tx) => tx.delete(sheets).where(eq(sheets.id, sheet!.id)).returning())).length).toBe(1);
    expect(await t.admin.select().from(sheetVersions).where(eq(sheetVersions.sheetId, sheet!.id))).toEqual([]);
  });
});

describe("One AI connection per client account (docs/AI-CONNECTION.md)", () => {
  it("an account uses its own key, else its agency's where the agency allows it; only the agency sets the model and the switch", async () => {
    const { agencyAiKeys } = await import("../src/schema");
    // Its own agency and client account, so earlier tests' plan and module changes don't matter.
    const owner = await t.createUser("ai-connection-owner@example.com");
    const agency = (await as(owner, (tx) => tx.execute<{ id: string }>(sql`select app.create_agency('AI Agency', 'ai-agency') as id`)))[0]!.id;
    const sub = (await as(owner, (tx) => tx.insert(subAccounts).values({ agencyId: agency, name: "AI Client" }).returning()))[0]!.id;
    const cred = (userId: string, provider: string | null) =>
      as(userId, (tx) => tx.execute<{ provider: string; model: string | null; encrypted_key: string }>(sql`select * from app.get_ai_credential(${sub}, ${provider})`));
    // No key anywhere: nothing to use.
    expect(await cred(owner, null)).toEqual([]);
    // The agency's key is used by its client accounts, with the provider's default model until the agency picks one.
    await t.admin.insert(agencyAiKeys).values({ agencyId: agency, provider: "openai", encryptedKey: "v1.agency", keyHint: "agcy" });
    expect(await cred(owner, null)).toEqual([{ provider: "openai", model: null, encrypted_key: "v1.agency" }]);
    // The client account sees only whether its agency's AI is included, never the key details.
    const state = async (userId: string) => (await as(userId, (tx) => tx.execute<{ s: string }>(sql`select app.agency_ai_state(${sub}) as s`)))[0]!.s;
    expect(await state(owner)).toBe("included");
    expect(await pgError(as(owner, (tx) => tx.execute(sql`select * from app.agency_ai_keys_for(${sub})`)))).toBe("42501");
    // Another agency sees nothing; it can't set the model or the switch either.
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.agency_ai_state(${sub})`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.set_sub_account_agency_ai(${sub}, false)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.set_agency_ai_model(${agency}, 'openai', 'gpt-5')`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.get_ai_credential(${sub}, null)`)))).toBe("42501");
    // The agency picks the model; bad names and keys it hasn't added are refused.
    await as(owner, (tx) => tx.execute(sql`select app.set_agency_ai_model(${agency}, 'openai', 'gpt-5')`));
    expect((await cred(owner, null))[0]!.model).toBe("gpt-5");
    expect(await as(owner, (tx) => tx.select({ model: agencyAiKeys.model }).from(agencyAiKeys).where(eq(agencyAiKeys.agencyId, agency)))).toEqual([{ model: "gpt-5" }]);
    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.set_agency_ai_model(${agency}, 'openai', 'bad model!')`)))).toBe("22023");
    expect(await pgError(as(owner, (tx) => tx.execute(sql`select app.set_agency_ai_model(${agency}, 'xai', 'grok-4')`)))).toBe("P0002");
    // The account's own key wins; the agency's is still used for a provider the account has no key for.
    await as(owner, (tx) => tx.insert(aiCredentials).values({ agencyId: agency, subAccountId: sub, provider: "anthropic", model: "m", encryptedKey: "v1.own", keyHint: "ownk" }));
    expect(await cred(owner, null)).toEqual([{ provider: "anthropic", model: "m", encrypted_key: "v1.own" }]);
    expect((await cred(owner, "openai"))[0]!.encrypted_key).toBe("v1.agency");
    expect((await as(owner, (tx) => tx.execute<{ k: string | null }>(sql`select app.get_agency_ai_key(${sub}, 'anthropic') as k`)))[0]!.k).toBe("v1.own");
    expect((await as(owner, (tx) => tx.execute<{ k: string | null }>(sql`select app.get_agency_ai_key(${sub}, 'openai') as k`)))[0]!.k).toBe("v1.agency");
    // The agency turns its AI off for this account: no fallback to the agency's key; the account's own key still works,
    // and the generators (the agency's own work) keep the agency's key. Only through the checked function.
    expect(await pgError(as(owner, (tx) => tx.execute(sql`update public.sub_accounts set agency_ai = false where id = ${sub}`)))).toBe("42501");
    await as(owner, (tx) => tx.execute(sql`select app.set_sub_account_agency_ai(${sub}, false)`));
    expect(await state(owner)).toBe("off");
    expect(await cred(owner, "openai")).toEqual([]);
    expect((await cred(owner, null))[0]!.encrypted_key).toBe("v1.own");
    expect((await as(owner, (tx) => tx.execute<{ k: string | null }>(sql`select app.get_agency_ai_key(${sub}, 'openai') as k`)))[0]!.k).toBe("v1.agency");
    await t.admin.delete(aiCredentials).where(eq(aiCredentials.subAccountId, sub));
    expect(await cred(owner, null)).toEqual([]);
    await as(owner, (tx) => tx.execute(sql`select app.set_sub_account_agency_ai(${sub}, true)`));
    expect((await cred(owner, null))[0]!.encrypted_key).toBe("v1.agency");
    await t.admin.delete(agencyAiKeys).where(eq(agencyAiKeys.agencyId, agency));
    expect(await state(owner)).toBe("none");
    // The resolver itself is internal.
    expect(await pgError(as(owner, (tx) => tx.execute(sql`select * from app.ai_key_resolve(${sub}, null)`)))).toBe("42501");
  });
});

describe("blocking a contact's messages (app.set_contact_messages_blocked)", () => {
  it("only people with \"Send messages\" who can see the contact; another agency can't; anon and the service can't call it", async () => {
    const [aContact] = await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.subAccountId, ids.subA1)).limit(1);
    const block = (uid: string) => as(uid, (tx) => tx.execute(sql`select app.set_contact_messages_blocked(${aContact!.id}::uuid, true)`));
    expect(await pgError(block(ids.ownerB))).toBe("42501");
    expect(await pgError(block(ids.clientUser))).toBe("42501"); // contacts only, no "Send messages"
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.set_contact_messages_blocked(${aContact!.id}::uuid, true)`)))).toBe("42501");
    expect(await pgError(withService(t.admin, (tx) => tx.execute(sql`select app.set_contact_messages_blocked(${aContact!.id}::uuid, true)`)))).toBe("42501");
    const [row] = await t.admin.select({ at: contacts.messagesBlockedAt }).from(contacts).where(eq(contacts.id, aContact!.id));
    expect(row!.at).toBeNull();
  });
});

describe("deleting messages and conversations (app.delete_conversation_message, app.delete_conversations)", () => {
  it("only people with \"Send messages\" in scope; another agency, anon and the service can't; a plain table delete needs it too", async () => {
    const { conversations, messages } = await import("../src/schema");
    const [c] = await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.subAccountId, ids.subA1)).limit(1);
    const [conv] = await t.admin.insert(conversations).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, contactId: c!.id }).onConflictDoNothing().returning({ id: conversations.id });
    const convId = conv?.id ?? (await t.admin.select({ id: conversations.id }).from(conversations).where(eq(conversations.contactId, c!.id)))[0]!.id;
    const [m] = await t.admin.insert(messages).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, conversationId: convId, direction: "note", channel: "note", body: "keep", status: "sent", sentBy: ids.ownerA }).returning({ id: messages.id });
    const delMsg = sql`select app.delete_conversation_message(${m!.id}::uuid)`;
    const delConv = sql`select app.delete_conversations(${ids.subA1}::uuid, array[${convId}::uuid])`;
    for (const uid of [ids.ownerB, ids.clientUser]) {
      expect(await pgError(as(uid, (tx) => tx.execute(delMsg)))).toBe("42501");
      expect(await pgError(as(uid, (tx) => tx.execute(delConv)))).toBe("42501");
      await as(uid, (tx) => tx.delete(conversations).where(eq(conversations.id, convId)));
    }
    for (const run of [(q: ReturnType<typeof sql>) => withAnon(t.admin, (tx) => tx.execute(q)), (q: ReturnType<typeof sql>) => withService(t.admin, (tx) => tx.execute(q))]) {
      expect(await pgError(run(delMsg))).toBe("42501");
      expect(await pgError(run(delConv))).toBe("42501");
    }
    expect((await t.admin.select().from(messages).where(eq(messages.id, m!.id))).length).toBe(1);
    expect((await t.admin.select().from(conversations).where(eq(conversations.id, convId))).length).toBe(1);
  });
});

describe("notify team step (app.workflow_notify_people, app.workflow_notify_context)", () => {
  it("only the automations runner (app_service) finds the people to tell and the appointment / form behind a run", async () => {
    for (const fn of ["app.workflow_notify_people(uuid, text[], uuid[])", "app.workflow_notify_context(uuid)"]) {
      for (const role of ["anon", "authenticated", "public"]) {
        const r = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege(${role}, ${fn}, 'execute') as ok`);
        expect(r[0]!.ok).toBe(false);
      }
      const s = await t.admin.execute<{ ok: boolean }>(sql`select has_function_privilege('app_service', ${fn}, 'execute') as ok`);
      expect(s[0]!.ok).toBe(true);
    }
  });
});

describe("Build with AI (ai_build_sessions, ai_build_messages, ai_build_checkpoints)", () => {
  it("the account's Funnels people use them; another agency, a team member without Funnels and anon can't; messages and checkpoints can't be changed", async () => {
    const { aiBuildSessions, aiBuildMessages, aiBuildCheckpoints } = await import("../src/schema");
    const [s] = await as(ids.ownerA, (tx) => tx.insert(aiBuildSessions).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, title: "Masterclass funnel", createdBy: ids.ownerA }).returning());
    await as(ids.clientAdmin, (tx) => tx.insert(aiBuildMessages).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, sessionId: s!.id, turn: 1, seq: 1, role: "user", content: { text: "Build it" } }));
    await as(ids.ownerA, (tx) => tx.insert(aiBuildCheckpoints).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, sessionId: s!.id, turn: 1, version: 1, summary: "v1" }));

    expect(await as(ids.clientAdmin, (tx) => tx.select().from(aiBuildSessions))).toHaveLength(1);
    expect(await as(ids.clientAdmin, (tx) => tx.select().from(aiBuildMessages))).toHaveLength(1);
    for (const uid of [ids.ownerB, ids.clientUser]) {
      expect(await as(uid, (tx) => tx.select().from(aiBuildSessions))).toHaveLength(0);
      expect(await as(uid, (tx) => tx.select().from(aiBuildMessages))).toHaveLength(0);
      expect(await as(uid, (tx) => tx.select().from(aiBuildCheckpoints))).toHaveLength(0);
    }
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(aiBuildSessions).values({ agencyId: ids.agencyA, subAccountId: ids.subA1 })))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(aiBuildMessages).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, sessionId: s!.id, turn: 1, seq: 2, role: "user", content: {} })))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(aiBuildSessions)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(aiBuildMessages).set({ content: { text: "edited" } })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.delete(aiBuildCheckpoints)))).toBe("42501");

    // A session goes with its thread and checkpoints, and its changes are audited.
    await as(ids.ownerA, (tx) => tx.delete(aiBuildSessions).where(eq(aiBuildSessions.id, s!.id)));
    expect(await t.admin.select().from(aiBuildMessages).where(eq(aiBuildMessages.sessionId, s!.id))).toHaveLength(0);
    const audited = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type like 'ai_build_%'`);
    expect(audited[0]!.n).toBeGreaterThanOrEqual(4);
  });
});

describe("folders and websites (asset_folders, websites; docs/FUNNELS.md \"Folders\" and \"Websites\")", () => {
  it("the account's Funnels users read and change them; nobody else; changes are audited", async () => {
    const { assetFolders, websites, funnels } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const [folder] = await as(ids.clientAdmin, (tx) => tx.insert(assetFolders).values({ ...base, kind: "funnel", name: "Masterclasses" }).returning());
    const [site] = await as(ids.clientAdmin, (tx) => tx.insert(websites).values({ ...base, name: "Clinic website" }).returning());
    expect(await as(ids.ownerA, (tx) => tx.select().from(assetFolders))).toHaveLength(1);
    expect(await as(ids.clientUser, (tx) => tx.select().from(assetFolders))).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(websites))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(websites))).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(websites)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(assetFolders)))).toBe("42501");
    // Another agency can't add to this account, or change or delete these.
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(assetFolders).values({ ...base, kind: "funnel", name: "X" })))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(websites).values({ ...base, name: "X" })))).toBe("42501");
    await as(ids.ownerB, (tx) => tx.update(websites).set({ name: "Hijacked" }));
    await as(ids.ownerB, (tx) => tx.delete(assetFolders));
    expect((await t.admin.select().from(websites).where(eq(websites.id, site!.id)))[0]!.name).toBe("Clinic website");
    expect(await t.admin.select().from(assetFolders).where(eq(assetFolders.id, folder!.id))).toHaveLength(1);
    // Names are unique per kind, page folders need their site.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(assetFolders).values({ ...base, kind: "funnel", name: "masterclasses" })))).toBe("23505");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(assetFolders).values({ ...base, kind: "page", name: "Programs" })))).toBe("23514");
    const [pageFolder] = await as(ids.ownerA, (tx) => tx.insert(assetFolders).values({ ...base, kind: "page", websiteId: site!.id, name: "Programs" }).returning());

    // A funnel goes into a funnel folder only; deleting the folder keeps the funnel (no folder).
    const [f] = await as(ids.ownerA, (tx) => tx.insert(funnels).values({ ...base, name: "Folder test", type: "blank" }).returning());
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(funnels).set({ folderId: pageFolder!.id }).where(eq(funnels.id, f!.id))))).toBe("22023");
    await as(ids.ownerA, (tx) => tx.update(funnels).set({ folderId: folder!.id }).where(eq(funnels.id, f!.id)));
    // A folder of another account can't be used.
    const [other] = await as(ids.ownerA, (tx) => tx.insert(assetFolders).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, kind: "funnel", name: "Other" }).returning());
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(funnels).set({ folderId: other!.id }).where(eq(funnels.id, f!.id))))).toBe("23503");
    await as(ids.clientAdmin, (tx) => tx.delete(assetFolders).where(eq(assetFolders.id, folder!.id)));
    expect((await t.admin.select().from(funnels).where(eq(funnels.id, f!.id)))[0]!.folderId).toBeNull();

    // Pages join a site and its folders; leaving the site leaves the folder too; deleting the site keeps the page.
    const [p] = await as(ids.ownerA, (tx) => tx.insert(pages).values({ ...base, title: "Coaching", slug: "site-coaching", content: { sections: [] } }).returning());
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(pages).set({ siteFolderId: pageFolder!.id }).where(eq(pages.id, p!.id))))).toBe("22023");
    await as(ids.ownerA, (tx) => tx.update(pages).set({ websiteId: site!.id, siteFolderId: pageFolder!.id }).where(eq(pages.id, p!.id)));
    await as(ids.ownerA, (tx) => tx.update(pages).set({ websiteId: null }).where(eq(pages.id, p!.id)));
    expect((await t.admin.select().from(pages).where(eq(pages.id, p!.id)))[0]).toMatchObject({ websiteId: null, siteFolderId: null });
    await as(ids.ownerA, (tx) => tx.update(pages).set({ websiteId: site!.id, siteFolderId: pageFolder!.id }).where(eq(pages.id, p!.id)));

    // Visitors get the published menu of a published page's published site, with the site's live page addresses.
    const chrome = (id: string) => withAnon(t.admin, (tx) => tx.execute<{ c: Record<string, unknown> | null }>(sql`select app.page_site_chrome(${id}::uuid) as c`)).then((r) => r[0]!.c);
    expect(await chrome(p!.id)).toBeNull();
    await t.admin.update(pages).set({ publishedContent: { sections: [] }, publishedAt: new Date() }).where(eq(pages.id, p!.id));
    const nav = { items: [{ id: "a", label: "Coaching", pageId: p!.id }], cta: null };
    await as(ids.clientAdmin, (tx) => tx.update(websites).set({ nav }).where(eq(websites.id, site!.id)));
    expect(await chrome(p!.id)).toBeNull();
    await as(ids.clientAdmin, (tx) => tx.update(websites).set({ status: "published", publishedChrome: { name: "Clinic website", nav, footer: {}, theme: {} } }).where(eq(websites.id, site!.id)));
    expect(await chrome(p!.id)).toMatchObject({ websiteId: site!.id, chrome: { nav }, slugs: { [p!.id]: "site-coaching" } });

    await as(ids.clientAdmin, (tx) => tx.delete(websites).where(eq(websites.id, site!.id)));
    expect((await t.admin.select().from(pages).where(eq(pages.id, p!.id)))[0]).toMatchObject({ websiteId: null, siteFolderId: null });
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "websites"), eq(auditLog.entityId, site!.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["delete", "insert", "update", "update"]);
    await t.admin.delete(pages).where(eq(pages.id, p!.id));
    await t.admin.delete(funnels).where(eq(funnels.id, f!.id));
  });
});

describe("portal branding (portal_settings, docs/COURSES.md \"Portal branding\")", () => {
  it("Courses or Community reads, account admins write, other agencies and visitors see nothing; app.portal_look is the server's only", async () => {
    const { portalSettings } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const sam = subAccountMembers;
    try {
      // The admin saves; one row per account.
      const [row] = await as(ids.clientAdmin, (tx) => tx.insert(portalSettings).values({ ...base, portalName: "Academy", brandColor: "#112233", memberAlias: "Students" }).returning());
      expect(row!.defaultTheme).toBe("light");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(portalSettings).values({ ...base, portalName: "Twice" })))).toBe("23505");
      // Bad values never land: http images, other colours, themes or fonts, long text.
      for (const bad of [{ logoUrl: "http://x.test/a.png" }, { brandColor: "#ABCDEF" }, { defaultTheme: "blue" }, { font: "Comic Sans" }, { memberAlias: "x".repeat(41) }]) {
        expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(portalSettings).set(bad).where(eq(portalSettings.id, row!.id))))).toBe("23514");
      }
      // A member with Courses reads but can't write; with neither module, nothing.
      expect(await as(ids.clientUser, (tx) => tx.select().from(portalSettings))).toEqual([]);
      await t.admin.update(sam).set({ modules: ["contacts", "courses"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
      expect((await as(ids.clientUser, (tx) => tx.select().from(portalSettings))).map((r) => r.portalName)).toEqual(["Academy"]);
      expect(await as(ids.clientUser, (tx) => tx.update(portalSettings).set({ portalName: "Mine" }).where(eq(portalSettings.id, row!.id)).returning())).toEqual([]);
      expect(await as(ids.clientUser, (tx) => tx.delete(portalSettings).where(eq(portalSettings.id, row!.id)).returning())).toEqual([]);
      // Another agency and visitors: nothing, and no writes into this account.
      expect(await as(ids.ownerB, (tx) => tx.select().from(portalSettings))).toEqual([]);
      expect(await pgError(as(ids.ownerB, (tx) => tx.insert(portalSettings).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, portalName: "x" })))).toBe("42501");
      expect(await withAnon(t.admin, (tx) => tx.select().from(portalSettings)).catch(() => [])).toEqual([]);
      // The look: the server only, with the saved name and colour, and the brand kit's when "fallback only".
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.portal_look(${ids.subA1}::uuid)`)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.portal_look(${ids.subA1}::uuid)`)))).toBe("42501");
      const look = await withService(t.admin, (tx) => tx.execute<{ l: { name: string; brand_color: string; member_alias: string; default_theme: string } }>(sql`select app.portal_look(${ids.subA1}::uuid) as l`));
      expect(look[0]!.l).toMatchObject({ name: "Academy", brand_color: "#112233", member_alias: "Students", default_theme: "light" });
      const plain = await withService(t.admin, (tx) => tx.execute<{ l: { name: string; member_alias: string | null } }>(sql`select app.portal_look(${ids.subA1}::uuid, true) as l`));
      expect(plain[0]!.l.name).not.toBe("Academy");
      expect(plain[0]!.l.member_alias).toBeNull();
    } finally {
      await t.admin.update(sam).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
      await t.admin.delete(portalSettings).where(eq(portalSettings.subAccountId, ids.subA1));
    }
  });
});

describe("member portals (portals, docs/MULTI-PORTAL.md)", () => {
  it("each account's first portal has its id; Courses or Community reads, admins write; rows without a portal are the first portal's", async () => {
    const { portals, courses, communities, domains } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const sam = subAccountMembers;
    try {
      // Every account has its first portal, with the account's own id.
      const first = await t.admin.select().from(portals).where(eq(portals.subAccountId, ids.subA1));
      expect(first.map((p) => [p.id, p.name, p.status])).toEqual([[ids.subA1, "Main community", "active"]]);
      // The admin adds a second; bad names and statuses never land.
      const [vip] = await as(ids.clientAdmin, (tx) => tx.insert(portals).values({ ...base, name: "VIP" }).returning());
      for (const bad of [{ name: " " }, { name: "x".repeat(81) }, { status: "deleted" }]) {
        expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(portals).set(bad).where(eq(portals.id, vip!.id))))).toBe("23514");
      }
      // A member with neither module sees nothing; with Courses reads but can't write.
      expect(await as(ids.clientUser, (tx) => tx.select().from(portals))).toEqual([]);
      await t.admin.update(sam).set({ modules: ["contacts", "courses"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
      expect((await as(ids.clientUser, (tx) => tx.select().from(portals))).map((p) => p.name).sort()).toEqual(["Main community", "VIP"]);
      expect(await as(ids.clientUser, (tx) => tx.update(portals).set({ name: "Mine" }).where(eq(portals.id, vip!.id)).returning())).toEqual([]);
      expect(await pgError(as(ids.clientUser, (tx) => tx.insert(portals).values({ ...base, name: "Sneaky" })))).toBe("42501");
      // Another agency and visitors: nothing, and no writes into this account.
      expect(await as(ids.ownerB, (tx) => tx.select().from(portals).where(eq(portals.subAccountId, ids.subA1)))).toEqual([]);
      expect(await pgError(as(ids.ownerB, (tx) => tx.insert(portals).values({ ...base, name: "x" })))).toBe("42501");
      expect(await withAnon(t.admin, (tx) => tx.select().from(portals)).catch(() => [])).toEqual([]);

      // Rows that leave the portal out are the first portal's; they can be put in another of the same account only.
      const [plain] = await t.admin.insert(courses).values({ ...base, title: "Plain course" }).returning();
      expect(plain!.portalId).toBe(ids.subA1);
      const [vipCourse] = await t.admin.insert(courses).values({ ...base, title: "VIP course", portalId: vip!.id }).returning();
      expect(vipCourse!.portalId).toBe(vip!.id);
      expect(await pgError(t.admin.insert(courses).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, title: "Elsewhere", portalId: vip!.id }))).toBe("23503");
      // A course's group is in its course's portal, whatever the insert says.
      const [group] = await t.admin.select().from(communities).where(eq(communities.courseId, vipCourse!.id));
      expect(group!.portalId).toBe(vip!.id);
      const [moved] = await t.admin.update(communities).set({ portalId: ids.subA1 }).where(eq(communities.id, group!.id)).returning();
      expect(moved!.portalId).toBe(vip!.id);
      const [loose] = await t.admin.insert(communities).values({ ...base, name: "Loose group" }).returning();
      expect(loose!.portalId).toBe(ids.subA1);
      // A portal domain belongs to a portal; a site domain to none.
      const [pd] = await t.admin.insert(domains).values({ ...base, hostname: "members.portals-test.example.com", purpose: "portal" }).returning();
      expect(pd!.portalId).toBe(ids.subA1);
      const [sd] = await t.admin.insert(domains).values({ ...base, hostname: "www.portals-test.example.com", portalId: vip!.id }).returning();
      expect(sd!.portalId).toBeNull();
      await t.admin.update(domains).set({ purpose: "site" }).where(eq(domains.id, pd!.id));
      expect((await t.admin.select().from(domains).where(eq(domains.id, pd!.id)))[0]!.portalId).toBeNull();
      await t.admin.delete(domains).where(sql`id in (${pd!.id}, ${sd!.id})`);

      // A new account gets its first portal as it is added.
      const [acct] = await t.admin.execute<{ id: string }>(sql`insert into sub_accounts (agency_id, name) values (${ids.agencyA}, 'Portal test account') returning id`);
      expect((await t.admin.select().from(portals).where(eq(portals.subAccountId, acct!.id))).map((p) => p.id)).toEqual([acct!.id]);
      await t.admin.execute(sql`delete from sub_accounts where id = ${acct!.id}`);
      expect(await t.admin.select().from(portals).where(eq(portals.subAccountId, acct!.id))).toEqual([]);

      // Removing a portal removes what is in it.
      await t.admin.delete(portals).where(eq(portals.id, vip!.id));
      expect(await t.admin.select().from(courses).where(eq(courses.id, vipCourse!.id))).toEqual([]);
      await t.admin.delete(communities).where(eq(communities.courseId, plain!.id));
      await t.admin.delete(courses).where(eq(courses.id, plain!.id));
      await t.admin.delete(communities).where(eq(communities.id, loose!.id));
    } finally {
      await t.admin.update(sam).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
      await t.admin.delete(portals).where(sql`sub_account_id = ${ids.subA1} and id <> ${ids.subA1}`);
    }
  });
});

describe("watch time and portal visits (lesson_watch_stats, portal_visits; docs/COURSES.md \"Watch time\", \"Portal visits\")", () => {
  it("only the portal's server functions write them; Courses (and Community, for visits) read; other agencies and visitors see nothing", async () => {
    const { lessonWatchStats, portalVisits } = await import("../src/schema");
    const sam = subAccountMembers;
    const [contact] = await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email)
      values (${ids.agencyA}, ${ids.subA1}, 'Visitor', 'visits-rls@example.com') returning id`);
    try {
      // Nobody writes them as a user, not even the account's admin.
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(portalVisits).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, contactId: contact!.id, day: "2026-12-01" })))).toBe("42501");
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_portal_visit(${ids.subA1}::uuid, ${contact!.id}::uuid)`)))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.student_portal_visit(${ids.subA1}::uuid, ${contact!.id}::uuid)`)))).toBe("42501");
      await withService(t.admin, (tx) => tx.execute(sql`select app.student_portal_visit(${ids.subA1}::uuid, ${contact!.id}::uuid)`));
      expect((await as(ids.clientAdmin, (tx) => tx.select().from(portalVisits))).map((r) => r.pageViews)).toEqual([1]);
      // A member with only Contacts: nothing; with Community: visits, but not watch stats (Courses).
      expect(await as(ids.clientUser, (tx) => tx.select().from(portalVisits))).toEqual([]);
      await t.admin.update(sam).set({ modules: ["contacts", "community"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
      expect(await as(ids.clientUser, (tx) => tx.select().from(portalVisits))).toHaveLength(1);
      expect(await as(ids.clientUser, (tx) => tx.select().from(lessonWatchStats))).toEqual([]);
      expect(await as(ids.clientUser, (tx) => tx.update(portalVisits).set({ pageViews: 99 }).returning()).catch(() => [])).toEqual([]);
      // Another agency and visitors: nothing.
      expect(await as(ids.ownerB, (tx) => tx.select().from(portalVisits))).toEqual([]);
      expect(await withAnon(t.admin, (tx) => tx.select().from(portalVisits)).catch(() => [])).toEqual([]);
      expect(await withAnon(t.admin, (tx) => tx.select().from(lessonWatchStats)).catch(() => [])).toEqual([]);
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.student_save_video_position(${ids.subA1}::uuid, ${contact!.id}::uuid, gen_random_uuid(), 10, 100)`)))).toBe("42501");
    } finally {
      await t.admin.update(sam).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
      await t.admin.execute(sql`delete from contacts where id = ${contact!.id}`);
    }
  });
});

describe("the portal's About page (portal_about_stats; docs/COURSES.md \"About page\")", () => {
  it("only the portal's server functions count and join; Courses or Community read; other agencies and visitors see nothing", async () => {
    const { portalAboutStats } = await import("../src/schema");
    const sam = subAccountMembers;
    try {
      // Nobody writes the counts as a user, and the server functions aren't for users or visitors.
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(portalAboutStats).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, day: "2026-12-01", visits: 1 })))).toBe("42501");
      for (const call of [sql`select app.portal_about_count(${ids.subA1}::uuid, 'visit')`, sql`select app.portal_about(${ids.subA1}::uuid)`, sql`select app.portal_join(${ids.subA1}::uuid, 'A', 'B', 'about-rls@example.com', '{}')`]) {
        expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(call)))).toBe("42501");
        expect(await pgError(withAnon(t.admin, (tx) => tx.execute(call)))).toBe("42501");
      }
      await withService(t.admin, (tx) => tx.execute(sql`select app.portal_about_count(${ids.subA1}::uuid, 'visit')`));
      expect((await as(ids.clientAdmin, (tx) => tx.select().from(portalAboutStats))).map((r) => r.visits)).toEqual([1]);
      // With only Contacts: nothing; with Community: the counts, read only.
      expect(await as(ids.clientUser, (tx) => tx.select().from(portalAboutStats))).toEqual([]);
      await t.admin.update(sam).set({ modules: ["contacts", "community"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
      expect(await as(ids.clientUser, (tx) => tx.select().from(portalAboutStats))).toHaveLength(1);
      expect(await as(ids.clientUser, (tx) => tx.update(portalAboutStats).set({ visits: 99 }).returning()).catch(() => [])).toEqual([]);
      expect(await as(ids.ownerB, (tx) => tx.select().from(portalAboutStats))).toEqual([]);
      expect(await withAnon(t.admin, (tx) => tx.select().from(portalAboutStats)).catch(() => [])).toEqual([]);
      // With the About page off, joining is closed and nobody is added.
      const [r] = await withService(t.admin, (tx) => tx.execute<{ r: string }>(sql`select app.portal_join(${ids.subA1}::uuid, 'A', 'B', 'about-rls@example.com', '{}') as r`));
      expect(r!.r).toBe("closed");
    } finally {
      await t.admin.update(sam).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
      await t.admin.delete(portalAboutStats).where(sql`sub_account_id = ${ids.subA1}`);
    }
  });
});

describe("invite links (community_invites; docs/COURSES.md \"Invite links\")", () => {
  it("account managers make and change them; Community reads them; the token and uses are the database's; other agencies and visitors see nothing", async () => {
    const { communityInvites } = await import("../src/schema");
    const sam = subAccountMembers;
    await t.admin.execute(sql`select app.ensure_general_community(${ids.subA1})`);
    const [g] = await t.admin.execute<{ id: string }>(sql`select id from communities where sub_account_id = ${ids.subA1} and kind = 'general'`);
    try {
      const [link] = await as(ids.clientAdmin, (tx) => tx.insert(communityInvites).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, communityId: g!.id, token: "0".repeat(32), uses: 9 }).returning());
      expect(link).toMatchObject({ uses: 0, createdBy: ids.clientAdmin });
      expect(link!.token).not.toBe("0".repeat(32));
      expect(await pgError(as(ids.clientAdmin, (tx) => tx.update(communityInvites).set({ uses: 0 }).where(eq(communityInvites.id, link!.id))))).toBe("42501");
      // With only Contacts: nothing; with Community: read only.
      expect(await as(ids.clientUser, (tx) => tx.select().from(communityInvites))).toEqual([]);
      await t.admin.update(sam).set({ modules: ["contacts", "community"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
      expect(await as(ids.clientUser, (tx) => tx.select().from(communityInvites))).toHaveLength(1);
      expect(await as(ids.clientUser, (tx) => tx.update(communityInvites).set({ label: "x" }).returning())).toEqual([]);
      expect(await as(ids.clientUser, (tx) => tx.delete(communityInvites).returning())).toEqual([]);
      // Another agency and visitors: nothing, and no links into this account.
      expect(await as(ids.ownerB, (tx) => tx.select().from(communityInvites))).toEqual([]);
      expect(await pgError(as(ids.ownerB, (tx) => tx.insert(communityInvites).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, communityId: g!.id })))).toBe("42501");
      expect(await withAnon(t.admin, (tx) => tx.select().from(communityInvites)).catch(() => [])).toEqual([]);
      for (const call of [sql`select app.portal_invite(${ids.subA1}::uuid, ${link!.token})`, sql`select app.portal_invite_join(${ids.subA1}::uuid, ${link!.token}, 'A', 'B', 'invite-rls@example.com')`]) {
        expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(call)))).toBe("42501");
        expect(await pgError(withAnon(t.admin, (tx) => tx.execute(call)))).toBe("42501");
      }
    } finally {
      await t.admin.update(sam).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
      await t.admin.execute(sql`delete from community_invites where sub_account_id = ${ids.subA1}`);
    }
  });
});

describe("booking menus (booking_menus; docs/CALENDARS.md \"Booking menus\")", () => {
  it("everyone with Calendars reads them, managers write, the public page shows only the account's active calendars", async () => {
    const { bookingMenus, calendars } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const booker = await t.createUser("menus-booker@example.com");
    await as(ids.ownerA, (tx) => tx.insert(subAccountMembers).values({ ...base, userId: booker, role: "user", modules: ["calendars"] }));
    const [open, paused] = await t.admin.insert(calendars).values([
      { ...base, name: "Menu consult" },
      { ...base, name: "Menu paused", status: "paused" },
    ]).returning();
    const [other] = await t.admin.insert(calendars).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, name: "Other account's" }).returning();

    // Managers write; a member with Calendars reads but can't write; others see nothing.
    const [m] = await as(ids.clientAdmin, (tx) => tx.insert(bookingMenus).values({ ...base, name: "Services", calendarIds: [paused!.id, other!.id, open!.id] }).returning());
    expect(await as(booker, (tx) => tx.select().from(bookingMenus))).toHaveLength(1);
    expect(await pgError(as(booker, (tx) => tx.insert(bookingMenus).values({ ...base, name: "Mine" })))).toBe("42501");
    expect(await as(booker, (tx) => tx.update(bookingMenus).set({ name: "Hacked" }).returning())).toEqual([]);
    expect(await as(booker, (tx) => tx.delete(bookingMenus).returning())).toEqual([]);
    expect(await as(ids.clientUser, (tx) => tx.select().from(bookingMenus))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(bookingMenus))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(bookingMenus).values({ ...base, name: "Theirs" })))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(bookingMenus)))).toBe("42501");
    // The database checks what a menu can be.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(bookingMenus).values({ ...base, name: "  " })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(bookingMenus).values({ ...base, name: "Big", calendarIds: Array.from({ length: 21 }, () => open!.id) })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(bookingMenus).values({ ...base, name: "Odd", status: "draft" })))).toBe("23514");

    // Signed out, through the function only: the account's active calendars, in the menu's order; the other account's
    // calendar and the paused one aren't shown.
    const pub = () => withAnon(t.admin, (tx) => tx.execute<{ name: string; business_name: string; calendars: { id: string; name: string }[] }>(sql`select * from app.get_public_booking_menu(${m!.id})`));
    const [row] = await pub();
    expect(row!.name).toBe("Services");
    expect(row!.calendars.map((c) => c.name)).toEqual(["Menu consult"]);
    expect(Object.keys(row!.calendars[0]!).sort()).toEqual(["description", "durationMinutes", "durationOptions", "hostName", "hostPhotoUrl", "id", "kind", "location", "name", "seatsPerSlot"]);
    await t.admin.update(calendars).set({ status: "active" }).where(eq(calendars.id, paused!.id));
    expect((await pub())[0]!.calendars.map((c) => c.name)).toEqual(["Menu paused", "Menu consult"]);
    // Turned off: gone.
    await as(ids.clientAdmin, (tx) => tx.update(bookingMenus).set({ status: "inactive" }).where(eq(bookingMenus.id, m!.id)));
    expect(await pub()).toHaveLength(0);

    // Audited; updated_at moves.
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "booking_menus"), eq(auditLog.entityId, m!.id)));
    expect(audits.map((a) => a.action).sort()).toEqual(["insert", "update"]);
    const [after] = await t.admin.select().from(bookingMenus).where(eq(bookingMenus.id, m!.id));
    expect(+after!.updatedAt).toBeGreaterThanOrEqual(+m!.updatedAt);
    expect(await as(ids.clientAdmin, (tx) => tx.delete(bookingMenus).where(eq(bookingMenus.id, m!.id)).returning())).toHaveLength(1);
  });
});

describe("blocked time (calendar_blocks; docs/CALENDARS.md \"Blocking off time\")", () => {
  it("everyone with Calendars reads them and blocks their own time, managers block anything; booking pages read them on the server only", async () => {
    const { calendarBlocks, calendars, calendarMembers } = await import("../src/schema");
    const base = { agencyId: ids.agencyA, subAccountId: ids.subA1 };
    const booker = await t.createUser("blocks-booker@example.com");
    await as(ids.ownerA, (tx) => tx.insert(subAccountMembers).values({ ...base, userId: booker, role: "user", modules: ["calendars"] }));
    const [single, team] = await t.admin
      .insert(calendars)
      .values([
        { ...base, name: "Blocks single", ownerUserId: booker },
        { ...base, name: "Blocks team", kind: "round_robin" },
      ])
      .returning();
    const [member] = await t.admin.insert(calendarMembers).values({ ...base, calendarId: team!.id, userId: booker }).returning();
    const at = (h: number) => new Date(Date.UTC(2031, 0, 6, h));

    // Managers block a calendar or anyone's time; a member with Calendars only their own time.
    const [calBlock] = await as(ids.clientAdmin, (tx) => tx.insert(calendarBlocks).values({ ...base, calendarId: single!.id, title: "Maintenance", startsAt: at(9), endsAt: at(10) }).returning());
    const [adminForBooker] = await as(ids.clientAdmin, (tx) => tx.insert(calendarBlocks).values({ ...base, userId: booker, startsAt: at(11), endsAt: at(12) }).returning());
    const [own] = await as(booker, (tx) => tx.insert(calendarBlocks).values({ ...base, userId: booker, title: "Lunch", startsAt: at(13), endsAt: at(14) }).returning());
    expect(await pgError(as(booker, (tx) => tx.insert(calendarBlocks).values({ ...base, userId: ids.clientAdmin, startsAt: at(9), endsAt: at(10) })))).toBe("42501");
    expect(await pgError(as(booker, (tx) => tx.insert(calendarBlocks).values({ ...base, calendarId: single!.id, startsAt: at(9), endsAt: at(10) })))).toBe("42501");
    expect(await as(booker, (tx) => tx.select().from(calendarBlocks))).toHaveLength(3);
    expect(await as(booker, (tx) => tx.delete(calendarBlocks).where(eq(calendarBlocks.id, calBlock!.id)).returning())).toEqual([]);
    expect(await as(booker, (tx) => tx.update(calendarBlocks).set({ title: "Mine now" }).where(eq(calendarBlocks.id, calBlock!.id)).returning())).toEqual([]);
    expect(await as(booker, (tx) => tx.update(calendarBlocks).set({ userId: ids.clientAdmin }).where(eq(calendarBlocks.id, own!.id)).returning()).catch((e) => pgError(Promise.reject(e)))).toBe("42501");
    expect(await as(ids.clientUser, (tx) => tx.select().from(calendarBlocks))).toEqual([]);
    expect(await as(ids.ownerB, (tx) => tx.select().from(calendarBlocks))).toEqual([]);
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(calendarBlocks).values({ ...base, userId: ids.ownerB, startsAt: at(9), endsAt: at(10) })))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.select().from(calendarBlocks)))).toBe("42501");
    // The database checks what a block can be.
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(calendarBlocks).values({ ...base, startsAt: at(9), endsAt: at(10) })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(calendarBlocks).values({ ...base, userId: booker, calendarId: single!.id, startsAt: at(9), endsAt: at(10) })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(calendarBlocks).values({ ...base, userId: booker, startsAt: at(10), endsAt: at(9) })))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(calendarBlocks).values({ ...base, userId: booker, startsAt: at(9), endsAt: new Date(at(9).getTime() + 32 * 86_400_000) })))).toBe("23514");
    // The same person's time blocked in another client account doesn't count here.
    await t.admin.insert(calendarBlocks).values({ agencyId: ids.agencyA, subAccountId: ids.subA2, userId: booker, startsAt: at(15), endsAt: at(16) });

    // Booking pages: on the server only. The one-person calendar gets its own block and its host's (whole calendar); the
    // team calendar gets the host's blocks by member.
    const blocksOf = (calendarId: string) =>
      withService(t.admin, (tx) => tx.execute<{ member_id: string | null; starts_at: Date }>(sql`select * from app.calendar_time_blocks(${calendarId}::uuid, ${at(0).toISOString()}::timestamptz, ${at(23).toISOString()}::timestamptz) order by starts_at`));
    const hours = (rows: { starts_at: Date }[]) => rows.map((r) => new Date(r.starts_at).getUTCHours());
    const s = await blocksOf(single!.id);
    expect(hours(s)).toEqual([9, 11, 13]);
    expect(s.every((r) => r.member_id === null)).toBe(true);
    const tm = await blocksOf(team!.id);
    expect(hours(tm)).toEqual([11, 13]);
    expect(tm.every((r) => r.member_id === member!.id)).toBe(true);
    for (const who of [booker, ids.clientAdmin]) {
      expect(await pgError(as(who, (tx) => tx.execute(sql`select * from app.calendar_time_blocks(${single!.id}::uuid, now(), now() + interval '1 day')`)))).toBe("42501");
    }
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.calendar_time_blocks(${single!.id}::uuid, now(), now() + interval '1 day')`)))).toBe("42501");

    // Audited; the person removes their own, a manager anyone's.
    const audits = await t.admin.select().from(auditLog).where(and(eq(auditLog.entityType, "calendar_blocks"), eq(auditLog.entityId, own!.id)));
    expect(audits.map((a) => a.action)).toEqual(["insert"]);
    expect(await as(booker, (tx) => tx.delete(calendarBlocks).where(eq(calendarBlocks.id, own!.id)).returning())).toHaveLength(1);
    expect(await as(ids.clientAdmin, (tx) => tx.delete(calendarBlocks).where(eq(calendarBlocks.id, adminForBooker!.id)).returning())).toHaveLength(1);
    // Deleting the calendar removes its blocks.
    await t.admin.delete(calendars).where(eq(calendars.id, single!.id));
    expect(await t.admin.select().from(calendarBlocks).where(eq(calendarBlocks.id, calBlock!.id))).toEqual([]);
  });
});

describe("agency alert emails (1214, 1215)", () => {
  it("agency members read them, only owners change them, clients and other agencies see nothing, addresses are tidied", async () => {
    const { agencyAlertSettings } = await import("../src/schema");
    const read = (userId: string) => as(userId, (tx) => tx.select({ emails: agencyAlertSettings.emails }).from(agencyAlertSettings).where(eq(agencyAlertSettings.agencyId, ids.agencyA)));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(agencyAlertSettings).values({ agencyId: ids.agencyA, emails: ["x@client.example"] })))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(agencyAlertSettings).values({ agencyId: ids.agencyA, emails: ["x@b.example"] })))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.insert(agencyAlertSettings).values({ agencyId: ids.agencyA, emails: [" Ops@Agency-A.example ", "ops@agency-a.example", "", "lead@agency-a.example"] }));
    expect(await read(ids.ownerA)).toEqual([{ emails: ["ops@agency-a.example", "lead@agency-a.example"] }]);
    expect(await read(ids.clientAdmin)).toEqual([]);
    expect(await read(ids.clientUser)).toEqual([]);
    expect(await read(ids.ownerB)).toEqual([]);
    // Bad addresses and more than 10 are refused by the database too.
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(agencyAlertSettings).set({ emails: ["not an email"] }).where(eq(agencyAlertSettings.agencyId, ids.agencyA))))).toBe("22023");
    const eleven = Array.from({ length: 11 }, (_, i) => `a${i}@agency-a.example`);
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(agencyAlertSettings).set({ emails: eleven }).where(eq(agencyAlertSettings.agencyId, ids.agencyA))))).toBe("22023");
    // Clients can't change or remove them.
    await as(ids.clientAdmin, (tx) => tx.update(agencyAlertSettings).set({ emails: [] }).where(eq(agencyAlertSettings.agencyId, ids.agencyA)));
    await as(ids.clientAdmin, (tx) => tx.delete(agencyAlertSettings).where(eq(agencyAlertSettings.agencyId, ids.agencyA)));
    expect(await read(ids.ownerA)).toEqual([{ emails: ["ops@agency-a.example", "lead@agency-a.example"] }]);
    await as(ids.ownerA, (tx) => tx.delete(agencyAlertSettings).where(eq(agencyAlertSettings.agencyId, ids.agencyA)));
    expect(await read(ids.ownerA)).toEqual([]);
  });
});

describe("editing system roles per agency (docs/HIERARCHY.md \"Editing system roles\")", () => {
  // Its own agency, so the edits don't reach the other tests' accounts.
  const R = {} as Record<"owner" | "admin" | "staff" | "client" | "agency" | "sub" | "subAdmin" | "agencyOwner" | "agencyAdmin" | "agencyStaff", string>;
  const roleIdOf = async (key: string) => (await t.admin.execute<{ id: string }>(sql`select id from roles where key = ${key}`))[0]!.id;
  const save = (userId: string, roleId: string, keys: string[], dismiss = false) =>
    as(userId, async (tx) => (await tx.execute<{ n: number }>(sql`select app.save_system_role(${R.agency}::uuid, ${roleId}::uuid, array(select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb)), ${dismiss}) as n`))[0]!.n);
  const reset = (userId: string, roleId: string) => as(userId, (tx) => tx.execute(sql`select app.reset_system_role(${R.agency}::uuid, ${roleId}::uuid)`));
  const can = async (userId: string, sub: string, key: string) => as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can(${sub}::uuid, ${key}) as ok`))[0]!.ok);
  const defaults = async (roleId: string) => (await t.admin.execute<{ k: string }>(sql`select permission_key as k from role_permissions where role_id = ${roleId}::uuid order by 1`)).map((r) => r.k);
  const edit = async (roleId: string) =>
    (await t.admin.execute<{ permissions: string[]; base_permissions: string[] }>(sql`select permissions, base_permissions from agency_role_edits where agency_id = ${R.agency}::uuid and role_id = ${roleId}::uuid`))[0];

  beforeAll(async () => {
    R.owner = await t.createUser("sysroles-owner@example.com");
    R.admin = await t.createUser("sysroles-admin@example.com");
    R.staff = await t.createUser("sysroles-staff@example.com");
    R.client = await t.createUser("sysroles-client@example.com");
    R.agency = await as(R.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('System Roles Agency', 'system-roles-agency') as id`))[0]!.id);
    R.sub = await as(R.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId: R.agency, name: "Roles Client" }).returning({ id: subAccounts.id }))[0]!.id);
    await t.admin.insert(agencyMembers).values([
      { agencyId: R.agency, userId: R.admin, role: "staff" },
      { agencyId: R.agency, userId: R.staff, role: "staff" },
    ]);
    await t.admin.insert(subAccountMembers).values({ subAccountId: R.sub, agencyId: R.agency, userId: R.client, role: "admin" });
    R.subAdmin = await roleIdOf("sub_admin");
    R.agencyOwner = await roleIdOf("agency_owner");
    R.agencyAdmin = await roleIdOf("agency_admin");
    R.agencyStaff = await roleIdOf("agency_staff");
    // The legacy agency_members role is owner or staff (= Agency admin); Agency staff is set on the membership.
    await t.admin.execute(sql`update memberships set role_id = ${R.agencyStaff}::uuid where agency_id = ${R.agency}::uuid and user_id = ${R.staff}::uuid and sub_account_id is null`);
  });

  it("an edit applies in that agency only, and Reset to default brings the built-in keys back", async () => {
    expect(await can(R.client, R.sub, "contacts.delete")).toBe(true);
    const keys = (await defaults(R.subAdmin)).filter((k) => k !== "contacts.delete");
    expect(await save(R.owner, R.subAdmin, keys)).toBe(1); // one person holds it here
    expect(await can(R.client, R.sub, "contacts.delete")).toBe(false);
    expect(await can(R.client, R.sub, "contacts.view")).toBe(true);
    const mine = await as(R.client, async (tx) => (await tx.execute<{ k: string }>(sql`select k from app.my_permissions(${R.sub}::uuid) k`)).map((r) => r.k));
    expect(mine).toContain("contacts.view");
    expect(mine).not.toContain("contacts.delete");
    // Another agency's Account admin keeps the built-in role.
    expect(await can(ids.clientAdmin, ids.subA1, "contacts.delete")).toBe(true);

    await reset(R.owner, R.subAdmin);
    expect(await edit(R.subAdmin)).toBeUndefined();
    expect(await can(R.client, R.sub, "contacts.delete")).toBe(true);
  });

  it("saving the built-in set again goes back to the default", async () => {
    const all = await defaults(R.subAdmin);
    await save(R.owner, R.subAdmin, all.filter((k) => k !== "contacts.delete"));
    expect(await edit(R.subAdmin)).toBeDefined();
    await save(R.owner, R.subAdmin, all);
    expect(await edit(R.subAdmin)).toBeUndefined();
  });

  it("only people who manage the team, for roles not above their own, with keys they hold", async () => {
    const staffKeys = await defaults(R.agencyStaff);
    // Agency staff can't manage the team.
    expect(await pgError(save(R.staff, R.agencyStaff, staffKeys.slice(1)))).toBe("42501");
    expect(await pgError(reset(R.staff, R.agencyStaff))).toBe("42501");
    // Another agency's owner can't touch this agency's roles.
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.save_system_role(${R.agency}::uuid, ${R.agencyStaff}::uuid, array(select jsonb_array_elements_text(${JSON.stringify(staffKeys)}::jsonb)))`)))).toBe("42501");
    // An agency admin can change Agency staff, but not the Agency owner role (it ranks above them)...
    expect(await save(R.admin, R.agencyStaff, staffKeys.filter((k) => k !== "contacts.delete"))).toBe(1);
    expect(await pgError(save(R.admin, R.agencyOwner, await defaults(R.agencyOwner)))).toBe("42501");
    // ...and can't add a key they don't hold themselves.
    expect(await pgError(save(R.admin, R.agencyStaff, [...staffKeys, "billing.manage"]))).toBe("42501");
    // Super-admin-only keys only once the platform owner switched them on for the agency.
    expect(await pgError(save(R.owner, R.agencyStaff, [...staffKeys, "users.impersonate"]))).toBe("42501");
    // Keys must fit the role: no agency keys in a client account role, no unknown keys.
    expect(await pgError(save(R.owner, R.subAdmin, ["contacts.view", "team.manage"]))).toBe("22023");
    expect(await pgError(save(R.owner, R.subAdmin, ["contacts.view", "nope.nothing"]))).toBe("22023");
    // Platform roles aren't editable here.
    expect(await pgError(save(R.owner, await roleIdOf("platform_admin"), []))).toBe("42501");
    await reset(R.owner, R.agencyStaff);
  });

  it("the Agency owner role can't lose what it needs to manage roles and the team", async () => {
    const ownerKeys = await defaults(R.agencyOwner);
    expect(await pgError(save(R.owner, R.agencyOwner, ownerKeys.filter((k) => k !== "team.manage")))).toBe("22023");
    expect(await pgError(save(R.owner, R.agencyOwner, ownerKeys.filter((k) => k !== "sub_accounts.view")))).toBe("22023");
    // Other keys can go; the owner can still manage roles afterwards.
    expect(await save(R.owner, R.agencyOwner, ownerKeys.filter((k) => k !== "contacts.delete"))).toBe(1);
    expect(await can(R.owner, R.sub, "contacts.delete")).toBe(false);
    await reset(R.owner, R.agencyOwner);
    expect(await can(R.owner, R.sub, "contacts.delete")).toBe(true);
  });

  it("taking team management from Agency admin stops admins editing roles", async () => {
    const adminKeys = await defaults(R.agencyAdmin);
    await save(R.owner, R.agencyAdmin, adminKeys.filter((k) => k !== "team.manage"));
    expect(await pgError(save(R.admin, R.agencyStaff, await defaults(R.agencyStaff)))).toBe("42501");
    await reset(R.owner, R.agencyAdmin);
    expect(await save(R.admin, R.agencyStaff, await defaults(R.agencyStaff))).toBe(1);
  });

  it("keys added to a built-in role later reach unedited agencies, and show as new in edited ones", async () => {
    const key = "reporting.export";
    // Before the "update": the built-in Account admin role doesn't have the key yet.
    await t.admin.execute(sql`delete from role_permissions where role_id = ${R.subAdmin}::uuid and permission_key = ${key}`);
    try {
      const before = await defaults(R.subAdmin);
      await save(R.owner, R.subAdmin, before.filter((k) => k !== "contacts.delete"));
      // The update adds it.
      await t.admin.execute(sql`insert into role_permissions (role_id, permission_key) values (${R.subAdmin}::uuid, ${key})`);
      expect(await can(ids.clientAdmin, ids.subA1, key)).toBe(true); // unedited agency: straight away
      expect(await can(R.client, R.sub, key)).toBe(false); // edited: not until they add it
      const e = (await edit(R.subAdmin))!;
      const fresh = (await defaults(R.subAdmin)).filter((k) => !e.base_permissions.includes(k) && !e.permissions.includes(k));
      expect(fresh).toEqual([key]);

      // An unrelated save keeps it new; dismissing marks it seen without adding it.
      await save(R.owner, R.subAdmin, e.permissions.filter((k) => k !== "contacts.edit"));
      expect((await edit(R.subAdmin))!.base_permissions).not.toContain(key);
      await save(R.owner, R.subAdmin, (await edit(R.subAdmin))!.permissions, true);
      expect((await edit(R.subAdmin))!.base_permissions).toContain(key);
      expect(await can(R.client, R.sub, key)).toBe(false);

      // Adding it gives it straight away.
      await save(R.owner, R.subAdmin, [...(await edit(R.subAdmin))!.permissions, key]);
      expect(await can(R.client, R.sub, key)).toBe(true);
    } finally {
      await t.admin.execute(sql`insert into role_permissions (role_id, permission_key) values (${R.subAdmin}::uuid, ${key}) on conflict do nothing`);
      await reset(R.owner, R.subAdmin);
    }
  });

  it("cloning an edited system role copies this agency's version", async () => {
    const keys = (await defaults(R.subAdmin)).filter((k) => k !== "contacts.delete");
    await save(R.owner, R.subAdmin, keys);
    const custom = await as(R.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_role(${R.agency}::uuid, 'Admin minus delete', ${R.subAdmin}::uuid) as id`))[0]!.id);
    expect(await defaults(custom)).toEqual(keys);
    const own = await as(R.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_sub_account_role(${R.sub}::uuid, 'Desk', ${R.subAdmin}::uuid, null) as id`))[0]!.id);
    expect(await defaults(own)).not.toContain("contacts.delete");
    await reset(R.owner, R.subAdmin);
  });

  it("people in the agency and its client accounts can read its edits; no one else, and no direct writes", async () => {
    await save(R.owner, R.subAdmin, (await defaults(R.subAdmin)).filter((k) => k !== "contacts.delete"));
    const read = (userId: string) => as(userId, (tx) => tx.select().from(agencyRoleEdits).where(eq(agencyRoleEdits.agencyId, R.agency)));
    expect(await read(R.staff)).toHaveLength(1);
    expect(await read(R.client)).toHaveLength(1);
    expect(await read(ids.ownerA)).toHaveLength(0);
    expect(await withAnon(t.admin, (tx) => tx.execute(sql`select 1 from agency_role_edits`)).catch(() => [])).toHaveLength(0);
    expect(await pgError(as(R.owner, (tx) => tx.execute(sql`insert into agency_role_edits (agency_id, role_id, permissions, base_permissions) values (${R.agency}::uuid, ${R.agencyStaff}::uuid, '{}', '{}')`)))).toBe("42501");
    expect(await pgError(as(R.owner, (tx) => tx.execute(sql`update agency_role_edits set permissions = '{}' where agency_id = ${R.agency}::uuid`)))).toBe("42501");
    expect(await pgError(as(R.owner, (tx) => tx.execute(sql`delete from agency_role_edits where agency_id = ${R.agency}::uuid`)))).toBe("42501");
    // The helpers stay private.
    expect(await pgError(as(R.owner, (tx) => tx.execute(sql`select app.role_keys(${R.subAdmin}::uuid, ${R.agency}::uuid)`)))).toBe("42501");
    await reset(R.owner, R.subAdmin);
  });
});

describe("custom code on pages is open by default (funnels.custom_code, migration 1500)", () => {
  const KEY = "funnels.custom_code";
  const K = {} as Record<"owner" | "staff" | "member" | "noPages" | "agency" | "sub", string>;
  const roleIdOf = async (key: string) => (await t.admin.execute<{ id: string }>(sql`select id from roles where key = ${key} and is_system`))[0]!.id;
  const can = (userId: string, key = KEY) => as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can(${K.sub}::uuid, ${key}) as ok`))[0]!.ok);
  const setRole = (userId: string, roleId: string) => t.admin.execute(sql`update memberships set role_id = ${roleId}::uuid where agency_id = ${K.agency}::uuid and user_id = ${userId}::uuid`);
  const roleKeys = async (roleId: string) => (await t.admin.execute<{ k: string }>(sql`select permission_key as k from role_permissions where role_id = ${roleId}::uuid`)).map((r) => r.k);

  beforeAll(async () => {
    for (const who of ["owner", "staff", "member", "noPages"] as const) K[who] = await t.createUser(`custom-code-${who.toLowerCase()}@example.com`);
    K.agency = await as(K.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Custom code agency', 'custom-code-agency') as id`))[0]!.id);
    const [s] = await as(K.owner, (tx) => tx.insert(subAccounts).values({ agencyId: K.agency, name: "Custom code client" }).returning({ id: subAccounts.id }));
    K.sub = s!.id;
    await t.admin.insert(agencyMembers).values({ agencyId: K.agency, userId: K.staff, role: "staff" });
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: K.sub, agencyId: K.agency, userId: K.member, role: "user", modules: ["funnels"] },
      { subAccountId: K.sub, agencyId: K.agency, userId: K.noPages, role: "user", modules: ["contacts"] },
    ]);
  });

  it("every agency and client role has it with nothing switched on for the agency; the Pages module is still needed", async () => {
    expect(await t.admin.execute(sql`select 1 from agency_superadmin_keys where agency_id = ${K.agency}::uuid`)).toHaveLength(0);
    expect(await can(K.owner)).toBe(true);
    for (const r of ["agency_admin", "agency_manager", "agency_staff"]) {
      await setRole(K.staff, await roleIdOf(r));
      expect(await can(K.staff), r).toBe(true);
    }
    expect(await can(K.member)).toBe(true);
    expect(await can(K.noPages)).toBe(false);
    for (const r of ["sub_owner", "sub_admin"]) {
      await setRole(K.member, await roleIdOf(r));
      expect(await can(K.member), r).toBe(true);
    }
    await setRole(K.member, await roleIdOf("sub_member"));
    // Nobody outside the agency, and the other super-admin-only keys stay closed.
    expect(await can(ids.ownerA)).toBe(false);
    for (const k of ["project_studio.generate", "funnels.domains", "users.impersonate"]) expect(await can(K.owner, k), k).toBe(false);
  });

  it("a custom role without it can't add or change head / body code, but can still edit the page", async () => {
    const id = await as(K.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_role(${K.agency}::uuid, 'No page code', ${await roleIdOf("agency_staff")}::uuid) as id`))[0]!.id);
    expect(await roleKeys(id)).toContain(KEY);
    await setRole(K.staff, id);
    const content = { theme: { primaryColor: "#000000", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [] };
    const [page] = await as(K.owner, (tx) => tx.insert(pages).values({ agencyId: K.agency, subAccountId: K.sub, title: "Code", slug: "custom-code-page", content }).returning({ id: pages.id }));
    const save = (extra: object) => as(K.staff, (tx) => tx.update(pages).set({ content: { ...content, ...extra } }).where(eq(pages.id, page!.id)).returning({ id: pages.id }));
    expect(await save({ headCode: "<!--a-->" })).toHaveLength(1);

    await as(K.owner, (tx) => tx.execute(sql`select app.set_role_permission(${id}::uuid, ${KEY}, false)`));
    expect(await can(K.staff)).toBe(false);
    expect(await pgError(save({ headCode: "<!--b-->" }))).toBe("42501");
    expect(await save({ headCode: "<!--a-->", seo: { title: "New", description: "" } })).toHaveLength(1);
    // The agency can turn it back on itself.
    await as(K.owner, (tx) => tx.execute(sql`select app.set_role_permission(${id}::uuid, ${KEY}, true)`));
    expect(await save({ headCode: "<!--b-->" })).toHaveLength(1);
  });

  it("the migration gives it to existing custom roles and edited built-in roles that edit pages, and keeps a choice to leave it out", async () => {
    const custom = async (name: string, keys: string[]) => {
      const [r] = await t.admin.execute<{ id: string }>(sql`insert into roles (level, agency_id, name, is_system, rank) values ('agency', ${K.agency}::uuid, ${name}, false, 400) returning id`);
      for (const k of keys) await t.admin.execute(sql`insert into role_permissions (role_id, permission_key) values (${r!.id}::uuid, ${k})`);
      return r!.id;
    };
    const editor = await custom("Editor", ["funnels.view", "funnels.edit"]);
    const reader = await custom("Reader", ["funnels.view"]);
    const edit = async (role: string, keys: string[], base: string[]) =>
      t.admin.execute(sql`insert into agency_role_edits (agency_id, role_id, permissions, base_permissions)
        values (${K.agency}::uuid, ${await roleIdOf(role)}::uuid, array(select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb)), array(select jsonb_array_elements_text(${JSON.stringify(base)}::jsonb)))`);
    await edit("agency_staff", ["funnels.edit", "funnels.view"], ["funnels.edit", "funnels.view"]); // didn't know the key
    await edit("sub_admin", ["funnels.view"], ["funnels.edit", "funnels.view"]); // doesn't edit pages
    await edit("sub_member", ["dashboard.view"], ["dashboard.view"]);
    await edit("agency_manager", ["funnels.edit", "funnels.view"], [KEY, "funnels.edit", "funnels.view"]); // left it out

    const { readFileSync } = await import("node:fs");
    const statements = readFileSync(new URL("../migrations/1500_custom_code_open.sql", import.meta.url), "utf8").split("--> statement-breakpoint");
    for (let run = 0; run < 2; run++) for (const q of statements) await t.admin.execute(sql.raw(q)); // twice: safe to run again

    expect(await roleKeys(editor)).toContain(KEY);
    expect(await roleKeys(reader)).not.toContain(KEY);
    const rows = await t.admin.execute<{ key: string; on: boolean; known: boolean }>(
      sql`select r.key, ${KEY} = any(e.permissions) as on, ${KEY} = any(e.base_permissions) as known from agency_role_edits e join roles r on r.id = e.role_id where e.agency_id = ${K.agency}::uuid order by r.key`,
    );
    expect([...rows]).toEqual([
      { key: "agency_manager", on: false, known: true },
      { key: "agency_staff", on: true, known: true },
      { key: "sub_admin", on: false, known: true },
      { key: "sub_member", on: true, known: true },
    ]);
  });
});

describe("editing client accounts (sub_accounts.edit)", () => {
  const E = {} as Record<"owner" | "operator" | "creator" | "agency" | "sub", string>;
  const roleIdOf = async (key: string) => (await t.admin.execute<{ id: string }>(sql`select id from roles where key = ${key} and is_system`))[0]!.id;
  /** A custom agency role holding exactly these keys (as an agency sets them on Roles). */
  const customRole = async (name: string, keys: string[]) => {
    const id = await as(E.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_role(${E.agency}::uuid, ${name}, ${await roleIdOf("agency_staff")}::uuid) as id`))[0]!.id);
    await t.admin.execute(sql`delete from role_permissions where role_id = ${id}::uuid`);
    for (const k of keys) await t.admin.execute(sql`insert into role_permissions (role_id, permission_key) values (${id}::uuid, ${k})`);
    return id;
  };
  const update = (who: string, name: string, kind: string | null = null) =>
    as(who, (tx) => tx.execute(sql`select app.update_sub_account(${E.sub}::uuid, ${name}, 'Asia/Kolkata', ${kind})`));
  const manage = (who: string, m: string) => as(who, (tx) => tx.execute(sql`select app.set_sub_account_management(${E.sub}::uuid, ${m})`));
  const lock = (who: string, l: string) => as(who, (tx) => tx.execute(sql`select app.set_onboarding_lock(${E.sub}::uuid, ${l})`));
  const row = async () => (await t.admin.select().from(subAccounts).where(eq(subAccounts.id, E.sub)))[0]!;

  beforeAll(async () => {
    E.owner = await t.createUser("edit-accts-owner@example.com");
    E.operator = await t.createUser("edit-accts-operator@example.com");
    E.creator = await t.createUser("edit-accts-creator@example.com");
    E.agency = await as(E.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Edit Accounts Agency', 'edit-accounts-agency') as id`))[0]!.id);
    E.sub = await as(E.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId: E.agency, name: "Get Paid Clients" }).returning({ id: subAccounts.id }))[0]!.id);
    await t.admin.insert(agencyMembers).values([
      { agencyId: E.agency, userId: E.operator, role: "staff" },
      { agencyId: E.agency, userId: E.creator, role: "staff" },
    ]);
    // Like the reported "Agency Operator": the account's settings.edit without the Settings module (settings.view), and
    // "Create client accounts". One role has "Edit client accounts" too, the other doesn't.
    const base = ["sub_accounts.view", "sub_accounts.create", "settings.edit", "meta_ads.view"];
    const withEdit = await customRole("Agency Operator", [...base, "sub_accounts.edit"]);
    const without = await customRole("Account creator", base);
    await t.admin.execute(sql`update memberships set role_id = ${withEdit}::uuid where agency_id = ${E.agency}::uuid and user_id = ${E.operator}::uuid and sub_account_id is null`);
    await t.admin.execute(sql`update memberships set role_id = ${without}::uuid where agency_id = ${E.agency}::uuid and user_id = ${E.creator}::uuid and sub_account_id is null`);
  });

  it("every built-in role that can create client accounts can edit them", async () => {
    const [r] = await t.admin.execute<{ n: number }>(sql`
      select count(*)::int as n from role_permissions c join roles r on r.id = c.role_id and r.is_system
      where c.permission_key = 'sub_accounts.create'
        and not exists (select 1 from role_permissions e where e.role_id = c.role_id and e.permission_key = 'sub_accounts.edit')`);
    expect(r!.n).toBe(0);
    const [p] = await t.admin.execute<{ level: string; label: string }>(sql`select level, label from permissions where key = 'sub_accounts.edit'`);
    expect(p).toEqual({ level: "agency", label: "Edit client accounts" });
  });

  it("a custom agency role with Edit client accounts changes name, time zone, kind, management and app access", async () => {
    await update(E.operator, "Get Paid Clients (renamed)");
    expect((await row()).name).toBe("Get Paid Clients (renamed)");
    await update(E.operator, "Get Paid Clients", "internal");
    expect((await row()).kind).toBe("internal");
    await update(E.operator, "Get Paid Clients", "client");
    await manage(E.operator, "self");
    expect((await row()).management).toBe("self");
    await manage(E.operator, "managed");
    await lock(E.operator, "locked");
    expect((await row()).onboardingLock).toBe("locked");
    await lock(E.operator, "open");
    expect((await row()).onboardingLock).toBe("open");
  });

  it("without it, the same role can't edit the account (only lock a new one, as account creation does)", async () => {
    expect(await pgError(update(E.creator, "Nope"))).toBe("42501");
    expect(await pgError(update(E.creator, "Get Paid Clients", "internal"))).toBe("42501");
    expect(await pgError(manage(E.creator, "self"))).toBe("42501");
    expect((await row()).name).toBe("Get Paid Clients");
    // "Create client accounts" still locks and opens (the new account dialog locks right after creating).
    await lock(E.creator, "locked");
    await lock(E.creator, "open");
  });

  it("the agency's owner always can; other agencies can't", async () => {
    await update(E.owner, "Get Paid Clients", "client");
    await manage(E.owner, "self");
    await manage(E.owner, "managed");
    expect(await pgError(update(ids.ownerB, "Nope"))).toBe("42501");
    expect(await pgError(manage(ids.ownerB, "self"))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.can_edit_client_account(${E.agency}::uuid, ${E.sub}::uuid)`)))).toBe("42501");
  });
});

describe("agency Meta: Connect Meta and link ad accounts (agency_meta.connect)", () => {
  const M = {} as Record<"owner" | "operator" | "staff" | "agency" | "sub", string>;
  const roleIdOf = async (key: string) => (await t.admin.execute<{ id: string }>(sql`select id from roles where key = ${key} and is_system`))[0]!.id;
  /** A custom agency role holding exactly these keys (as an agency sets them on Roles). */
  const customRole = async (name: string, keys: string[]) => {
    const id = await as(M.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_role(${M.agency}::uuid, ${name}, ${await roleIdOf("agency_staff")}::uuid) as id`))[0]!.id);
    await t.admin.execute(sql`delete from role_permissions where role_id = ${id}::uuid`);
    for (const k of keys) await t.admin.execute(sql`insert into role_permissions (role_id, permission_key) values (${id}::uuid, ${k})`);
    return id;
  };
  const connect = (who: string, token: string) =>
    as(who, async (tx) => {
      const { metaConnections } = await import("../src/schema");
      await tx
        .insert(metaConnections)
        .values({ agencyId: M.agency, encryptedToken: token, tokenHint: token.slice(-4) })
        .onConflictDoUpdate({ target: metaConnections.agencyId, set: { encryptedToken: token, tokenHint: token.slice(-4) } });
    });
  const disconnect = (who: string) => as(who, async (tx) => tx.execute(sql`delete from meta_connections where agency_id = ${M.agency}::uuid returning agency_id`));
  const link = (who: string, act: string) =>
    as(who, async (tx) => {
      const { metaAdAccounts } = await import("../src/schema");
      await tx.insert(metaAdAccounts).values({ agencyId: M.agency, subAccountId: M.sub, adAccountId: act, source: "agency" });
    });
  const unlink = (who: string, act: string) => as(who, (tx) => tx.execute(sql`delete from meta_ad_accounts where sub_account_id = ${M.sub}::uuid and ad_account_id = ${act} returning id`));
  const canMeta = (who: string) => as(who, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can_agency_meta(${M.agency}::uuid) as ok`))[0]!.ok);

  beforeAll(async () => {
    M.owner = await t.createUser("agency-meta-owner@example.com");
    M.operator = await t.createUser("agency-meta-operator@example.com");
    M.staff = await t.createUser("agency-meta-staff@example.com");
    M.agency = await as(M.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency Meta Agency', 'agency-meta-agency') as id`))[0]!.id);
    M.sub = await as(M.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId: M.agency, name: "Meta client" }).returning({ id: subAccounts.id }))[0]!.id);
    await t.admin.insert(agencyMembers).values([
      { agencyId: M.agency, userId: M.operator, role: "staff" },
      { agencyId: M.agency, userId: M.staff, role: "staff" },
    ]);
    // Media buyers: the Meta Ads section and module; one role has "Connect Meta and link ad accounts", the other doesn't.
    const base = ["sub_accounts.view", "agency_sections.meta_ads", "meta_ads.view"];
    const withConnect = await customRole("Agency Operator", [...base, "agency_meta.connect"]);
    const without = await customRole("Media viewer", base);
    await t.admin.execute(sql`update memberships set role_id = ${withConnect}::uuid where agency_id = ${M.agency}::uuid and user_id = ${M.operator}::uuid and sub_account_id is null`);
    await t.admin.execute(sql`update memberships set role_id = ${without}::uuid where agency_id = ${M.agency}::uuid and user_id = ${M.staff}::uuid and sub_account_id is null`);
  });

  it("is a sensitive agency key the Agency owner role has and other built-in roles don't", async () => {
    const [p] = await t.admin.execute<{ level: string; label: string; is_sensitive: boolean }>(sql`select level, label, is_sensitive from permissions where key = 'agency_meta.connect'`);
    expect(p).toEqual({ level: "agency", label: "Connect Meta and link ad accounts", is_sensitive: true });
    const holders = await t.admin.execute<{ key: string }>(sql`
      select r.key from role_permissions rp join roles r on r.id = rp.role_id and r.is_system where rp.permission_key = 'agency_meta.connect' order by 1`);
    expect(holders.map((r) => r.key)).toEqual(["agency_owner"]);
  });

  it("with it, a custom agency role connects, replaces and disconnects the agency's Meta, and links and unlinks client ad accounts", async () => {
    expect(await canMeta(M.operator)).toBe(true);
    await connect(M.operator, "v1.operator-token");
    await connect(M.operator, "v1.operator-token2");
    // Reads the agency's credentials (to list its ad accounts), never the token column itself.
    expect((await as(M.operator, (tx) => tx.execute<{ encrypted_token: string; token_source: string | null }>(sql`select * from app.get_agency_meta_credentials(${M.agency}::uuid)`)))[0]).toMatchObject({
      encrypted_token: "v1.operator-token2",
      token_source: null,
    });
    expect(await pgError(as(M.operator, (tx) => tx.execute(sql`select encrypted_token from meta_connections`)))).toBe("42501");
    await link(M.operator, "act_70001");
    expect(await unlink(M.operator, "act_70001")).toHaveLength(1);
    expect(await disconnect(M.operator)).toHaveLength(1);
  });

  it("without it, the same section and module can't change the connection or link ad accounts", async () => {
    expect(await canMeta(M.staff)).toBe(false);
    expect(await pgError(connect(M.staff, "v1.staff-token"))).toBe("42501");
    await connect(M.owner, "v1.owner-token");
    expect(await pgError(connect(M.staff, "v1.staff-token"))).toBe("42501");
    expect(await disconnect(M.staff)).toHaveLength(0);
    expect(await pgError(link(M.staff, "act_70002"))).toBe("42501");
    await link(M.owner, "act_70002");
    expect(await unlink(M.staff, "act_70002")).toHaveLength(0);
    // The agency's owner always can.
    expect(await canMeta(M.owner)).toBe(true);
    expect(await unlink(M.owner, "act_70002")).toHaveLength(1);
    expect(await disconnect(M.owner)).toHaveLength(1);
  });

  describe("managed client accounts: only the agency connects Meta (app.can_client_meta)", () => {
    const C = {} as Record<"client" | "selfClient" | "selfSub", string>;
    const canClient = (who: string, sub: string) => as(who, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can_client_meta(${sub}::uuid) as ok`))[0]!.ok);
    const linkOn = (who: string, sub: string, act: string) =>
      as(who, async (tx) => {
        const { metaAdAccounts } = await import("../src/schema");
        await tx.insert(metaAdAccounts).values({ agencyId: M.agency, subAccountId: sub, adAccountId: act, source: "client" });
      });
    const unlinkOn = (who: string, sub: string, act: string) => as(who, (tx) => tx.execute(sql`delete from meta_ad_accounts where sub_account_id = ${sub}::uuid and ad_account_id = ${act} returning id`));
    const saveToken = (who: string, sub: string, token: string) =>
      as(who, async (tx) => {
        const { metaAdLinks } = await import("../src/schema");
        await tx.insert(metaAdLinks).values({ agencyId: M.agency, subAccountId: sub, encryptedToken: token, tokenHint: token.slice(-4), tokenSource: "system_user" });
      });
    const clearToken = (who: string, sub: string) =>
      as(who, (tx) => tx.execute(sql`update meta_ad_links set encrypted_token = null, token_hint = null where sub_account_id = ${sub}::uuid returning id`));

    beforeAll(async () => {
      C.client = await t.createUser("managed-meta-client@example.com");
      C.selfClient = await t.createUser("self-meta-client@example.com");
      C.selfSub = await as(M.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId: M.agency, name: "Self-managed Meta client", management: "self" }).returning({ id: subAccounts.id }))[0]!.id);
      await t.admin.insert(subAccountMembers).values([
        { subAccountId: M.sub, agencyId: M.agency, userId: C.client, role: "admin" },
        { subAccountId: C.selfSub, agencyId: M.agency, userId: C.selfClient, role: "admin" },
      ]);
      // The client account's owner role too: still client-side, so still no.
      const subOwner = (await t.admin.execute<{ id: string }>(sql`select id from roles where key = 'sub_owner' and is_system`))[0]!.id;
      await t.admin.execute(sql`update memberships set role_id = ${subOwner}::uuid where sub_account_id = ${M.sub}::uuid and user_id = ${C.client}::uuid`);
    });

    it("managed: the client's own owner or admin can't connect, link, unlink or disconnect, but still reads", async () => {
      expect((await t.admin.select({ m: subAccounts.management }).from(subAccounts).where(eq(subAccounts.id, M.sub)))[0]!.m).toBe("managed");
      expect(await canClient(C.client, M.sub)).toBe(false);
      expect(await pgError(linkOn(C.client, M.sub, "act_71001"))).toBe("42501");
      expect(await pgError(saveToken(C.client, M.sub, "v1.client-token"))).toBe("42501");
      // A connection the client saved earlier (before the account was managed) is kept: they still see it, can't change it.
      await t.admin.execute(sql`insert into meta_ad_links (agency_id, sub_account_id, encrypted_token, token_hint, token_source) values (${M.agency}::uuid, ${M.sub}::uuid, 'v1.old-client', 'ient', 'system_user')`);
      await linkOn(M.owner, M.sub, "act_71002");
      expect(await as(C.client, (tx) => tx.execute(sql`select token_hint from meta_ad_links where sub_account_id = ${M.sub}::uuid`))).toHaveLength(1);
      expect(await as(C.client, (tx) => tx.execute(sql`select id from meta_ad_accounts where sub_account_id = ${M.sub}::uuid`))).toHaveLength(1);
      expect(await clearToken(C.client, M.sub)).toHaveLength(0);
      expect(await unlinkOn(C.client, M.sub, "act_71002")).toHaveLength(0);
    });

    it("managed: agency staff with Connect Meta (and the owner) manage it, including the client's old connection; others don't", async () => {
      expect(await canClient(M.operator, M.sub)).toBe(true);
      expect(await canClient(M.owner, M.sub)).toBe(true);
      expect(await canClient(M.staff, M.sub)).toBe(false);
      expect(await clearToken(M.staff, M.sub)).toHaveLength(0);
      expect(await unlinkOn(M.operator, M.sub, "act_71002")).toHaveLength(1);
      await linkOn(M.operator, M.sub, "act_71003");
      expect(await unlinkOn(M.owner, M.sub, "act_71003")).toHaveLength(1);
      // Disconnect the client's own connection from the agency side.
      expect(await clearToken(M.operator, M.sub)).toHaveLength(1);
      await t.admin.execute(sql`delete from meta_ad_links where sub_account_id = ${M.sub}::uuid`);
    });

    it("self-managed: the client's admin connects and links as before, and the agency still can", async () => {
      expect(await canClient(C.selfClient, C.selfSub)).toBe(true);
      await saveToken(C.selfClient, C.selfSub, "v1.self-token");
      await linkOn(C.selfClient, C.selfSub, "act_71004");
      expect(await unlinkOn(C.selfClient, C.selfSub, "act_71004")).toHaveLength(1);
      expect(await clearToken(C.selfClient, C.selfSub)).toHaveLength(1);
      expect(await canClient(M.operator, C.selfSub)).toBe(true);
      await linkOn(M.operator, C.selfSub, "act_71005");
      expect(await unlinkOn(M.operator, C.selfSub, "act_71005")).toHaveLength(1);
      // A client of another account, and agency staff without the permission, can't.
      expect(await canClient(C.client, C.selfSub)).toBe(false);
      expect(await canClient(M.staff, C.selfSub)).toBe(false);
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.can_client_meta(${C.selfSub}::uuid)`)))).toBe("42501");
    });
  });

  it("other agencies can't, and the helper isn't for signed-out visitors", async () => {
    expect(await canMeta(ids.ownerB)).toBe(false);
    expect(await pgError(connect(ids.ownerB, "v1.other"))).toBe("42501");
    expect(await pgError(link(ids.ownerB, "act_70003"))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select app.can_agency_meta(${M.agency}::uuid)`)))).toBe("42501");
  });
});

describe("client calls, callbacks and voice notes (Communication Hub Phase C)", () => {
  it("stay inside the agency and the client account; nothing is written directly", async () => {
    const run = <T>(user: string, q: ReturnType<typeof sql>) => as(user, async (tx) => [...(await tx.execute<{ v: T }>(q))][0]!.v);
    await run(ids.ownerA, sql`select app.comm_call_save_settings(${ids.agencyA}::uuid, ${ids.ownerA}::uuid, true, '{mon,tue,wed,thu,fri,sat,sun}', '00:00', '23:59', 'Asia/Kolkata') as v`);
    await t.admin.execute(sql`insert into projects (agency_id, sub_account_id, name, operator_id) values (${ids.agencyA}, ${ids.subA1}, 'Calls', ${ids.ownerA})`);
    const soon = new Date(Date.now() + 3600_000).toISOString();
    const callback = await run<string>(ids.clientAdmin, sql`select app.comm_request_callback(${ids.subA1}::uuid, ${soon}::timestamptz, 'Please call') as v`);
    const call = await run<string>(ids.clientAdmin, sql`select app.comm_call_start(${ids.subA1}::uuid, 'v=0 offer') as v`);
    const count = (user: string, table: string) => as(user, async (tx) => (await tx.execute(sql.raw(`select 1 from public.${table}`))).length);
    // Agency B sees none of agency A's settings, calls, signals or callbacks.
    for (const table of ["comm_call_settings", "comm_calls", "comm_call_signals", "comm_callbacks", "comm_voice_notes"]) {
      expect(await count(ids.ownerB, table)).toBe(0);
    }
    // The client's people see their account's callbacks, and only their own calls; never the team's settings.
    expect(await count(ids.clientUser, "comm_callbacks")).toBe(1);
    expect(await count(ids.clientUser, "comm_calls")).toBe(0);
    expect(await count(ids.clientAdmin, "comm_calls")).toBe(1);
    expect(await count(ids.clientAdmin, "comm_call_settings")).toBe(0);
    expect(await run(ids.ownerB, sql`select app.comm_call_get(${call}::uuid) as v`)).toBeNull();
    expect(await run(ids.ownerB, sql`select app.comm_call_availability(${ids.subA1}::uuid) as v`)).toBeNull();
    expect(await pgError(run(ids.ownerB, sql`select app.comm_callback_update(${callback}::uuid, 'done', null) as v`))).toBe("42501");
    expect(await pgError(run(ids.ownerB, sql`select app.comm_call_answer(${call}::uuid, 'v=0 answer') as v`))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`update comm_calls set status = 'accepted'`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`delete from comm_callbacks`)))).toBe("42501");
    await run(ids.clientAdmin, sql`select app.comm_call_end(${call}::uuid, null) as v`);
  });
});

describe("calls with more people (call rooms, 1512)", () => {
  it("only the agency's team sees an internal huddle; nothing is written directly", async () => {
    const run = <T>(user: string, q: ReturnType<typeof sql>) => as(user, async (tx) => [...(await tx.execute<{ v: T }>(q))][0]!.v);
    const conv = await run<string>(ids.ownerA, sql`select app.comm_ensure_internal_team(${ids.agencyA}::uuid) as v`);
    const session = "11111111-1111-4111-8111-111111111111";
    const room = await run<string>(ids.ownerA, sql`select app.comm_room_huddle_join(${conv}::uuid, ${session}::uuid) as v`);
    const count = (user: string, table: string) => as(user, async (tx) => (await tx.execute(sql.raw(`select 1 from public.${table}`))).length);
    expect(await count(ids.ownerA, "comm_call_rooms")).toBe(1);
    expect(await count(ids.ownerA, "comm_call_room_members")).toBe(1);
    // The agency's own clients and other agencies: no rows, no banner, no way in.
    for (const user of [ids.clientAdmin, ids.clientUser, ids.ownerB]) {
      for (const table of ["comm_call_rooms", "comm_call_room_members"]) expect(await count(user, table)).toBe(0);
      expect(await run(user, sql`select app.comm_room_huddle(${conv}::uuid) as v`)).toBeNull();
      expect(await pgError(run(user, sql`select app.comm_room_huddle_join(${conv}::uuid, ${session}::uuid) as v`))).toBe("42501");
      expect(await pgError(run(user, sql`select app.comm_room_join(${room}::uuid, ${session}::uuid) as v`))).toBe("42501");
    }
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`update comm_call_rooms set ended_at = now()`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`insert into comm_call_room_members (room_id, user_id) values (${room}, ${ids.clientAdmin})`)))).toBe("42501");
    // Not even its own people read the pages' connection messages straight from the table.
    await t.admin.execute(sql`insert into comm_call_room_signals (room_id, agency_id, from_user, to_user, from_session, to_session, payload) values (${room}, ${ids.agencyA}, ${ids.ownerA}, ${ids.ownerA}, ${session}, ${session}, '{}')`);
    expect(await count(ids.ownerA, "comm_call_room_signals")).toBe(0);
    await run(ids.ownerA, sql`select app.comm_room_leave(${room}::uuid, null) as v`);
  });
});

describe("Team Chat's My team (1516)", () => {
  it("only the account's own people read it; the agency, its clients elsewhere and other agencies get nothing", async () => {
    const run = <T>(user: string, q: ReturnType<typeof sql>) => as(user, async (tx) => [...(await tx.execute<{ v: T }>(q))][0]!.v);
    // Nobody makes a channel for them: an account starts with none.
    expect(await run<{ channels: unknown[] }>(ids.clientAdmin, sql`select app.comm_my_team(${ids.subA1}::uuid) as v`)).toMatchObject({ channels: [] });
    const ch = await run<string>(ids.clientAdmin, sql`select app.comm_my_team_create_channel(${ids.subA1}::uuid, 'sales', ${`{${ids.clientAdmin}}`}::uuid[]) as v`);
    const [topic] = await as(ids.clientAdmin, (tx) => tx.execute<{ id: string }>(sql`select id from comm_topics where conversation_id = ${ch}`));
    const msg = await run<string>(ids.clientAdmin, sql`select app.comm_post_message(${topic!.id}::uuid, 'just us') as v`);
    await run(ids.clientAdmin, sql`select app.comm_react(${msg}::uuid, '\u{1F44D}', true) as v`);
    // Read marks (1526): the reader's own rows only.
    await t.admin.execute(sql`insert into comm_read_marks (user_id, topic_id, conversation_id, read_at) values (${ids.clientAdmin}, ${topic!.id}, ${ch}, now())`);
    const session = "22222222-2222-4222-8222-222222222222";
    const room = await run<string>(ids.clientAdmin, sql`select app.comm_room_huddle_join(${ch}::uuid, ${session}::uuid) as v`);
    const tables: [string, string][] = [["comm_conversations", `id = '${ch}'`], ["comm_conversation_members", `conversation_id = '${ch}'`], ["comm_topics", `conversation_id = '${ch}'`], ["comm_messages", `conversation_id = '${ch}'`],
      ["comm_reactions", `message_id = '${msg}'`], ["comm_read_marks", `conversation_id = '${ch}'`], ["comm_call_rooms", `id = '${room}'`], ["comm_call_room_members", `room_id = '${room}'`]];
    const count = (user: string, [table, where]: [string, string]) => as(user, async (tx) => (await tx.execute(sql.raw(`select 1 from public.${table} where ${where}`))).length);
    for (const at of tables) {
      expect(await count(ids.clientAdmin, at), at[0]).toBeGreaterThan(0);
      // The agency's owner, someone on the account who isn't in the channel, and another agency.
      for (const user of [ids.ownerA, ids.clientUser, ids.ownerB]) expect(await count(user, at), at[0]).toBe(0);
    }
    for (const user of [ids.ownerA, ids.ownerB]) {
      expect(await run(user, sql`select app.comm_my_team(${ids.subA1}::uuid) as v`)).toBeNull();
      expect(await pgError(run(user, sql`select app.comm_my_team_create_channel(${ids.subA1}::uuid, 'peek', ${`{${user}}`}::uuid[]) as v`))).toBe("42501");
      expect(await pgError(run(user, sql`select app.comm_my_team_open_dm(${ids.subA1}::uuid, ${ids.clientAdmin}::uuid) as v`))).toBe("42501");
      expect(await pgError(run(user, sql`select app.comm_react(${msg}::uuid, '\u{1F44D}', true) as v`))).toBe("42501");
      expect(await pgError(run(user, sql`select app.comm_room_huddle_join(${ch}::uuid, ${session}::uuid) as v`))).toBe("42501");
    }
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`delete from comm_reactions`)))).toBe("42501");
    await run(ids.clientAdmin, sql`select app.comm_room_leave(${room}::uuid, null) as v`);
  });
});

describe("client call recordings and transcripts (1514)", () => {
  it("only the agency's team reads them; nothing is written directly", async () => {
    const [r] = await t.admin.execute<{ id: string }>(sql`insert into comm_call_recordings (agency_id, sub_account_id, session, mime, status, parts, transcript_status)
      values (${ids.agencyA}, ${ids.subA1}, gen_random_uuid(), 'audio/webm', 'ready', 1, 'ready') returning id`);
    await t.admin.execute(sql`insert into comm_call_transcripts (recording_id, agency_id, sub_account_id, text, provider, model) values (${r!.id}, ${ids.agencyA}, ${ids.subA1}, 'Private words', 'xai', 'm')`);
    await t.admin.execute(sql`insert into comm_call_recording_settings (agency_id, auto_record) values (${ids.agencyA}, false)`);
    const count = (user: string, table: string) => as(user, async (tx) => (await tx.execute(sql.raw(`select 1 from public.${table}`))).length);
    for (const table of ["comm_call_recordings", "comm_call_transcripts", "comm_call_recording_settings"]) {
      expect(await count(ids.ownerA, table)).toBe(1);
      for (const user of [ids.clientAdmin, ids.clientUser, ids.ownerB]) expect(await count(user, table)).toBe(0);
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql.raw(`delete from public.${table}`))))).toBe("42501");
    }
    // A transcript can't be hung on another account's recording.
    await t.admin.execute(sql`delete from comm_call_transcripts`);
    expect(await pgError(t.admin.execute(sql`insert into comm_call_transcripts (recording_id, agency_id, sub_account_id, text, provider, model) values (${r!.id}, ${ids.agencyA}, ${ids.subA2}, 'x', 'xai', 'm')`))).toBe("23503");
    await t.admin.execute(sql`delete from comm_call_recordings; delete from comm_call_recording_settings`);
  });
});

describe("the meeting notetaker (1537)", () => {
  it("who may use it (1540): the agency's team reads the switches, nobody writes them directly", async () => {
    await t.admin.execute(sql`insert into meeting_agency_access (agency_id, enabled) values (${ids.agencyA}, true)`);
    await t.admin.execute(sql`insert into meeting_account_access (sub_account_id, agency_id, enabled) values (${ids.subA1}, ${ids.agencyA}, true)`);
    for (const table of ["meeting_agency_access", "meeting_account_access"]) {
      const count = (user: string) => as(user, async (tx) => (await tx.execute(sql.raw(`select 1 from public.${table}`))).length);
      expect(await count(ids.ownerA)).toBe(1);
      for (const user of [ids.clientAdmin, ids.ownerB]) expect(await count(user)).toBe(0);
      for (const q of [`update public.${table} set enabled = false`, `delete from public.${table}`]) expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql.raw(q))))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql.raw(`select 1 from public.${table}`))))).toBe("42501");
    }
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`insert into meeting_agency_access (agency_id, enabled) values (${ids.agencyB}, true)`)))).toBe("42501");
    // An account can't be listed under another agency.
    expect(await pgError(t.admin.execute(sql`insert into meeting_account_access (sub_account_id, agency_id, enabled) values (${ids.subA2}, ${ids.agencyB}, true)`))).toBe("23503");
    await t.admin.execute(sql`delete from meeting_account_access; delete from meeting_agency_access`);
  });
  it("contact meetings: people with Contacts here; client and internal ones: the agency's team; nothing is written directly", async () => {
    const [c] = await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name) values (${ids.agencyA}, ${ids.subA1}, 'Notetaker') returning id`);
    const add = async (kind: string, contact: string | null) => {
      const [r] = await t.admin.execute<{ id: string }>(sql`insert into meeting_recordings (agency_id, sub_account_id, kind, title, contact_id, meet_url, starts_at, ends_at, status, path)
        values (${ids.agencyA}, ${ids.subA1}, ${kind}, 'T', ${contact}, 'https://meet.google.com/abc-defg-hij', now(), now() + interval '1 hour', 'ready', 'x') returning id`);
      await t.admin.execute(sql`insert into meeting_transcripts (recording_id, agency_id, sub_account_id, text, provider, model) values (${r!.id}, ${ids.agencyA}, ${ids.subA1}, 'Private words', 'groq', 'm')`);
      return r!.id;
    };
    const mine = await add("contact", c!.id);
    await add("client", null);
    await add("internal", null);
    await t.admin.execute(sql`insert into meeting_bot_settings (agency_id, bot_name) values (${ids.agencyA}, 'Scribe')`);
    const count = (user: string, table: string) => as(user, async (tx) => (await tx.execute(sql.raw(`select 1 from public.${table}`))).length);
    for (const table of ["meeting_recordings", "meeting_transcripts"]) {
      expect(await count(ids.ownerA, table)).toBe(3);
      expect(await count(ids.clientAdmin, table)).toBe(1);
      expect(await count(ids.ownerB, table)).toBe(0);
    }
    expect(await count(ids.ownerA, "meeting_bot_settings")).toBe(1);
    for (const user of [ids.clientAdmin, ids.ownerB]) expect(await count(user, "meeting_bot_settings")).toBe(0);
    for (const table of ["meeting_recordings", "meeting_transcripts", "meeting_bot_settings", "meeting_bot_workers"]) {
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql.raw(`delete from public.${table}`))))).toBe("42501");
    }
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select 1 from meeting_bot_workers`)))).toBe("42501");
    // The bot's and the transcriber's steps aren't for people.
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.meeting_bot_sync('w', '1', 1, 1, '[]'::jsonb)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.meeting_run_claim(gen_random_uuid(), true)`)))).toBe("42501");
    // A transcript can't be hung on another account's recording.
    await t.admin.execute(sql`delete from meeting_transcripts`);
    expect(await pgError(t.admin.execute(sql`insert into meeting_transcripts (recording_id, agency_id, sub_account_id, text, provider, model) values (${mine}, ${ids.agencyA}, ${ids.subA2}, 'x', 'groq', 'm')`))).toBe("23503");
    await t.admin.execute(sql`delete from meeting_recordings; delete from meeting_bot_settings; delete from storage_trash`);
    await t.admin.execute(sql`delete from contacts where id = ${c!.id}`);
  });
});

describe("google ads", () => {
  beforeAll(async () => {
    await t.admin.execute(sql`update sub_accounts set management = 'self' where id = ${ids.subA1}::uuid`);
  });
  afterAll(async () => {
    await t.admin.execute(sql`update sub_accounts set management = 'managed' where id = ${ids.subA1}::uuid`);
    await t.admin.execute(sql`delete from google_ads_accounts; delete from google_ads_links; delete from google_ads_connections`);
  });

  it("agency owners save the MCC connection; refresh tokens are never readable; other agencies see nothing", async () => {
    const { googleAdsConnections, googleAdsLinks } = await import("../src/schema");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(googleAdsConnections).values({ agencyId: ids.agencyA, encryptedRefreshToken: "v1.x", tokenHint: "abcd" })))).toBe("42501");
    await as(ids.ownerA, (tx) => tx.insert(googleAdsConnections).values({ agencyId: ids.agencyA, encryptedRefreshToken: "v1.agency", tokenHint: "abcd", loginCustomerId: "1234567890" }));
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(googleAdsConnections).values({ agencyId: ids.agencyB, encryptedRefreshToken: "v1.x", tokenHint: "abcd" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.update(googleAdsConnections).set({ loginCustomerId: "123-456-7890" }).where(eq(googleAdsConnections.agencyId, ids.agencyA))))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select encrypted_refresh_token from google_ads_connections`)))).toBe("42501");
    expect(await as(ids.ownerA, (tx) => tx.select({ m: googleAdsConnections.loginCustomerId }).from(googleAdsConnections))).toEqual([{ m: "1234567890" }]);
    expect(await as(ids.ownerB, (tx) => tx.select({ a: googleAdsConnections.agencyId }).from(googleAdsConnections))).toEqual([]);
    // The agency's credentials: its Google Ads people only.
    expect((await as(ids.ownerA, (tx) => tx.execute<{ encrypted_refresh_token: string; login_customer_id: string }>(sql`select * from app.get_agency_google_ads_credentials(${ids.agencyA})`)))[0]).toMatchObject({ encrypted_refresh_token: "v1.agency", login_customer_id: "1234567890" });
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select * from app.get_agency_google_ads_credentials(${ids.agencyA})`)))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.execute(sql`select * from app.get_agency_google_ads_credentials(${ids.agencyA})`)))).toBe("42501");

    // A self-managed account's admin connects its own Google sign-in; plain users can't; the token is write-only.
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(googleAdsLinks).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, encryptedRefreshToken: "v1.c", tokenHint: "zz" })))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.insert(googleAdsLinks).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, encryptedRefreshToken: "v1.client", tokenHint: "wxyz", googleEmail: "ads@client.example" }));
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select encrypted_refresh_token from google_ads_links`)))).toBe("42501");
    expect((await as(ids.clientAdmin, (tx) => tx.execute<{ encrypted_refresh_token: string }>(sql`select * from app.get_client_google_ads_credentials(${ids.subA1})`)))[0]!.encrypted_refresh_token).toBe("v1.client");
    expect(await pgError(as(ids.clientUser, (tx) => tx.execute(sql`select * from app.get_client_google_ads_credentials(${ids.subA1})`)))).toBe("42501");
    // On a managed account only the agency's Google Ads people may change it.
    await t.admin.execute(sql`update sub_accounts set management = 'managed' where id = ${ids.subA1}::uuid`);
    expect(await as(ids.clientAdmin, (tx) => tx.update(googleAdsLinks).set({ googleEmail: "x@y.z" }).returning({ id: googleAdsLinks.id }))).toEqual([]);
    expect(await as(ids.ownerA, (tx) => tx.update(googleAdsLinks).set({ googleEmail: "agency@y.z" }).returning({ id: googleAdsLinks.id }))).toHaveLength(1);
    await t.admin.execute(sql`update sub_accounts set management = 'self' where id = ${ids.subA1}::uuid`);
  });

  it("linked accounts: the agency's MCC accounts only by its Google Ads people; the module reads; credentials follow each account", async () => {
    const { googleAdsAccounts, subAccountMembers } = await import("../src/schema");
    const row = (customerId: string, source = "agency") => ({ agencyId: ids.agencyA, subAccountId: ids.subA1, customerId, source });
    // The client's admin can link with its own connection, not through the agency's manager account.
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.insert(googleAdsAccounts).values(row("1111111111"))))).toBe("42501");
    await as(ids.clientAdmin, (tx) => tx.insert(googleAdsAccounts).values(row("2222222222", "client")));
    await as(ids.ownerA, (tx) => tx.insert(googleAdsAccounts).values(row("1111111111")));
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(googleAdsAccounts).values(row("1111111111"))))).toBe("23505");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(googleAdsAccounts).values(row("123-456-7890"))))).toBe("23514");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(googleAdsAccounts).values({ ...row("3333333333"), source: "other" })))).toBe("23514");
    expect(await pgError(as(ids.clientUser, (tx) => tx.insert(googleAdsAccounts).values(row("4444444444", "client"))))).toBe("42501");
    expect(await pgError(as(ids.ownerB, (tx) => tx.insert(googleAdsAccounts).values({ ...row("5555555555"), agencyId: ids.agencyB })))).toBeDefined();
    expect(await as(ids.ownerB, (tx) => tx.select().from(googleAdsAccounts))).toEqual([]);
    // Plain members: only with the Google Ads module.
    expect(await as(ids.clientUser, (tx) => tx.select().from(googleAdsAccounts))).toEqual([]);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "google_ads"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect((await as(ids.clientUser, (tx) => tx.select({ c: googleAdsAccounts.customerId }).from(googleAdsAccounts))).map((r) => r.c).sort()).toEqual(["1111111111", "2222222222"]);
    expect(await as(ids.clientUser, (tx) => tx.delete(googleAdsAccounts).returning({ id: googleAdsAccounts.id }))).toEqual([]);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    // The sync's view: the agency's token and MCC for 'agency', the client's own for 'client'; people can't ask.
    const due = await withService(t.admin, (tx) => tx.execute<{ customer_id: string; encrypted_refresh_token: string | null; login_customer_id: string | null }>(sql`select * from app.google_ads_insights_due(10, null, 55) order by customer_id`));
    expect(due.map((d) => [d.customer_id, d.encrypted_refresh_token, d.login_customer_id])).toEqual([
      ["1111111111", "v1.agency", "1234567890"],
      ["2222222222", "v1.client", null],
    ]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select * from app.google_ads_insights_due(10, null, 55)`)))).toBe("42501");
  });

  it("daily insights: only the sync writes; Google Ads or Reporting reads; currencies stay apart; unlinking removes them", async () => {
    const { googleAdsAccounts, googleAdsDailyInsights, googleAdsInsightsSync, subAccountMembers } = await import("../src/schema");
    const service = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(t.admin, fn);
    const [acc] = await as(ids.ownerA, (tx) => tx.select({ id: googleAdsAccounts.id }).from(googleAdsAccounts).where(eq(googleAdsAccounts.customerId, "1111111111")));
    const rows = [
      { date: "2026-12-01", campaign_id: "9", campaign_name: "Search", channel_type: "SEARCH", ad_group_id: "8", ad_id: "701", cost: "120.5", impressions: "1000", clicks: "40", conversions: "2.5" },
      { date: "2026-12-01", campaign_id: "9", ad_group_id: "8", ad_id: "701", cost: "999" }, // a duplicate is kept once
      { date: "2026-12-02", campaign_id: "10", channel_type: "VIDEO", ad_group_id: "11", ad_id: "702", cost: "50", impressions: "500", video_trueview_views: "100", video_trueview_view_rate: "0.2", trueview_average_cpv: "0.5", video_quartile_p25_rate: "0.6", video_quartile_p100_rate: "7" },
      { date: "2026-12-02", campaign_id: "12", channel_type: "PERFORMANCE_MAX", cost: "abc" }, // a campaign-level row; junk counts as 0
      { date: "2026-12-02", campaign_id: "13", ad_id: "703" }, // an ad needs its ad group
      { date: "2025-01-01", campaign_id: "9", ad_group_id: "8", ad_id: "701", cost: "5" }, // outside the range
      { date: "2026-12-02", campaign_id: "x", cost: "5" },
    ];
    const save = (r: unknown[]) => service((tx) => tx.execute<{ n: number }>(sql`select app.google_ads_insights_save(${acc!.id}::uuid, '2026-12-01', '2026-12-02', ${JSON.stringify(r)}::jsonb, true, '2026-12-01', false, 'usd', 'America/New_York') as n`));
    expect(Number((await save(rows))[0]!.n)).toBe(3);
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.google_ads_insights_save(${acc!.id}::uuid, '2026-12-01', '2026-12-02', '[]'::jsonb, true, null, false)`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.insert(googleAdsDailyInsights).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, customerId: "1111111111", date: "2026-12-03", campaignId: "1" })))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.google_ads_insights_fail(${acc!.id}::uuid, 'x', 5)`)))).toBe("42501");
    // The account learned its currency and time zone.
    expect(await as(ids.ownerA, (tx) => tx.select({ c: googleAdsAccounts.currency, z: googleAdsAccounts.timeZone }).from(googleAdsAccounts).where(eq(googleAdsAccounts.id, acc!.id)))).toEqual([{ c: "USD", z: "America/New_York" }]);
    const read = (who: string) =>
      as(who, (tx) =>
        tx
          .select({ level: googleAdsDailyInsights.level, campaign: googleAdsDailyInsights.campaignId, cost: googleAdsDailyInsights.cost, views: googleAdsDailyInsights.videoTrueviewViews, p25: googleAdsDailyInsights.videoQuartileP25Rate, p100: googleAdsDailyInsights.videoQuartileP100Rate, currency: googleAdsDailyInsights.currency })
          .from(googleAdsDailyInsights)
          .orderBy(googleAdsDailyInsights.date, googleAdsDailyInsights.campaignId),
      );
    expect(await read(ids.clientAdmin)).toEqual([
      { level: "ad", campaign: "9", cost: "120.5000", views: 0, p25: null, p100: null, currency: "USD" },
      { level: "ad", campaign: "10", cost: "50.0000", views: 100, p25: "0.60000000", p100: "1.00000000", currency: "USD" },
      { level: "campaign", campaign: "12", cost: "0.0000", views: 0, p25: null, p100: null, currency: "USD" },
    ]);
    expect(await read(ids.ownerB)).toEqual([]);
    expect(await read(ids.clientUser)).toEqual([]);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts", "reporting"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    expect(await read(ids.clientUser)).toHaveLength(3);
    expect(await as(ids.clientUser, (tx) => tx.select({ s: googleAdsInsightsSync.syncedAt }).from(googleAdsInsightsSync))).toHaveLength(1);
    await t.admin.update(subAccountMembers).set({ modules: ["contacts"] }).where(sql`user_id = ${ids.clientUser} and sub_account_id = ${ids.subA1}`);
    // Saving again replaces the range, without auditing every row.
    const audited = async () => Number((await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'google_ads_daily_insights'`))[0]!.n);
    const before = await audited();
    await save([{ date: "2026-12-02", campaign_id: "9", ad_group_id: "8", ad_id: "704", cost: "7" }]);
    expect((await read(ids.clientAdmin)).map((r) => r.cost)).toEqual(["7.0000"]);
    expect(await audited()).toBe(before);
    // A failure holds it back until retry_at.
    await service((tx) => tx.execute(sql`select app.google_ads_insights_fail(${acc!.id}::uuid, 'rate limited', 15)`));
    expect(await service((tx) => tx.execute(sql`select * from app.google_ads_insights_due(10, array[${acc!.id}::uuid], 55)`))).toHaveLength(0);
    // Unlinking removes the numbers and the sync state.
    await as(ids.ownerA, (tx) => tx.delete(googleAdsAccounts).where(eq(googleAdsAccounts.id, acc!.id)));
    expect(await t.admin.select().from(googleAdsDailyInsights)).toEqual([]);
    expect(await t.admin.select().from(googleAdsInsightsSync)).toEqual([]);
  });
});

describe("Notify team on WhatsApp (team_whatsapp_sends, team phone numbers; 1522)", () => {
  const phones = (who: string, sub: string | null, agency = ids.agencyA) =>
    as(who, async (tx) => [...(await tx.execute<{ user_id: string; has_phone: boolean; phone: string | null; can_edit: boolean }>(sql`select user_id, has_phone, phone, can_edit from app.team_member_phones(${agency}::uuid, ${sub}::uuid)`))]);
  const setPhone = (who: string, sub: string | null, user: string, phone: string) => as(who, (tx) => tx.execute(sql`select app.set_team_member_phone(${ids.agencyA}::uuid, ${sub}::uuid, ${user}::uuid, ${phone})`));

  // Another agency's account of its own: earlier tests delete agency B.
  let otherAgency: string;
  let otherSub: string;
  beforeAll(async () => {
    [{ id: otherAgency }] = (await t.admin.insert(agencies).values({ name: "Other", slug: "notify-other" }).returning({ id: agencies.id })) as [{ id: string }];
    await t.admin.insert(agencyMembers).values({ agencyId: otherAgency, userId: ids.ownerB, role: "owner" });
    [{ id: otherSub }] = (await t.admin.insert(subAccounts).values({ agencyId: otherAgency, name: "B notify" }).returning({ id: subAccounts.id })) as [{ id: string }];
  });

  it("the log is read by the account's admins and written only by the runner", async () => {
    const [c] = await t.admin.execute<{ id: string }>(sql`insert into public.contacts (agency_id, sub_account_id, first_name) values (${ids.agencyA}, ${ids.subA1}, 'Lead') returning id`);
    const [w] = await t.admin.execute<{ id: string }>(sql`insert into public.workflows (agency_id, sub_account_id, name) values (${ids.agencyA}, ${ids.subA1}, 'Alert') returning id`);
    const [e] = await t.admin.execute<{ id: string }>(sql`insert into public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${ids.agencyA}, ${ids.subA1}, ${w!.id}, ${c!.id}) returning id`);
    const [other] = await t.admin.execute<{ id: string }>(sql`insert into public.messaging_channels (agency_id, sub_account_id, kind, address, encrypted_secret) values (${otherAgency}, ${otherSub}, 'whatsapp_qr', '+919800000077', 'x') returning id`);
    const send = JSON.stringify({ step_index: 0, user_id: ids.clientUser, recipient: "Client User", phone: "+919811112222", channel: "whatsapp", channel_id: other!.id, status: "sent", provider_id: "wamid.rls" });
    const record = sql`select app.workflow_team_whatsapp_record(${e!.id}::uuid, ${send}::jsonb)`;
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(record)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select app.team_whatsapp_last_inbound(${ids.subA1}::uuid, '+919811112222')`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(record)))).toBe("42501");
    await withService(t.admin, (tx) => tx.execute(record));
    const read = (who: string) => as(who, async (tx) => [...(await tx.execute<{ phone: string; messaging_channel_id: string | null }>(sql`select phone, messaging_channel_id from public.team_whatsapp_sends`))]);
    // Another account's number isn't kept on it.
    expect(await read(ids.clientAdmin)).toEqual([{ phone: "+919811112222", messaging_channel_id: null }]);
    expect(await read(ids.ownerA)).toHaveLength(1);
    expect(await read(ids.clientUser)).toEqual([]);
    expect(await read(ids.ownerB)).toEqual([]);
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select 1 from public.team_whatsapp_sends`)))).toBe("42501");
    for (const q of [sql`delete from public.team_whatsapp_sends`, sql`update public.team_whatsapp_sends set phone = '+910000000000'`, sql`insert into public.team_whatsapp_sends (agency_id, sub_account_id, recipient, phone, channel, status) values (${ids.agencyA}, ${ids.subA1}, 'x', '+919811112222', 'whatsapp', 'sent')`])
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(q)))).toBe("42501");
    expect(await t.admin.execute(sql`select 1 from public.audit_log where entity_type = 'team_whatsapp_sends' and sub_account_id = ${ids.subA1}`)).not.toHaveLength(0);
  });

  it("an admin sees and sets numbers of people who only work in their reach, never of others", async () => {
    const helper = await t.createUser("phone-helper@example.com");
    const both = await t.createUser("phone-both@example.com");
    const staff = await t.createUser("phone-staff@example.com");
    for (const u of [helper, both]) await t.admin.insert(subAccountMembers).values({ agencyId: ids.agencyA, subAccountId: ids.subA1, userId: u, role: "user", modules: ["contacts"] });
    await t.admin.insert(subAccountMembers).values({ agencyId: otherAgency, subAccountId: otherSub, userId: both, role: "user", modules: ["contacts"] });
    await t.admin.insert(agencyMembers).values({ agencyId: ids.agencyA, userId: staff, role: "staff" });
    await t.admin.execute(sql`insert into public.user_preferences (user_id, prefs) values (${both}, '{"phone":"+919811118888","theme":"dark"}')`);

    const list = new Map((await phones(ids.clientAdmin, ids.subA1)).map((r) => [r.user_id, r]));
    expect(list.get(helper)).toMatchObject({ has_phone: false, phone: null, can_edit: true });
    // Also works at another agency: whether there's a number, not the number.
    expect(list.get(both)).toMatchObject({ has_phone: true, phone: null, can_edit: false });
    expect(await pgError(setPhone(ids.clientAdmin, ids.subA1, both, "+919811110000"))).toBe("22023");
    // The agency's own people aren't a client admin's to change.
    expect(await pgError(setPhone(ids.clientAdmin, ids.subA1, ids.ownerA, "+919811110000"))).toBe("22023");
    await setPhone(ids.clientAdmin, ids.subA1, helper, "+919811117777");
    expect((await phones(ids.ownerA, ids.subA1)).find((r) => r.user_id === helper)).toMatchObject({ phone: "+919811117777", can_edit: true });
    expect(await pgError(setPhone(ids.clientAdmin, ids.subA1, helper, "<script>"))).toBe("22023");
    // Not allowed, another agency, or a place that isn't that agency's: nothing.
    expect(await phones(ids.clientUser, ids.subA1)).toEqual([]);
    expect(await phones(ids.ownerB, ids.subA1)).toEqual([]);
    expect(await phones(ids.ownerB, ids.subA1, otherAgency)).toEqual([]);
    for (const who of [ids.clientUser, ids.ownerB]) expect(await pgError(setPhone(who, ids.subA1, helper, "+919811110000"))).toBe("22023");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.team_member_phones(${ids.agencyA}::uuid, ${ids.subA1}::uuid)`)))).toBe("42501");
    // The agency's own team: its owner, not a client's admin.
    expect(await phones(ids.clientAdmin, null)).toEqual([]);
    await setPhone(ids.ownerA, null, staff, "+919811116666");
    expect((await phones(ids.ownerA, null)).find((r) => r.user_id === staff)).toMatchObject({ phone: "+919811116666" });
    // The rest of someone's settings stays, and the log names the change without the number.
    await setPhone(ids.ownerA, null, staff, "");
    expect((await phones(ids.ownerA, null)).find((r) => r.user_id === staff)).toMatchObject({ has_phone: false });
    const log = await t.admin.execute<{ metadata: unknown }>(sql`select metadata from public.audit_log where entity_type = 'team_member_phones' and entity_id = ${helper}`);
    expect(log.length).toBe(1);
    expect(JSON.stringify(log[0]!.metadata)).toContain("phone");
    expect(JSON.stringify(log[0]!.metadata)).not.toContain("9811117777");
  });
});

describe("the AI brain (1542)", () => {
  const count = (user: string, table: string, cols = "1") => as(user, async (tx) => (await tx.execute(sql.raw(`select ${cols} from public.${table}`))).length);
  const fn = (user: string, q: ReturnType<typeof sql>) => pgError(as(user, (tx) => tx.execute(q)));

  it("switches: super admins for the agency, the agency for its accounts, nobody directly", async () => {
    expect(await fn(ids.ownerA, sql`select app.ai_agent_set_agency_access(${ids.agencyA}::uuid, 'voice', true)`)).toBe("42501");
    expect(await fn(ids.ownerA, sql`select app.ai_agent_set_account_access(${ids.agencyA}::uuid, 'voice', ${JSON.stringify([{ id: ids.subA1, enabled: true }])}::jsonb)`)).toBe("22023");
    await t.admin.execute(sql`insert into ai_agent_agency_access (agency_id, voice, assistant) values (${ids.agencyA}, true, true)`);
    expect(await fn(ids.ownerA, sql`select app.ai_agent_set_account_access(${ids.agencyA}::uuid, 'assistant', ${JSON.stringify([{ id: ids.subA1, enabled: true }])}::jsonb)`)).toBeUndefined();
    expect(await fn(ids.ownerB, sql`select app.ai_agent_set_account_access(${ids.agencyA}::uuid, 'voice', '[]'::jsonb)`)).toBe("42501");
    expect(await fn(ids.clientAdmin, sql`select app.ai_agent_set_account_access(${ids.agencyA}::uuid, 'voice', '[]'::jsonb)`)).toBe("42501");
    const products = async (user: string) => (await as(user, (tx) => tx.execute<{ v: unknown }>(sql`select app.ai_agent_products(${ids.subA1}::uuid) as v`)))[0]!.v;
    expect(await products(ids.clientUser)).toEqual({ voice: false, assistant: true });
    expect(await products(ids.ownerB)).toBeNull();
    for (const table of ["ai_agent_agency_access", "ai_agent_account_access"]) {
      expect(await count(ids.ownerA, table)).toBe(1);
      for (const user of [ids.clientAdmin, ids.ownerB]) expect(await count(user, table)).toBe(0);
      expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql.raw(`update public.${table} set voice = true`))))).toBe("42501");
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql.raw(`select 1 from public.${table}`))))).toBe("42501");
    }
  });

  it("training: the agency's is the agency's, an account's is for its admins; documents stay with their brain", async () => {
    const add = (user: string, agency: string, sub: string | null) => as(user, async (tx) => (await tx.execute<{ id: string }>(sql`insert into ai_brains (agency_id, sub_account_id) values (${agency}, ${sub}) returning id`))[0]!.id);
    const agencyBrain = await add(ids.ownerA, ids.agencyA, null);
    const subBrain = await add(ids.clientAdmin, ids.agencyA, ids.subA1);
    expect(await pgError(add(ids.clientAdmin, ids.agencyA, null))).toBe("42501");
    expect(await pgError(add(ids.clientUser, ids.agencyA, ids.subA1))).toBe("42501");
    expect(await pgError(add(ids.ownerB, ids.agencyA, ids.subA1))).toBe("42501");
    // Not turned on for that account.
    expect(await pgError(add(ids.ownerA, ids.agencyA, ids.subA2))).toBe("42501");
    expect(await count(ids.ownerA, "ai_brains")).toBe(2);
    expect(await count(ids.clientAdmin, "ai_brains")).toBe(1);
    for (const user of [ids.clientUser, ids.ownerB]) expect(await count(user, "ai_brains")).toBe(0);
    const doc = (user: string, brain: string, sub: string | null) => as(user, (tx) => tx.execute(sql`insert into ai_brain_documents (brain_id, agency_id, sub_account_id, title, content) values (${brain}, ${ids.agencyA}, ${sub}, 'T', 'words')`));
    await doc(ids.clientAdmin, subBrain, ids.subA1);
    expect(await pgError(doc(ids.clientAdmin, agencyBrain, ids.subA1))).toBe("42501");
    await doc(ids.ownerA, agencyBrain, null);
    expect(await count(ids.clientAdmin, "ai_brain_documents")).toBe(1);
    expect(await count(ids.ownerB, "ai_brain_documents")).toBe(0);
  });

  it("voice keys: sealed, never readable, the account's own before its agency's", async () => {
    const save = (user: string, sub: string | null, provider: string, key: string | null) => fn(user, sql`select app.ai_voice_key_save(${ids.agencyA}::uuid, ${sub}::uuid, ${provider}, ${key}, 'abcd', 'm', 'v')`);
    expect(await save(ids.ownerA, null, "openai", null)).toBe("22023");
    expect(await save(ids.ownerA, null, "openai", "plain text key")).toBe("23514");
    expect(await save(ids.ownerA, null, "openai", "v1.a.b.c")).toBeUndefined();
    expect(await save(ids.ownerA, null, "xai", "v1.x.y.z")).toBeUndefined();
    expect(await save(ids.clientAdmin, null, "openai", "v1.a.b.c")).toBe("42501");
    // Voice isn't on for the account yet.
    expect(await save(ids.clientAdmin, ids.subA1, "openai", "v1.own.b.c")).toBe("42501");
    await t.admin.execute(sql`update ai_agent_account_access set voice = true where sub_account_id = ${ids.subA1}`);
    const key = async () => (await withService(t.admin, (tx) => tx.execute<{ v: { source: string; provider: string; sealed: string } }>(sql`select app.ai_voice_key_for(${ids.agencyA}::uuid, ${ids.subA1}::uuid) as v`)))[0]!.v;
    expect(await key()).toMatchObject({ source: "agency", provider: "openai" });
    expect(await fn(ids.ownerA, sql`select app.ai_voice_key_use(${ids.agencyA}::uuid, null, 'xai')`)).toBeUndefined();
    expect(await key()).toMatchObject({ source: "agency", provider: "xai" });
    expect(await save(ids.clientAdmin, ids.subA1, "openai", "v1.own.b.c")).toBeUndefined();
    expect(await key()).toMatchObject({ source: "account", provider: "openai", sealed: "v1.own.b.c" });
    expect(await count(ids.ownerA, "ai_voice_keys", "provider")).toBe(3);
    expect(await count(ids.clientAdmin, "ai_voice_keys", "provider")).toBe(1);
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select encrypted_key from ai_voice_keys`)))).toBe("42501");
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`update ai_voice_keys set model = 'x'`)))).toBe("42501");
    expect(await fn(ids.ownerA, sql`select app.ai_voice_key_for(${ids.agencyA}::uuid, null)`)).toBe("42501");
    expect(await fn(ids.ownerA, sql`select app.ai_brain_load(${ids.agencyA}::uuid, null)`)).toBe("42501");
    // Removing the one in use puts the other to work.
    expect(await fn(ids.ownerA, sql`select app.ai_voice_key_remove(${ids.agencyA}::uuid, null, 'xai')`)).toBeUndefined();
    expect(await fn(ids.clientAdmin, sql`select app.ai_voice_key_remove(${ids.agencyA}::uuid, ${ids.subA1}::uuid, 'openai')`)).toBeUndefined();
    expect(await key()).toMatchObject({ source: "agency", provider: "openai" });
  });

  it("voice calls: started only as the client on them; the agency's team reads them, the client never", async () => {
    await t.admin.execute(sql`update ai_agent_agency_access set voice = true where agency_id = ${ids.agencyA}`);
    await t.admin.execute(sql`update ai_agent_account_access set voice = true where sub_account_id = ${ids.subA1}`);
    const start = (user: string, agency: string | null, sub: string | null) => pgError(as(user, (tx) => tx.execute(sql`select app.voice_call_start(${agency}::uuid, ${sub}::uuid)`)));
    expect(await start(ids.ownerB, null, ids.subA1)).toBeDefined();
    expect(await start(ids.ownerB, ids.agencyA, null)).toBe("42501");
    expect(await start(ids.clientAdmin, ids.agencyA, null)).toBe("42501");
    const id = (await as(ids.clientAdmin, (tx) => tx.execute<{ v: string }>(sql`select app.voice_call_start(null, ${ids.subA1}::uuid) as v`)))[0]!.v;
    expect(await count(ids.ownerA, "voice_agent_calls")).toBe(1);
    for (const user of [ids.clientAdmin, ids.clientUser, ids.ownerB]) expect(await count(user, "voice_agent_calls")).toBe(0);
    const mine = (user: string) => as(user, (tx) => tx.execute<{ v: unknown }>(sql`select app.voice_call_mine(${id}::uuid) as v`)).then((r) => r[0]!.v);
    expect(await mine(ids.clientAdmin)).toMatchObject({ id });
    for (const user of [ids.clientUser, ids.ownerA, ids.ownerB]) expect(await mine(user)).toBeNull();
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select session from voice_agent_calls`)))).toBe("42501");
    expect(await pgError(as(ids.clientAdmin, (tx) => tx.execute(sql`select app.ai_voice_key_mind(${ids.agencyA}::uuid, null, 'sarvam', 'openai', '')`)))).toBe("42501");
    for (const q of ["update public.voice_agent_calls set summary = 'x'", "delete from public.voice_agent_calls"]) expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql.raw(q))))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select 1 from voice_agent_calls`)))).toBe("42501");
    for (const q of [sql`select app.voice_call_open(${id}::uuid, 'openai', 'm', 'agency', null, null)`, sql`select app.voice_call_history(${ids.subA1}::uuid, ${ids.clientAdmin}::uuid)`, sql`select app.voice_client_billing(${ids.subA1}::uuid, ${ids.clientAdmin}::uuid)`, sql`select app.voice_calls_settle()`, sql`select app.voice_turn_load(${id}::uuid, ${ids.clientAdmin}::uuid)`, sql`select app.ai_voice_key_sealed(${ids.agencyA}::uuid, null, 'sarvam')`, sql`select app.voice_summary_claim(gen_random_uuid())`])
      expect(await fn(ids.ownerA, q)).toBe("42501");
    await t.admin.execute(sql`delete from voice_agent_calls`);
  });
  it("voice on the key saved in AI settings: only the owner's own, and it follows that key", async () => {
    await t.admin.execute(sql`insert into ai_agent_agency_access (agency_id, voice) values (${ids.agencyA}, true) on conflict (agency_id) do update set voice = true`);
    await t.admin.execute(sql`insert into ai_agent_account_access (agency_id, sub_account_id, voice) values (${ids.agencyA}, ${ids.subA1}, true) on conflict (sub_account_id) do update set voice = true`);
    await t.admin.execute(sql`delete from ai_voice_keys`);
    await t.admin.execute(sql`delete from agency_ai_keys where provider = 'xai'`);
    await t.admin.execute(sql`delete from ai_credentials where provider = 'xai'`);
    const use = (user: string, sub: string | null, provider = "xai") => pgError(as(user, (tx) => tx.execute(sql`select app.ai_voice_key_use_saved(${ids.agencyA}::uuid, ${sub}::uuid, ${provider}, '', 'eve')`)));
    const rows = () => t.admin.execute<{ sub: string | null; provider: string; sealed: string; hint: string; saved: boolean; used: boolean }>(sql`select sub_account_id as sub, provider, encrypted_key as sealed, key_hint as hint, saved_key as saved, in_use as used from ai_voice_keys order by sub_account_id nulls first, provider`).then((r) => [...r]);
    const waiting = (user: string) => as(user, (tx) => tx.execute<{ v: string[] }>(sql`select to_jsonb(app.voice_accounts_without_key(${ids.agencyA}::uuid)) as v`)).then((r) => r[0]!.v);
    // On without a voice provider: the agency's team hears it, nobody else.
    expect(await waiting(ids.ownerA)).toEqual([ids.subA1]);
    for (const user of [ids.clientAdmin, ids.clientUser, ids.ownerB]) expect(await waiting(user)).toEqual([]);

    expect(await use(ids.ownerA, null)).toBe("22023");
    await t.admin.execute(sql`insert into agency_ai_keys (agency_id, provider, encrypted_key, key_hint) values (${ids.agencyA}, 'xai', 'v1.one', 'ONE1')`);
    for (const user of [ids.clientAdmin, ids.clientUser, ids.ownerB]) expect(await use(user, null)).toBe("42501");
    for (const user of [ids.clientUser, ids.ownerB]) expect(await use(user, ids.subA1)).toBe("42501");
    // An account doesn't get its agency's key as its own.
    expect(await use(ids.clientAdmin, ids.subA1)).toBe("22023");
    expect(await use(ids.ownerA, null, "openai")).toBe("22023");
    expect(await use(ids.ownerA, null)).toBeUndefined();
    expect(await rows()).toEqual([{ sub: null, provider: "xai", sealed: "v1.one", hint: "ONE1", saved: true, used: true }]);
    expect(await waiting(ids.ownerA)).toEqual([]);
    expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql`select encrypted_key from ai_voice_keys`)))).toBe("42501");

    await t.admin.execute(sql`insert into ai_credentials (agency_id, sub_account_id, provider, model, encrypted_key, key_hint) values (${ids.agencyA}, ${ids.subA1}, 'xai', '', 'v1.sub', 'SUB1')`);
    expect(await use(ids.clientAdmin, ids.subA1)).toBeUndefined();
    // Each follows its own saved key, and nothing else.
    await t.admin.execute(sql`update agency_ai_keys set encrypted_key = 'v1.two', key_hint = 'TWO2' where agency_id = ${ids.agencyA} and provider = 'xai'`);
    expect(await rows()).toMatchObject([{ sub: null, sealed: "v1.two", hint: "TWO2", saved: true }, { sub: ids.subA1, sealed: "v1.sub", hint: "SUB1", saved: true }]);
    await t.admin.execute(sql`delete from ai_credentials where sub_account_id = ${ids.subA1} and provider = 'xai'`);
    expect(await rows()).toMatchObject([{ sub: null, sealed: "v1.two" }]);
    // A key pasted instead stays as it is; removing the saved one puts the next provider to work.
    const save = (provider: string, sealed: string | null) => as(ids.ownerA, (tx) => tx.execute(sql`select app.ai_voice_key_save(${ids.agencyA}::uuid, null, ${provider}, ${sealed}, 'PAST', '', '')`));
    await save("sarvam", "v1.sarvam");
    await save("xai", null);
    expect(await rows()).toMatchObject([{ provider: "sarvam", used: false }, { provider: "xai", saved: true, used: true }]);
    await save("xai", "v1.pasted");
    await t.admin.execute(sql`update agency_ai_keys set encrypted_key = 'v1.three' where agency_id = ${ids.agencyA} and provider = 'xai'`);
    expect(await rows()).toMatchObject([{ provider: "sarvam" }, { provider: "xai", sealed: "v1.pasted", saved: false }]);
    expect(await use(ids.ownerA, null)).toBeUndefined();
    await t.admin.execute(sql`delete from agency_ai_keys where agency_id = ${ids.agencyA} and provider = 'xai'`);
    expect(await rows()).toEqual([{ sub: null, provider: "sarvam", sealed: "v1.sarvam", hint: "PAST", saved: false, used: true }]);
    await t.admin.execute(sql`delete from ai_voice_keys`);
  });

  it("action log: written by the server only; voice for the agency, the Assistant's for the client too", async () => {
    const log = (product: string, user: string) => withService(t.admin, (tx) => tx.execute(sql`select app.ai_agent_log(${ids.subA1}::uuid, ${product}, null, ${user}::uuid, 'create_task', 'Made a task', '{}'::jsonb, true, null)`));
    await log("voice", ids.clientAdmin);
    await log("assistant", ids.clientUser);
    await log("assistant", ids.clientAdmin);
    expect(await count(ids.ownerA, "ai_agent_actions")).toBe(3);
    expect(await count(ids.clientAdmin, "ai_agent_actions")).toBe(2);
    expect(await count(ids.clientUser, "ai_agent_actions")).toBe(1);
    expect(await count(ids.ownerB, "ai_agent_actions")).toBe(0);
    for (const q of ["update public.ai_agent_actions set ok = false", "delete from public.ai_agent_actions"]) expect(await pgError(as(ids.ownerA, (tx) => tx.execute(sql.raw(q))))).toBe("42501");
    expect(await fn(ids.ownerA, sql`select app.ai_agent_log(${ids.subA1}::uuid, 'voice', null, null, 'x', '', '{}'::jsonb, true, null)`)).toBe("42501");
    await t.admin.execute(sql`delete from ai_agent_actions; delete from ai_voice_keys; delete from ai_brains; delete from ai_agent_account_access; delete from ai_agent_agency_access`);
  });
});
