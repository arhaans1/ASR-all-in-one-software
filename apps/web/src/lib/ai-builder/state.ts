import "server-only";
import { buildPages, getBuildSession, getFunnel, getPage, getWebsite, listBuildCheckpoints, listBuildMessages, pagePreviewToken, type BuildAsset } from "@asr/core";
import type { UserTx } from "@asr/db";
import { pagesOrigin } from "../pages-origin";

/** One page or step the preview can show. */
export type BuildView = { key: string; label: string; pageId: string | null; kind: "html" | "sections" | "checkout" | "link"; src: string | null; editorUrl: string | null };

export type BuildState = NonNullable<Awaited<ReturnType<typeof loadBuildState>>>;

/** How long a preview address made for the builder works. */
const PREVIEW_HOURS = 6;

/** The preview address of a page's draft (signed, so the sandboxed page needs no session); custom HTML on the pages host when there is one. */
export function previewSrc(subAccountId: string, pageId: string, kind: "html" | "sections"): string {
  const { token } = pagePreviewToken(pageId, PREVIEW_HOURS);
  const pt = encodeURIComponent(token);
  return kind === "html" ? `${pagesOrigin() ?? ""}/preview/${subAccountId}/${pageId}/html?pt=${pt}&bridge=1` : `/preview/${subAccountId}/${pageId}?pt=${pt}`;
}

/**
 * A build's state for the builder screen (docs/AI-BUILDER.md): the session, its thread (tool results summarised: the
 * full results stay on the server), its versions and what the preview can show (the funnel's steps in order, else the
 * build's pages). Read as the signed-in person: row-level security applies to all of it.
 */
export async function loadBuildState(tx: UserTx, subAccountId: string, sessionId: string) {
  const session = await getBuildSession(tx, subAccountId, sessionId);
  if (!session) return null;
  const [messages, checkpoints, pages] = await Promise.all([listBuildMessages(tx, subAccountId, sessionId), listBuildCheckpoints(tx, subAccountId, sessionId), buildPages(tx, session)]);
  const editor = (id: string) => `/s/${subAccountId}/pages/${id}`;
  const views: BuildView[] = [];
  let target: { kind: string; id: string | null; name: string; url: string | null } | null = null;
  if (session.targetKind === "funnel" && session.targetId) {
    const f = await getFunnel(tx, subAccountId, session.targetId);
    if (f) {
      target = { kind: "funnel", id: f.id, name: f.name, url: `/s/${subAccountId}/funnels/${f.id}` };
      const productId = (f.assets as { productId?: string }).productId || f.settings.offerProductId || null;
      for (const s of f.steps) {
        const page = s.pageId ? pages.find((p) => p.id === s.pageId) : null;
        if (s.pageId) views.push({ key: s.id, label: s.name, pageId: s.pageId, kind: page?.kind ?? "sections", src: previewSrc(subAccountId, s.pageId, page?.kind ?? "sections"), editorUrl: editor(s.pageId) });
        else if (s.kind === "checkout") views.push({ key: s.id, label: s.name, pageId: null, kind: "checkout", src: productId ? `/pay/${productId}` : null, editorUrl: null });
        else if (s.url && /^https:\/\//i.test(s.url)) views.push({ key: s.id, label: s.name, pageId: null, kind: "link", src: null, editorUrl: s.url });
      }
    }
  }
  for (const p of pages) {
    if (views.some((v) => v.pageId === p.id)) continue;
    views.push({ key: p.id, label: p.title, pageId: p.id, kind: p.kind, src: previewSrc(subAccountId, p.id, p.kind), editorUrl: editor(p.id) });
  }
  if (!target && session.targetKind === "page" && session.targetId) {
    const page = await getPage(tx, subAccountId, session.targetId);
    if (page) target = { kind: "page", id: page.id, name: page.title, url: editor(page.id) };
  }
  if (!target && session.targetKind === "website" && session.targetId) {
    const w = await getWebsite(tx, subAccountId, session.targetId);
    if (w) target = { kind: "website", id: w.id, name: w.name, url: `/s/${subAccountId}/websites/${w.id}` };
  }
  if (!target && session.targetKind === "website") target = { kind: "website", id: null, name: "Website", url: `/s/${subAccountId}/pages` };
  return {
    session: {
      id: session.id,
      title: session.title,
      status: session.status,
      lastError: session.lastError,
      mode: session.mode as "html" | "blocks",
      provider: session.provider,
      model: session.model,
      version: session.version,
      running: session.status === "running" && Date.now() - session.updatedAt.getTime() < 6 * 60_000,
    },
    target,
    views,
    messages: messages.map((m) => ({ id: m.id, turn: m.turn, role: m.role as "user" | "assistant" | "tool", content: publicContent(m.role, m.content as Record<string, unknown>), createdAt: m.createdAt.toISOString() })),
    versions: checkpoints.map((c) => ({
      version: c.version,
      turn: c.turn,
      summary: c.summary,
      pages: (c.pages as { pageId: string; title: string }[]).map((p) => ({ pageId: p.pageId, title: p.title })),
      assets: c.assets as BuildAsset[],
      createdAt: c.createdAt.toISOString(),
    })),
  };
}

export type PublicMessageContent =
  | { text: string; images: { url: string }[]; selection: { pageId: string; label?: string } | null }
  | { text: string; toolCalls: { id: string; name: string }[] }
  | { results: { id: string; name: string; ok: boolean; summary: string; meta: Record<string, unknown> | null }[] };

/** What the chat shows of a message: no raw provider blocks, no context note, tool calls by name only. */
function publicContent(role: string, c: Record<string, unknown>): PublicMessageContent {
  if (role === "user") return { text: String(c.text ?? ""), images: (c.images as { url: string }[]) ?? [], selection: (c.selection as { pageId: string; label?: string } | null) ?? null };
  if (role === "assistant") return { text: String(c.text ?? ""), toolCalls: ((c.toolCalls as { id: string; name: string }[]) ?? []).map((t) => ({ id: t.id, name: t.name })) };
  return {
    results: ((c.results as { id: string; name: string; isError?: boolean; summary?: string; meta?: Record<string, unknown> }[]) ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      ok: !r.isError,
      summary: r.summary ?? r.name,
      meta: r.meta ?? null,
    })),
  };
}
