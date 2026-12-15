import type { UserTx } from "@asr/db";
import type { AiChatClient, AiChatTool, AiChatToolCall } from "../ai-chat";
import { createChatClient } from "../ai-chat";
import { UserFacingError } from "../errors";
import { getFunnel } from "../funnels";
import { getPage } from "../pages";
import { isHtmlPage } from "../page-schema";
import { getWebsite } from "../websites";
import { prepareAiRequest, recordAiUsage } from "../page-ai";
import { runBuildLoop, toChatMessages, type BuildEvent, type BuildSelection, type BuildStop, type ToolOutcome } from "./agent";
import { buildContextNote, buildSystemPrompt } from "./prompts";
import {
  appendBuildMessages,
  createBuildCheckpoint,
  lastBuildTurn,
  listBuildCheckpoints,
  listBuildMessages,
  getBuildSession,
  mustBuildSession,
  readPageDrafts,
  updateBuildSession,
  type BuildAsset,
  type BuildMode,
  type BuildSession,
  type CheckpointPage,
} from "./sessions";

/**
 * One request of a build (docs/AI-BUILDER.md): saves the person's message, runs the agent with the build's tools until
 * it's done (or the request's time runs out: the browser then asks it to continue), saves a version of every page it
 * changed and counts the usage on the account's own AI key.
 */

type Scope = { agencyId: string; subAccountId: string; userId: string };
type AsUser = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** What a build's tool calls changed in one request: the version (checkpoint) and the session's target come from it. */
export type BuildEffects = {
  touchedPageIds: Set<string>;
  /** Pages' drafts before this build first changed them (null: the page didn't exist yet). */
  before: Map<string, Record<string, unknown> | null>;
  assets: BuildAsset[];
  funnelId: string | null;
  /** The website the build made or worked in (create_website, add_page_to_website…). */
  websiteId: string | null;
  published: boolean;
};

export function newBuildEffects(): BuildEffects {
  return { touchedPageIds: new Set(), before: new Map(), assets: [], funnelId: null, websiteId: null, published: false };
}

export type BuildTurnInput = { text?: string; images?: string[]; selection?: BuildSelection | null; continue?: boolean };

export type BuildTurnEvent = BuildEvent | { type: "version"; version: number; summary: string } | { type: "done"; stop: BuildStop; version: number | null };

/** A run whose request died without finishing (a crash, a timeout) is treated as stopped after this long. */
const STALE_RUN_MS = 6 * 60_000;

const STOP_NOTES: Partial<Record<BuildStop, string>> = {
  tool_limit: "Paused after 25 steps this turn.",
  time: "Paused to stay within the time limit.",
  refusal: "The AI declined this request. Try wording it differently.",
  max_tokens: "The reply hit its length limit.",
};

/**
 * What the app needs to choose a turn's tools (only some tool groups go to the model from the first step, to keep
 * every step's input small): the person's messages in this build, its tool calls so far and its target.
 */
export type BuildToolHints = { text: string; calls: AiChatToolCall[]; targetKind: string | null };

export async function runBuildTurn(opts: {
  as: AsUser;
  scope: Scope;
  sessionId: string;
  input: BuildTurnInput;
  /** The build's tools (the app binds them to the person's claims); canPublish says whether this request may publish. */
  /** The account has the page builder (blocks builds make page trees). */
  pageTree?: boolean;
  makeTools: (o: { mode: BuildMode; canPublish: () => boolean; hints: BuildToolHints }) => { tools: AiChatTool[]; execute: (call: AiChatToolCall) => Promise<ToolOutcome>; effects: BuildEffects };
  emit: (event: BuildTurnEvent) => void;
  deadline: number;
  signal?: AbortSignal;
  /** Tests: a fake model. */
  client?: AiChatClient;
}): Promise<{ stop: BuildStop; version: number | null }> {
  const { as, scope, sessionId, input, emit } = opts;
  const sub = scope.subAccountId;
  const text = (input.text ?? "").trim().slice(0, 20_000);
  const images = (input.images ?? []).filter((u) => /^https:\/\/\S+$/i.test(u)).slice(0, 4);
  if (!input.continue && !text) throw new UserFacingError("Write what to build or change.");

  // Claim the session for this run, check the plan and the AI key, and save the person's message.
  const start = await as(async (tx) => {
    const session = await mustBuildSession(tx, sub, sessionId);
    if (session.status === "running" && Date.now() - session.updatedAt.getTime() < STALE_RUN_MS) {
      throw new UserFacingError("This build is still working on the last message. Wait for it to finish, or reload.");
    }
    const { credential, brand } = await prepareAiRequest(tx, scope, (session.provider as Parameters<typeof prepareAiRequest>[2]) ?? undefined);
    const stored = await listBuildMessages(tx, sub, sessionId);
    const lastTurn = await lastBuildTurn(tx, sessionId);
    const turn = input.continue ? Math.max(lastTurn, 1) : lastTurn + 1;
    const previousAssistant = [...stored].reverse().find((m) => m.role === "assistant");
    const needsUserMessage = !input.continue || stored.at(-1)?.role === "assistant" || !stored.length;
    if (needsUserMessage) {
      const context = buildContextNote({
        accountId: sub,
        businessName: brand.businessName,
        mode: session.mode as BuildMode,
        target: session.targetKind ? { kind: session.targetKind, id: session.targetId } : null,
        pages: await buildPages(tx, session),
        brand,
        now: new Date(),
      });
      await appendBuildMessages(tx, scope, sessionId, turn, [
        { role: "user", content: { text: input.continue ? "Continue where you stopped." : text, ...(images.length ? { images: images.map((url) => ({ url })) } : {}), ...(input.selection ? { selection: input.selection } : {}), context } },
      ]);
    }
    const title = session.title === "New build" && text ? text.replace(/\s+/g, " ").slice(0, 80) : undefined;
    await updateBuildSession(tx, sub, sessionId, { status: "running", lastError: null, provider: credential.provider, model: credential.model, ...(title ? { title } : {}) });
    const thread = await listBuildMessages(tx, sub, sessionId);
    return { session, credential, turn, thread, previousAssistantText: String((previousAssistant?.content as { text?: string } | undefined)?.text ?? "") };
  });

  // Publishing only on a new message from the person after the assistant asked about going live.
  const canPublish = () => !input.continue && /\bpublish|\bgo live\b|\blive\b/i.test(start.previousAssistantText);
  const history = toChatMessages(start.thread);
  const calls = history.flatMap((m) => (m.role === "assistant" ? m.toolCalls : []));
  // The tools change as the build loads groups, so they're read again before every model call.
  // Every message of the build (this one is in the thread already), so tool groups only ever grow through a build and
  // the providers' prompt cache (tools first) keeps working from one turn to the next.
  const said = start.thread.filter((m) => m.role === "user").map((m) => String((m.content as { text?: unknown }).text ?? ""));
  const made = opts.makeTools({ mode: start.session.mode as BuildMode, canPublish, hints: { text: said.join("\n"), calls, targetKind: start.session.targetKind } });
  const { execute, effects } = made;
  const client = opts.client ?? createChatClient(start.credential);

  let result: Awaited<ReturnType<typeof runBuildLoop>> | null = null;
  let failure: unknown = null;
  try {
    result = await runBuildLoop({
      client,
      system: buildSystemPrompt(start.session.mode as BuildMode, { pageTree: opts.pageTree }),
      history,
      tools: () => made.tools,
      execute,
      save: (messages) => as((tx) => appendBuildMessages(tx, scope, sessionId, start.turn, messages as never)),
      emit,
      deadline: opts.deadline,
      signal: opts.signal,
    });
  } catch (error) {
    failure = error;
  }

  // Whatever happened, keep what was changed as a version, count the usage and free the session.
  const finish = await as(async (tx) => {
    let version: number | null = null;
    const touched = [...effects.touchedPageIds];
    if (touched.length || effects.assets.length) {
      const summary = (text || "Continued").replace(/\s+/g, " ").slice(0, 200);
      const cp = await createBuildCheckpoint(tx, scope, sessionId, { turn: start.turn, summary, touchedPageIds: touched, before: effects.before, assets: effects.assets });
      version = cp?.version ?? null;
    }
    const target = retarget(start.session, newTarget(effects));
    const message = failure ? (failure instanceof UserFacingError ? failure.message : "The AI provider returned an error. Try again.") : null;
    await updateBuildSession(tx, sub, sessionId, { status: failure ? "error" : "idle", lastError: message, ...(target ?? {}) });
    if (result && result.modelCalls > 0) {
      await recordAiUsage(tx, scope, { provider: start.credential.provider, model: start.credential.model, inputTokens: result.inputTokens, outputTokens: result.outputTokens, feature: "ai_build" });
    }
    return { version, message };
  });
  if (finish.version !== null) emit({ type: "version", version: finish.version, summary: text.slice(0, 200) });
  if (failure) {
    if (!(failure instanceof UserFacingError)) console.error("ai build turn failed", failure);
    throw failure instanceof UserFacingError ? failure : new UserFacingError(finish.message ?? "Something went wrong.");
  }
  const stop = result!.stop;
  if (STOP_NOTES[stop]) emit({ type: "status", message: STOP_NOTES[stop]! });
  emit({ type: "done", stop, version: finish.version });
  return { stop, version: finish.version };
}

/** What the build is about once it has made something: its funnel, else its website, else its page(s). */
function newTarget(effects: BuildEffects): Pick<BuildSession, "targetKind" | "targetId"> | null {
  if (effects.funnelId) return { targetKind: "funnel", targetId: effects.funnelId };
  if (effects.websiteId) return { targetKind: "website", targetId: effects.websiteId };
  const pages = effects.assets.filter((a) => a.kind === "page");
  if (pages.length === 1) return { targetKind: "page", targetId: pages[0]!.id };
  if (pages.length > 1) return { targetKind: "website", targetId: null };
  return null;
}

/** The target is set once; loose pages (a page, or several with no website) give way to a funnel or website made later. */
function retarget(session: BuildSession, next: Pick<BuildSession, "targetKind" | "targetId"> | null) {
  if (!next) return null;
  if (!session.targetKind) return next;
  const loose = session.targetKind === "page" || (session.targetKind === "website" && !session.targetId);
  return loose && next.targetId && next.targetKind !== "page" ? next : null;
}

/**
 * What "Edit with AI" on a page is about: the page, or its whole website when it is the site's home page (the website's
 * own Edit with AI links to its home page). Its mode follows the page (custom HTML or sections). Null when the person
 * can't read the page (RLS).
 */
export async function buildSubjectForPage(tx: UserTx, subAccountId: string, pageId: string): Promise<{ kind: "page" | "website"; id: string; name: string; mode: BuildMode } | null> {
  const page = await getPage(tx, subAccountId, pageId);
  if (!page) return null;
  const mode: BuildMode = isHtmlPage(page.content) ? "html" : "blocks";
  if (page.websiteId) {
    const w = await getWebsite(tx, subAccountId, page.websiteId);
    if (w && w.homePageId === page.id) return { kind: "website", id: w.id, name: w.name, mode };
  }
  return { kind: "page", id: page.id, name: page.title, mode };
}

/** The pages of this build so far: the target funnel's steps, then the pages its versions hold. */
export async function buildPages(tx: UserTx, session: BuildSession) {
  const sub = session.subAccountId;
  const out: { id: string; title: string; slug: string; step?: string; kind: "html" | "sections"; tree: boolean }[] = [];
  const seen = new Set<string>();
  const ids: { id: string; step?: string }[] = [];
  if (session.targetKind === "funnel" && session.targetId) {
    const f = await getFunnel(tx, sub, session.targetId);
    for (const s of f?.steps ?? []) if (s.pageId && !seen.has(s.pageId)) (seen.add(s.pageId), ids.push({ id: s.pageId, step: s.name }));
  }
  if (session.targetKind === "website" && session.targetId) {
    const w = await getWebsite(tx, sub, session.targetId);
    const list = [...(w?.pages ?? [])].sort((a, b) => Number(b.isHome) - Number(a.isHome));
    for (const p of list) if (!seen.has(p.id)) (seen.add(p.id), ids.push({ id: p.id }));
  }
  if (session.targetKind === "page" && session.targetId && !seen.has(session.targetId)) (seen.add(session.targetId), ids.push({ id: session.targetId }));
  for (const c of await listBuildCheckpoints(tx, sub, session.id)) {
    for (const p of c.pages as CheckpointPage[]) if (!seen.has(p.pageId)) (seen.add(p.pageId), ids.push({ id: p.pageId }));
  }
  const drafts = await readPageDrafts(tx, sub, ids.map((x) => x.id));
  for (const x of ids) {
    const d = drafts.get(x.id);
    if (d) out.push({ id: x.id, title: d.title, slug: d.slug, step: x.step, kind: d.content.html !== undefined ? "html" : "sections", tree: Array.isArray(d.content.root) });
  }
  return out;
}

/**
 * Whether a build is about page builder (drag-and-drop) pages: then it gets the page tree tools even on an account
 * without the PAGE_BUILDER setting, so a page that already is a tree is edited as one (update_node on a selected block).
 */
export async function buildUsesPageTree(tx: UserTx, subAccountId: string, sessionId: string): Promise<boolean> {
  const session = await getBuildSession(tx, subAccountId, sessionId);
  if (!session || session.mode !== "blocks") return false;
  return (await buildPages(tx, session)).some((p) => p.tree);
}
