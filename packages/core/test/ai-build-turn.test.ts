import { withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addPagesToWebsite,
  applyHtmlEdits,
  buildPages,
  buildSubjectForPage,
  createAgency,
  createBuildSession,
  createHtmlPage,
  createSubAccount,
  createWebsite,
  getBuildSession,
  getPage,
  getWebsite,
  listBuildCheckpoints,
  listBuildMessages,
  newBuildEffects,
  pageChatHistory,
  restoreBuildCheckpoint,
  runBuildTurn,
  saveAiCredential,
  saveHtmlPage,
  type AiChatClient,
  type AiChatRequest,
  type AiChatResult,
  type BuildToolHints,
  type BuildTurnEvent,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

const PAGE = "<!doctype html><html><body><h1>Old headline</h1><p>Body</p></body></html>";

/** A model that answers from a script: each entry is one reply. */
function scripted(replies: Omit<AiChatResult, "inputTokens" | "outputTokens">[]): AiChatClient & { seen: AiChatRequest[] } {
  const seen: AiChatRequest[] = [];
  return {
    provider: "anthropic",
    model: "test",
    seen,
    async chat(request) {
      seen.push({ ...request, messages: [...request.messages] });
      const next = replies.shift();
      if (!next) throw new Error("no more replies");
      request.onText?.(next.message.text);
      return { ...next, inputTokens: 100, outputTokens: 50 };
    },
  };
}

/** Two tools like the app's: make an HTML page, and edit one (recording what changed, as the app's adapter does). */
function fakeTools(log: { canPublish?: boolean }) {
  return ({ canPublish }: { canPublish: () => boolean }) => {
    const effects = newBuildEffects();
    return {
      effects,
      tools: [
        { name: "make_page", description: "", parameters: { type: "object" } },
        { name: "edit_page", description: "", parameters: { type: "object" } },
        { name: "publish", description: "", parameters: { type: "object" } },
      ],
      async execute(call: { name: string; args: Record<string, unknown> }) {
        if (call.name === "make_page") {
          const page = await as((tx) => createHtmlPage(tx, scope(), { title: String(call.args.title), html: PAGE }));
          effects.before.set(page.id, null);
          effects.touchedPageIds.add(page.id);
          effects.assets.push({ kind: "page", id: page.id, name: String(call.args.title) });
          return { content: JSON.stringify({ id: page.id }), meta: { pageId: page.id } };
        }
        if (call.name === "publish") {
          log.canPublish = canPublish();
          return { content: "ok" };
        }
        const id = String(call.args.page_id);
        const page = (await as((tx) => getPage(tx, subAccountId, id)))!;
        if (!effects.before.has(id)) effects.before.set(id, page.content as Record<string, unknown>);
        await as((tx) => saveHtmlPage(tx, subAccountId, id, applyHtmlEdits(String(page.content.html), [{ find: "Old headline", replace: String(call.args.headline) }]).html));
        effects.touchedPageIds.add(id);
        return { content: "ok", meta: { pageId: id } };
      },
    };
  };
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await as((tx) => saveAiCredential(tx, scope(), { provider: "anthropic", model: "claude-opus-5-5", apiKey: "sk-ant-test-1234567890" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("runBuildTurn", () => {
  it("saves the thread, makes a version per turn, sets the target and restores an earlier version", async () => {
    const session = await as((tx) => createBuildSession(tx, scope()));
    const events: BuildTurnEvent[] = [];
    const client = scripted([
      { stop: "tool_use", message: { role: "assistant", text: "Making it.", toolCalls: [{ id: "c1", name: "make_page", args: { title: "Home" } }] } },
      { stop: "end", message: { role: "assistant", text: "Done: one page.", toolCalls: [] } },
    ]);
    const first = await runBuildTurn({ as, scope: scope(), sessionId: session.id, input: { text: "Build a home page" }, makeTools: fakeTools({}), emit: (e) => events.push(e), deadline: Date.now() + 60_000, client });
    expect(first).toEqual({ stop: "done", version: 1 });
    expect(events.map((e) => e.type)).toEqual(["text", "assistant", "tool_start", "tool_end", "text", "assistant", "version", "done"]);
    // The model saw the build's context with the person's message; the chat stores them apart.
    const firstUser = client.seen[0]!.messages[0]!;
    expect(firstUser.role === "user" && firstUser.text).toMatch(/\[Build context[\s\S]*Smile Dental[\s\S]*Build a home page$/);

    const s1 = (await as((tx) => getBuildSession(tx, subAccountId, session.id)))!;
    const pageId = String((events.find((e) => e.type === "tool_end") as { meta?: Record<string, unknown> } | undefined)?.meta?.pageId);
    expect(s1).toMatchObject({ status: "idle", title: "Build a home page", targetKind: "page", targetId: pageId, version: 1, provider: "anthropic", model: "claude-opus-5-5" });
    const thread = await as((tx) => listBuildMessages(tx, subAccountId, session.id));
    expect(thread.map((m) => [m.turn, m.role])).toEqual([[1, "user"], [1, "assistant"], [1, "tool"], [1, "assistant"]]);
    expect(thread[0]!.content).toMatchObject({ text: "Build a home page" });

    // Turn 2 edits the headline only; the next prompt lists the page in the context.
    const second = await runBuildTurn({
      as,
      scope: scope(),
      sessionId: session.id,
      input: { text: "Change the headline", selection: { pageId, label: "h1" } },
      makeTools: fakeTools({}),
      emit: () => {},
      deadline: Date.now() + 60_000,
      client: scripted([
        { stop: "tool_use", message: { role: "assistant", text: "", toolCalls: [{ id: "c2", name: "edit_page", args: { page_id: pageId, headline: "New headline" } }] } },
        { stop: "end", message: { role: "assistant", text: "Changed.", toolCalls: [] } },
      ]),
    });
    expect(second.version).toBe(2);
    const html = async () => String((await as((tx) => getPage(tx, subAccountId, pageId)))!.content.html);
    expect(await html()).toContain("New headline");

    const cps = await as((tx) => listBuildCheckpoints(tx, subAccountId, session.id));
    expect(cps.map((c) => [c.version, c.turn, c.summary])).toEqual([[1, 1, "Build a home page"], [2, 2, "Change the headline"]]);

    const plan = await as((tx) => restoreBuildCheckpoint(tx, subAccountId, session.id, 1));
    expect(plan.pages).toEqual([{ pageId, title: "Home", to: "version" }]);
    expect(await html()).toContain("Old headline");
  });

  it("continues after the time runs out, refuses a second run at once and only publishes after being asked", async () => {
    const session = await as((tx) => createBuildSession(tx, scope()));
    const log: { canPublish?: boolean } = {};
    // The deadline passes during the first model call: the turn stops with "time" after running its tools.
    const slow = scripted([{ stop: "tool_use", message: { role: "assistant", text: "", toolCalls: [{ id: "a", name: "make_page", args: { title: "One" } }] } }]);
    const chat = slow.chat.bind(slow);
    slow.chat = async (r) => {
      await new Promise((ok) => setTimeout(ok, 1500));
      return chat(r);
    };
    const stopped = await runBuildTurn({ as, scope: scope(), sessionId: session.id, input: { text: "Build it" }, makeTools: fakeTools(log), emit: () => {}, deadline: Date.now() + 1000, client: slow });
    expect(stopped.stop).toBe("time");
    const cont = scripted([{ stop: "end", message: { role: "assistant", text: "Shall I publish it? It will go live.", toolCalls: [] } }]);
    await runBuildTurn({ as, scope: scope(), sessionId: session.id, input: { continue: true }, makeTools: fakeTools(log), emit: () => {}, deadline: Date.now() + 60_000, client: cont });
    // Continuing after tool results needs no new message from the person.
    expect(cont.seen[0]!.messages.at(-1)!.role).toBe("tool");
    expect((await as((tx) => listBuildMessages(tx, subAccountId, session.id))).filter((m) => m.role === "user")).toHaveLength(1);

    // While a run is going, a second one is refused.
    await t.admin.execute(`update ai_build_sessions set status = 'running', updated_at = now() where id = '${session.id}'`);
    await expect(runBuildTurn({ as, scope: scope(), sessionId: session.id, input: { text: "Again" }, makeTools: fakeTools(log), emit: () => {}, deadline: Date.now() + 60_000, client: scripted([]) })).rejects.toThrow(/still working/);
    await t.admin.execute(`update ai_build_sessions set status = 'idle' where id = '${session.id}'`);

    // The assistant asked about going live, so the person's "yes" may publish.
    await runBuildTurn({
      as,
      scope: scope(),
      sessionId: session.id,
      input: { text: "Yes" },
      makeTools: fakeTools(log),
      emit: () => {},
      deadline: Date.now() + 60_000,
      client: scripted([
        { stop: "tool_use", message: { role: "assistant", text: "", toolCalls: [{ id: "p", name: "publish", args: {} }] } },
        { stop: "end", message: { role: "assistant", text: "Live.", toolCalls: [] } },
      ]),
    });
    expect(log.canPublish).toBe(true);
    // A first message can't publish.
    const fresh = await as((tx) => createBuildSession(tx, scope()));
    await runBuildTurn({
      as,
      scope: scope(),
      sessionId: fresh.id,
      input: { text: "Build and publish" },
      makeTools: fakeTools(log),
      emit: () => {},
      deadline: Date.now() + 60_000,
      client: scripted([
        { stop: "tool_use", message: { role: "assistant", text: "", toolCalls: [{ id: "p", name: "publish", args: {} }] } },
        { stop: "end", message: { role: "assistant", text: "Asked.", toolCalls: [] } },
      ]),
    });
    expect(log.canPublish).toBe(false);
  });

  it("marks the session failed when the provider errors, keeping what was made", async () => {
    const session = await as((tx) => createBuildSession(tx, scope()));
    const replies = [{ stop: "tool_use" as const, message: { role: "assistant" as const, text: "", toolCalls: [{ id: "x", name: "make_page", args: { title: "Kept" } }] } }];
    const client = scripted(replies);
    await expect(runBuildTurn({ as, scope: scope(), sessionId: session.id, input: { text: "Go" }, makeTools: fakeTools({}), emit: () => {}, deadline: Date.now() + 60_000, client })).rejects.toThrow(/AI provider/);
    const s = (await as((tx) => getBuildSession(tx, subAccountId, session.id)))!;
    expect(s.status).toBe("error");
    expect(s.version).toBe(1);
  });

  it("tells the app what the turn is about and reads the tools again before every model call", async () => {
    const session = await as((tx) => createBuildSession(tx, scope()));
    const hints: BuildToolHints[] = [];
    const makeTools = (o: Parameters<typeof runBuildTurn>[0]["makeTools"] extends (a: infer A) => unknown ? A : never) => {
      hints.push(o.hints);
      const base = fakeTools({})(o);
      let more = false;
      return {
        ...base,
        // Like a tool group the build loads: on offer from the step after the call.
        get tools() {
          return more ? [...base.tools, { name: "extra", description: "", parameters: { type: "object" } }] : base.tools;
        },
        async execute(call: { name: string; args: Record<string, unknown> }) {
          more = true;
          return base.execute(call);
        },
      };
    };
    const client = scripted([
      { stop: "tool_use", message: { role: "assistant", text: "", toolCalls: [{ id: "h1", name: "make_page", args: { title: "Home" } }] } },
      { stop: "end", message: { role: "assistant", text: "Done.", toolCalls: [] } },
    ]);
    await runBuildTurn({ as, scope: scope(), sessionId: session.id, input: { text: "A page with a form" }, makeTools, emit: () => {}, deadline: Date.now() + 60_000, client });
    expect(client.seen.map((r) => r.tools.map((t) => t.name).includes("extra"))).toEqual([false, true]);
    expect(hints[0]).toEqual({ text: "A page with a form", calls: [], targetKind: null });

    await runBuildTurn({
      as,
      scope: scope(),
      sessionId: session.id,
      input: { continue: true },
      makeTools,
      emit: () => {},
      deadline: Date.now() + 60_000,
      client: scripted([{ stop: "end", message: { role: "assistant", text: "Nothing left.", toolCalls: [] } }]),
    });
    // The build's messages so far ("Continue" saves one too), so groups a message asked for stay on offer.
    expect(hints[1]).toMatchObject({ text: "A page with a form\nContinue where you stopped.", calls: [{ name: "make_page", args: { title: "Home" } }], targetKind: "page" });
  });

  it("a website build is about its website: the target moves from the loose page to the site, whose pages it lists home first", async () => {
    const session = await as((tx) => createBuildSession(tx, scope()));
    const turn = (text: string, calls: { name: string; args: Record<string, unknown> }[]) =>
      runBuildTurn({
        as,
        scope: scope(),
        sessionId: session.id,
        input: { text },
        makeTools: (o) => {
          const base = fakeTools({})(o);
          return {
            ...base,
            async execute(call: { name: string; args: Record<string, unknown> }) {
              if (call.name !== "make_site") return base.execute(call);
              // Like the app's create_website + add_page_to_website: the effects name the website.
              const ids = call.args.page_ids as string[];
              const id = await as(async (tx) => {
                const w = await createWebsite(tx, scope(), { name: String(call.args.name) });
                await addPagesToWebsite(tx, subAccountId, w, ids, { inMenu: true });
                return w;
              });
              base.effects.assets.push({ kind: "website", id, name: String(call.args.name) });
              base.effects.websiteId = id;
              return { content: JSON.stringify({ id }), meta: { websiteId: id } };
            },
          };
        },
        emit: () => {},
        deadline: Date.now() + 60_000,
        client: scripted([
          { stop: "tool_use", message: { role: "assistant", text: "", toolCalls: calls.map((c, i) => ({ id: `w${i}`, ...c })) } },
          { stop: "end", message: { role: "assistant", text: "Done.", toolCalls: [] } },
        ]),
      });

    await turn("A home page", [{ name: "make_page", args: { title: "Home" } }]);
    const home = (await as((tx) => getBuildSession(tx, subAccountId, session.id)))!;
    expect(home.targetKind).toBe("page");
    await turn("Make it a website with an About page", [{ name: "make_page", args: { title: "About" } }]);
    const about = (await as((tx) => listBuildCheckpoints(tx, subAccountId, session.id))).at(-1)!.assets[0]!.id;
    await turn("Put both in a website", [{ name: "make_site", args: { name: "Smile Dental site", page_ids: [home.targetId, about] } }]);

    const s = (await as((tx) => getBuildSession(tx, subAccountId, session.id)))!;
    expect(s).toMatchObject({ targetKind: "website" });
    const site = await as((tx) => getWebsite(tx, subAccountId, s.targetId!));
    expect(site?.name).toBe("Smile Dental site");
    expect(site?.homePageId).toBe(home.targetId);
    expect((await as((tx) => buildPages(tx, s))).map((p) => p.title)).toEqual(["Home", "About"]);
    // The version records the website it made (Restore lists it, never deletes it silently).
    expect((await as((tx) => listBuildCheckpoints(tx, subAccountId, session.id))).at(-1)!.assets).toEqual([{ kind: "website", id: s.targetId, name: "Smile Dental site" }]);
  });

  it("the page editor's chat shows the page's own build: its messages and an undo after each change", async () => {
    const page = await as((tx) => createHtmlPage(tx, scope(), { title: "Offer", html: PAGE }));
    expect(await as((tx) => pageChatHistory(tx, subAccountId, page.id))).toEqual({ sessionId: null, lines: [] });
    const session = await as((tx) => createBuildSession(tx, scope(), { targetKind: "page", targetId: page.id, mode: "html", title: "Edit Offer" }));
    const run = (text: string, replies: Parameters<typeof scripted>[0]) =>
      runBuildTurn({ as, scope: scope(), sessionId: session.id, input: { text }, makeTools: fakeTools({}), emit: () => {}, deadline: Date.now() + 60_000, client: scripted(replies) });
    await run("Make the headline bolder", [
      { stop: "tool_use", message: { role: "assistant", text: "", toolCalls: [{ id: "h1", name: "edit_page", args: { page_id: page.id, headline: "Bold headline" } }] } },
      { stop: "end", message: { role: "assistant", text: "Changed.", toolCalls: [] } },
    ]);
    await run("Thanks", [{ stop: "end", message: { role: "assistant", text: "Any time.", toolCalls: [] } }]);
    expect(await as((tx) => pageChatHistory(tx, subAccountId, page.id))).toEqual({
      sessionId: session.id,
      lines: [
        { role: "user", text: "Make the headline bolder" },
        { role: "assistant", text: "Changed." },
        { role: "undo", text: "", undo: 0 },
        { role: "user", text: "Thanks" },
        { role: "assistant", text: "Any time." },
      ],
    });
  });

  it("Edit with AI on a page is about the page, or about the whole website from its home page", async () => {
    const [home, about] = await as(async (tx) => [await createHtmlPage(tx, scope(), { title: "Clinic home", html: PAGE }), await createHtmlPage(tx, scope(), { title: "Clinic about", html: PAGE })]);
    const siteId = await as(async (tx) => {
      const w = await createWebsite(tx, scope(), { name: "Clinic site" });
      await addPagesToWebsite(tx, subAccountId, w, [home.id, about.id], { inMenu: true });
      return w;
    });
    expect(await as((tx) => buildSubjectForPage(tx, subAccountId, home.id))).toEqual({ kind: "website", id: siteId, name: "Clinic site", mode: "html" });
    expect(await as((tx) => buildSubjectForPage(tx, subAccountId, about.id))).toEqual({ kind: "page", id: about.id, name: "Clinic about", mode: "html" });
    expect(await as((tx) => buildSubjectForPage(tx, subAccountId, "00000000-0000-4000-8000-000000000000"))).toBeNull();
  });
});
