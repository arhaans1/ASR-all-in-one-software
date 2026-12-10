import { platformAdmins, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../../packages/db/test/helpers";

// The help center MCP tools (docs/SUPPORT.md) against a real database, as real people: everyone searches and reads,
// only support staff write.
vi.mock("server-only", () => ({}));
const { helpTools } = await import("../src/lib/mcp/tools-help");

let t: TestDb;
let staff: string;
let customer: string;

beforeAll(async () => {
  t = await createTestDb();
  staff = await t.createUser("support@example.com");
  customer = await t.createUser("customer@example.com");
  await t.admin.insert(platformAdmins).values({ userId: staff, role: "support" });
});
afterAll(async () => {
  await t?.cleanup();
});

function setup(userId: string) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId, origin: "https://crm.example.test", as: <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn) };
  helpTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP help tools", () => {
  it("staff write articles; everyone searches and reads published ones as Markdown", async () => {
    const s = setup(staff);
    const c = setup(customer);
    await expect(c("create_help_article")({ slug: "x", title: "X", content: "x" })).rejects.toThrow("Only ASR support staff");
    const made = (await s("create_help_article")({ slug: "import-contacts", title: "Import contacts", summary: "Bring contacts in from a CSV file.", area: "contacts", content: "# Import contacts\n\nUse **Import** on the Contacts page.", published: true })) as Record<string, unknown>;
    expect(made).toMatchObject({ slug: "import-contacts", published: true, url: "https://crm.example.test/admin/help/a/import-contacts" });
    await s("create_help_article")({ slug: "staff-only", title: "Refund policy", audience: "admin", content: "Internal", published: true });

    const found = (await c("search_help_articles")({ query: "csv" })) as { articles: { slug: string; snippet: string }[] };
    expect(found.articles.map((a) => a.slug)).toEqual(["import-contacts"]);
    expect(((await c("search_help_articles")({})) as { articles: { slug: string }[] }).articles.map((a) => a.slug)).toEqual(["import-contacts"]);
    expect(((await s("search_help_articles")({ audience: "admin" })) as { articles: { slug: string }[] }).articles.map((a) => a.slug)).toEqual(["staff-only"]);
    expect(await c("get_help_article")({ slug: "import-contacts" })).toMatchObject({ title: "Import contacts", content: "# Import contacts\n\nUse **Import** on the Contacts page." });
    await expect(c("get_help_article")({ slug: "staff-only" })).rejects.toThrow("No help article");

    await s("update_help_article")({ slug: "import-contacts", new_slug: "contacts-import", published: false });
    await expect(c("get_help_article")({ slug: "contacts-import" })).rejects.toThrow("No help article");
    await expect(c("update_help_article")({ slug: "contacts-import", title: "x" })).rejects.toThrow("Only ASR support staff");
    expect(await s("delete_help_article")({ slug: "contacts-import" })).toEqual({ deleted: true, slug: "contacts-import" });
    const synced = (await s("sync_help_articles")({})) as { added: string[] };
    expect(synced.added.length).toBeGreaterThan(0);
    await expect(c("sync_help_articles")({})).rejects.toThrow("Only ASR support staff");
  });
});
