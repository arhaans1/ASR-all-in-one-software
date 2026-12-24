"use client";

import {
  ArrowLeft,
  Check,
  ExternalLink,
  FileText,
  History,
  Laptop,
  Loader2,
  MousePointerClick,
  RefreshCw,
  Rocket,
  Send,
  Share2,
  Smartphone,
  Sparkles,
  Square,
  Tablet,
  Undo2,
  X,
  GitCompare,
  AlertTriangle,
} from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, cn, Select } from "@/components/ui";
import { Dialog, Sheet } from "@/components/ui/overlay";
import { MediaPicker } from "@/components/media-picker";
import type { LaterRecord } from "@asr/core";
import type { BuildState, BuildView, PublicMessageContent } from "@/lib/ai-builder/state";
import { EmbedFrame } from "@/components/embed-frame";
import { chatEnterSends } from "@/lib/chat-enter";
import { PAGES_IFRAME_ALLOW, PAGES_IFRAME_SANDBOX, SITE_IFRAME_SANDBOX } from "@/lib/site-html";
import {
  briefTextAction,
  buildLaterRecordsAction,
  compareBuildVersionAction,
  removeBuildRecordsAction,
  restoreBuildVersionAction,
  selectedNodePathAction,
  setBuildProviderAction,
  shareBuildPreviewAction,
} from "@/app/s/[subAccountId]/build/actions";

type Message = BuildState["messages"][number];
type ToolStatus = { running?: boolean; ok?: boolean; summary?: string; meta?: Record<string, unknown> | null };
type Selection = { pageId: string; pageTitle?: string; label?: string; path?: string; html?: string; nodeId?: string };

/** The page tree node an element of a builder page belongs to: every node's outer element has the class `n-<id>`
 * (nodeClass in @asr/core/page-tree), on live pages and previews alike. Null on pages made of sections. */
function treeNodeAt(el: Element | null): { el: Element; id: string } | null {
  for (let x = el; x; x = x.parentElement) {
    const c = Array.from(x.classList).find((k) => /^n-[A-Za-z0-9_-]{1,64}$/.test(k));
    if (c) return { el: x, id: c.slice(2) };
  }
  return null;
}

/** How a picked element reads in the chip: its tag and the start of its text. */
function elementLabel(el: Element): string {
  const h = el as HTMLElement;
  const t = (h.innerText || el.getAttribute("alt") || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 60);
  return el.tagName.toLowerCase() + (t ? ` "${t}"` : "");
}
type Device = "desktop" | "tablet" | "mobile";
type AiKey = { provider: string; label: string; model: string };

/**
 * The preview without a blank flash: a new version (a tool changed the page, another step was picked, or Reload) loads
 * hidden over the one on screen and replaces it once loaded, its scroll position already restored by the bridge script,
 * so the change appears in place. `frameRef` is the newest frame, whose bridge messages the builder listens to.
 */
/** A custom page before or after a change. */
function CompareFrame(props: { title: string; html: string; sandbox: string; className: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  return <EmbedFrame frameRef={ref} {...props} />;
}

/** A custom page's preview: `previewSrc` gives a full address only on the pages host, where it may have its own origin. */
function sandboxFor(src: string) {
  return /^https?:\/\//.test(src) ? { sandbox: PAGES_IFRAME_SANDBOX, allow: PAGES_IFRAME_ALLOW, allowFullScreen: true } : { sandbox: SITE_IFRAME_SANDBOX };
}

function PreviewFrame(props: { frameKey: string; src: string; label: string; sandboxed: boolean; width: string; selecting: boolean; frameRef: RefObject<HTMLIFrameElement | null> }) {
  const { frameKey, src, label, sandboxed, width, selecting, frameRef } = props;
  // In order: the frame on screen first, then the one loading (a newer change drops one still loading).
  const [layers, setLayers] = useState<{ key: string; src: string; label: string; sandboxed: boolean }[]>(() => [{ key: frameKey, src, label, sandboxed }]);
  useEffect(() => {
    setLayers((l) => (l.at(-1)?.key === frameKey ? l : [l[0]!, { key: frameKey, src, label, sandboxed }]));
    // The frame's address is fixed when it starts loading: only a new key loads it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameKey]);
  const loaded = (key: string) => setLayers((l) => (l.length > 1 && l.at(-1)!.key === key ? [l.at(-1)!] : l));
  return (
    <div className="relative h-full max-w-full" style={{ width }}>
      {layers.map((layer, i) => {
        const pending = i > 0;
        return (
          <iframe
            key={layer.key}
            ref={i === layers.length - 1 ? frameRef : undefined}
            src={layer.src}
            title={pending ? `Loading: ${layer.label}` : `Preview: ${layer.label}`}
            aria-hidden={pending || undefined}
            tabIndex={pending ? -1 : undefined}
            onLoad={() => loaded(layer.key)}
            {...(layer.sandboxed ? sandboxFor(layer.src) : {})}
            className={cn("absolute inset-0 h-full w-full rounded-xl border border-line bg-white shadow-sm", pending && "pointer-events-none opacity-0", selecting && !pending && "ring-2 ring-brand")}
          />
        );
      })}
    </div>
  );
}

/** Whether a build that stopped can go on without a new message: the person's last message was saved (the thread
 * doesn't end with the assistant's finished answer). */
function canResume(messages: Message[]) {
  const last = messages.at(-1);
  if (!last) return false;
  if (last.role !== "assistant") return true;
  return ((last.content as { toolCalls?: unknown[] }).toolCalls ?? []).length > 0;
}

const KIND_LABEL: Record<LaterRecord["kind"], string> = { funnel: "Funnel", website: "Website", page: "Page", form: "Form", calendar: "Calendar", product: "Product" };
const recordKey = (r: { kind: string; id: string }) => `${r.kind}:${r.id}`;

const DEVICE_WIDTH: Record<Device, string> = { desktop: "100%", tablet: "768px", mobile: "390px" };

const STARTERS = [
  "A masterclass funnel: opt-in page with a registration form that opens as a pop-up from every button, a thank-you page with a WhatsApp group link, a replay sales page for my ₹4,999 course, checkout, and a VIP-day upsell.",
  "A 3-step assessment page that scores how ready someone is, saves their answers to the contact, and sends high scorers to a booking page.",
  "A 5-page website for a dental clinic: home, services, about, reviews and contact, with an appointment form.",
];

const FOLLOW_UPS = ["Add a countdown timer to the top", "Make the design feel more premium", "Add a testimonials section", "Write it in Hindi too", "Publish it"];

/** Build with AI (docs/AI-BUILDER.md): the chat on the left, the live preview of the draft on the right. */
export function Builder({ subAccountId, initial, keys, agencyAi, firstPrompt }: { subAccountId: string; initial: BuildState; keys: AiKey[]; agencyAi: boolean; firstPrompt?: string }) {
  const sessionId = initial.session.id;
  const [state, setState] = useState(initial);
  const [messages, setMessages] = useState<Message[]>(initial.messages);
  const [live, setLive] = useState<{ text: string } | null>(null);
  const [tools, setTools] = useState<Record<string, ToolStatus>>(() => toolStatuses(initial.messages));
  const [busy, setBusy] = useState(false);
  const [statusLine, setStatusLine] = useState<string | null>(initial.session.lastError);
  // After an error or Stop, the build can pick up where it stopped when the person's message was saved.
  const [retry, setRetry] = useState(() => Boolean(initial.session.lastError) && !initial.session.running && canResume(initial.messages));
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [docs, setDocs] = useState<{ name: string; text: string }[]>([]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [viewKey, setViewKey] = useState<string | null>(initial.views[0]?.key ?? null);
  const [device, setDevice] = useState<Device>("desktop");
  const [reload, setReload] = useState(0);
  const [mobilePane, setMobilePane] = useState<"chat" | "preview">("chat");
  const [historyOpen, setHistoryOpen] = useState(false);
  // After a restore: the records made later, for the person to keep or delete (docs/AI-BUILDER.md "Restoring").
  const [later, setLater] = useState<{ version: number; label: string; records: LaterRecord[]; picked: Set<string> } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [compare, setCompare] = useState<{ kind: "html" | "page"; before: string | null; after: string | null; title: string } | null>(null);
  const [provider, setProvider] = useState(initial.session.provider ?? "");
  const abortRef = useRef<AbortController | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const scrollY = useRef<Record<string, number>>({});
  const continues = useRef(0);
  const endRef = useRef<HTMLDivElement | null>(null);
  const started = useRef(false);

  const view: BuildView | null = state.views.find((v) => v.key === viewKey) ?? state.views[0] ?? null;

  const refresh = useCallback(async () => {
    const res = await fetch(`/api/ai-build/${subAccountId}/${sessionId}`, { cache: "no-store" });
    if (!res.ok) return null;
    const next = (await res.json()) as BuildState;
    setState(next);
    return next;
  }, [subAccountId, sessionId]);

  // Keep the newest message in view. A block body: scrollIntoView returns a promise in current browsers, and an effect
  // that returns anything but a function makes React call it on the next change (the builder crashed after a reply).
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, live, tools]);

  // Messages from the preview's bridge script (lib/ai-builder/bridge.ts): only from our own iframe.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return;
      const d = e.data as { source?: string; type?: string; y?: number; label?: string; path?: string; html?: string };
      if (d?.source !== "asr-build") return;
      if (d.type === "ready" && selecting) frameRef.current.contentWindow?.postMessage({ source: "asr-build-parent", type: "select", on: true }, "*");
      if (d.type === "scroll" && view) scrollY.current[view.key] = d.y ?? 0;
      if (d.type === "selected" && view?.pageId) {
        setSelection({ pageId: view.pageId, pageTitle: view.label, label: d.label, path: d.path, html: d.html });
        setSelecting(false);
        setMobilePane("chat");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [selecting, view]);

  useEffect(() => {
    frameRef.current?.contentWindow?.postMessage({ source: "asr-build-parent", type: "select", on: selecting }, "*");
  }, [selecting]);

  // Select on a builder page: its preview is the app's own page (same origin, not sandboxed), so the builder outlines
  // and picks the block under the pointer itself; the block's node id goes with the next message (update_node).
  useEffect(() => {
    const frame = frameRef.current;
    if (!selecting || !frame || view?.kind !== "sections" || !view.pageId) return;
    const pageId = view.pageId;
    const pageTitle = view.label;
    let doc: Document | null = null;
    let box: HTMLDivElement | null = null;
    const show = (e: Event) => {
      const hit = treeNodeAt(e.target instanceof doc!.defaultView!.Element ? e.target : null);
      if (!hit) return void (box && (box.style.display = "none"));
      if (!box) {
        box = doc!.createElement("div");
        box.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #7c3aed;background:rgba(124,58,237,.08);border-radius:4px";
        doc!.documentElement.appendChild(box);
      }
      const r = hit.el.getBoundingClientRect();
      Object.assign(box.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    };
    const pick = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const hit = treeNodeAt(e.target instanceof doc!.defaultView!.Element ? e.target : null);
      if (!hit) return void toast.error("This page is made of sections: Select works on builder pages and custom HTML pages.");
      const picked = { pageId, pageTitle, label: elementLabel(hit.el), html: hit.el.outerHTML.slice(0, 6000), nodeId: hit.id };
      setSelection(picked);
      setSelecting(false);
      setMobilePane("chat");
      // The chip then names where the block sits, as the Layers panel does: "Opt-in › Section › Headline".
      void selectedNodePathAction(subAccountId, pageId, hit.id).then((res) => {
        if (!res.ok || !res.data?.length) return;
        const text = /"(.*)"$/.exec(picked.label)?.[1];
        const label = [pageTitle, ...res.data].join(" › ") + (text ? ` "${text.length > 30 ? `${text.slice(0, 29)}…` : text}"` : "");
        setSelection((s) => (s && s.pageId === pageId && s.nodeId === hit.id ? { ...s, label } : s));
      });
    };
    const stop = (e: Event) => e.preventDefault();
    const detach = () => {
      if (!doc) return;
      doc.removeEventListener("mouseover", show, true);
      doc.removeEventListener("click", pick, true);
      doc.removeEventListener("submit", stop, true);
      doc.documentElement.style.cursor = "";
      box?.remove();
      box = null;
      doc = null;
    };
    const attach = () => {
      detach();
      try {
        doc = frame.contentDocument;
      } catch {
        doc = null;
      }
      if (!doc?.documentElement) return;
      doc.addEventListener("mouseover", show, true);
      doc.addEventListener("click", pick, true);
      doc.addEventListener("submit", stop, true);
      doc.documentElement.style.cursor = "crosshair";
    };
    if (frame.contentDocument?.readyState === "complete") attach();
    frame.addEventListener("load", attach);
    return () => {
      frame.removeEventListener("load", attach);
      detach();
    };
  }, [selecting, view, reload, subAccountId]);

  /** Shows a page in the preview, reloading it (keeping where the person had scrolled). */
  const showPage = useCallback((pageId: string, views: BuildView[]) => {
    const v = views.find((x) => x.pageId === pageId);
    if (v) setViewKey(v.key);
    setReload((n) => n + 1);
  }, []);

  const send = useCallback(
    async (input: { text?: string; continue?: boolean }) => {
      if (busy && !input.continue) return;
      const docText = docs.map((d) => `\n\n[Attached document "${d.name}"]\n${d.text}`).join("");
      const body = input.continue ? { continue: true } : { text: (input.text ?? "") + docText, images, selection };
      const sent = { text: input.text ?? "", images, docs, selection };
      if (!input.continue) {
        const turn = (messages.at(-1)?.turn ?? 0) + 1;
        setMessages((m) => [
          ...m,
          {
            id: `local-${Date.now()}`,
            turn,
            role: "user",
            content: { text: input.text ?? "", images: images.map((url) => ({ url })), selection: selection ? { pageId: selection.pageId, label: selection.label } : null },
            createdAt: new Date().toISOString(),
          },
        ]);
        setText("");
        setImages([]);
        setDocs([]);
        setSelection(null);
        continues.current = 0;
      }
      setBusy(true);
      setStatusLine(null);
      setRetry(false);
      let failed = false;
      const controller = new AbortController();
      abortRef.current = controller;
      let stop: string | null = null;
      try {
        const res = await fetch(`/api/ai-build/${subAccountId}/${sessionId}/turn`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          const err = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(err?.error ?? "The build couldn't start. Try again.");
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let pending: Promise<unknown> | null = null;
        const turnNow = () => messages.at(-1)?.turn ?? 1;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let i: number;
          while ((i = buffer.indexOf("\n\n")) >= 0) {
            const chunk = buffer.slice(0, i);
            buffer = buffer.slice(i + 2);
            const line = chunk.split("\n").find((l) => l.startsWith("data: "));
            if (!line) continue;
            const ev = JSON.parse(line.slice(6)) as Record<string, unknown> & { type: string };
            if (ev.type === "text") setLive((l) => ({ text: (l?.text ?? "") + String(ev.delta ?? "") }));
            else if (ev.type === "assistant") {
              setLive(null);
              const content = { text: String(ev.text ?? ""), toolCalls: (ev.toolCalls as { id: string; name: string }[]) ?? [] };
              setMessages((m) => [...m, { id: `live-${Date.now()}-${m.length}`, turn: turnNow(), role: "assistant", content, createdAt: new Date().toISOString() }]);
            } else if (ev.type === "tool_start") setTools((t) => ({ ...t, [String(ev.id)]: { running: true } }));
            else if (ev.type === "tool_end") {
              const meta = (ev.meta as Record<string, unknown> | undefined) ?? null;
              setTools((t) => ({ ...t, [String(ev.id)]: { ok: Boolean(ev.ok), summary: String(ev.summary ?? ""), meta } }));
              // The preview follows what changed: refresh the page list, then show and reload that page.
              if (meta?.pageId || meta?.funnelId) {
                const pageId = typeof meta.pageId === "string" ? meta.pageId : null;
                pending = refresh().then((next) => {
                  if (next && pageId) showPage(pageId, next.views);
                  else setReload((n) => n + 1);
                });
              }
            } else if (ev.type === "status") setStatusLine(String(ev.message ?? ""));
            else if (ev.type === "version") void refresh();
            else if (ev.type === "done") stop = String(ev.stop ?? "done");
            else if (ev.type === "error") {
              failed = true;
              setStatusLine(String(ev.message ?? "Something went wrong."));
              toast.error(String(ev.message ?? "Something went wrong."));
            }
          }
        }
        await pending;
      } catch (error) {
        failed = true;
        if ((error as Error).name === "AbortError") setStatusLine("Stopped.");
        else {
          setStatusLine((error as Error).message);
          toast.error((error as Error).message);
        }
      } finally {
        setLive(null);
        setBusy(false);
        abortRef.current = null;
        const next = await refresh();
        if (next) (setMessages(next.messages), setTools(toolStatuses(next.messages)));
        if (failed && next) {
          // Saved: "Try again" goes on from there. Not saved (refused before it started): the message goes back into the
          // composer, so nothing typed is lost.
          const resumable = canResume(next.messages);
          setRetry(resumable);
          if (!resumable && !input.continue) {
            setText((t) => t || sent.text);
            setImages((i) => (i.length ? i : sent.images));
            setDocs((d) => (d.length ? d : sent.docs));
            setSelection((s) => s ?? sent.selection);
          }
        }
      }
      // A turn that ran out of time goes on by itself (a few times at most).
      if (stop === "time" && continues.current < 6) {
        continues.current++;
        void send({ continue: true });
      }
    },
    [busy, docs, images, selection, messages, subAccountId, sessionId, refresh, showPage],
  );

  // A build started with a prompt (from the start page) sends it once.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (firstPrompt) window.history.replaceState(null, "", window.location.pathname);
    if (firstPrompt && !initial.messages.length) void send({ text: firstPrompt });
    else if (initial.session.running) setStatusLine("Still working on the last message… reload in a moment.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopRun = () => abortRef.current?.abort();

  const restore = async (version: number, label: string) => {
    if (!window.confirm(`Put every page of this build back to ${label}? The current drafts are kept in each page's history, so this can be undone.`)) return;
    const res = await restoreBuildVersionAction(subAccountId, sessionId, version);
    if (!res.ok) return void toast.error(res.error);
    toast.success(`Restored ${label}.`);
    await refresh();
    setReload((n) => n + 1);
    // What the build made after that version stays unless the person deletes it; records in use start unticked.
    const made = await buildLaterRecordsAction(subAccountId, sessionId, version);
    if (!made.ok || !made.data.length) return;
    setHistoryOpen(false);
    setLater({ version, label, records: made.data, picked: new Set(made.data.filter((r) => !r.uses).map(recordKey)) });
  };

  const removeLater = async () => {
    if (!later) return;
    const chosen = later.records.filter((r) => later.picked.has(recordKey(r)));
    if (!chosen.length) return;
    const inUse = chosen.filter((r) => r.uses);
    const ask = inUse.length
      ? `Delete ${chosen.length === 1 ? "this" : `these ${chosen.length}`} for good? In use: ${inUse.map((r) => `${KIND_LABEL[r.kind]} "${r.name}" (${r.uses})`).join(", ")}. This can't be undone.`
      : `Delete ${chosen.length === 1 ? "this" : `these ${chosen.length}`} for good? This can't be undone.`;
    if (!window.confirm(ask)) return;
    setRemoving(true);
    const res = await removeBuildRecordsAction(
      subAccountId,
      sessionId,
      later.version,
      chosen.map((r) => ({ kind: r.kind, id: r.id })),
      inUse.length > 0,
    ).finally(() => setRemoving(false));
    if (!res.ok) return void toast.error(res.error);
    const { removed, kept } = res.data;
    if (removed.length) toast.success(`Deleted ${removed.map((r) => `${KIND_LABEL[r.kind]} "${r.name}"`).join(", ")}.`);
    if (kept.length) toast.error(`Not deleted: ${kept.map((r) => `${KIND_LABEL[r.kind]} "${r.name}": ${r.reason}`).join(" ")}`, { duration: 12_000 });
    setLater(null);
    await refresh();
  };

  const share = async () => {
    if (!view?.pageId || view.kind === "checkout" || view.kind === "link") return void toast.error("Pick a page to share.");
    const res = await shareBuildPreviewAction(subAccountId, view.pageId, view.kind);
    if (!res.ok) return void toast.error(res.error);
    await navigator.clipboard.writeText(res.data.url).catch(() => {});
    toast.success("Preview link copied. It works for 24 hours, for anyone with the link.");
  };

  const openCompare = async (from: number, to: number) => {
    if (!view?.pageId || (view.kind !== "html" && view.kind !== "sections")) return void toast.error("Compare works on pages: pick one in the preview.");
    const res = await compareBuildVersionAction(subAccountId, sessionId, from, to, view.pageId);
    if (!res.ok) return void toast.error(res.error);
    if (!res.data.after) return void toast.error(`"${view.label}" didn't change in that version.`);
    setCompare({ ...res.data, title: `${view.label}: v${from} → v${to}` });
  };

  const changeProvider = async (value: string) => {
    setProvider(value);
    const res = await setBuildProviderAction(subAccountId, sessionId, value || null);
    if (!res.ok) toast.error(res.error);
  };

  const versionsByTurn = useMemo(() => {
    const map = new Map<number, number[]>();
    for (const v of state.versions) map.set(v.turn, [...(map.get(v.turn) ?? []), v.version]);
    return map;
  }, [state.versions]);
  const lastIndexOfTurn = useMemo(() => {
    const map = new Map<number, number>();
    messages.forEach((m, i) => m.role !== "tool" && map.set(m.turn, i));
    return map;
  }, [messages]);

  const noAi = !keys.length && !agencyAi;
  const src = view?.src ? `${view.src}#asr-y=${scrollY.current[view.key] ?? 0}` : null;

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-surface-muted text-ink">
      {/* Top bar */}
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-3">
        <Link href={`/s/${subAccountId}/build`} className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-sm text-muted hover:bg-surface-muted hover:text-ink" aria-label="All builds">
          <ArrowLeft className="size-4" />
        </Link>
        <Sparkles className="size-4 text-brand" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{state.session.title}</p>
          {state.target ? (
            <p className="truncate text-xs text-muted">
              {state.target.kind === "funnel" ? "Funnel" : state.target.kind === "page" ? "Page" : "Website"}:{" "}
              {state.target.url ? (
                <Link href={state.target.url} className="underline-offset-2 hover:underline">
                  {state.target.name}
                </Link>
              ) : (
                state.target.name
              )}
            </p>
          ) : null}
        </div>
        <button type="button" onClick={() => setHistoryOpen(true)} className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs hover:bg-surface-muted">
          <History className="size-3.5" /> v{state.session.version}
        </button>
        {view?.editorUrl && view.kind !== "link" ? (
          <Link href={view.editorUrl} className="hidden items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted hover:bg-surface-muted hover:text-ink sm:inline-flex">
            <ExternalLink className="size-3.5" /> Open in editor
          </Link>
        ) : null}
        <button type="button" onClick={() => void share()} className="hidden items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted hover:bg-surface-muted hover:text-ink sm:inline-flex">
          <Share2 className="size-3.5" /> Share preview
        </button>
        <Button type="button" size="sm" disabled={busy || !state.views.length} onClick={() => void send({ text: "Publish it." })}>
          <Rocket /> Publish
        </Button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Chat */}
        <section className={cn("flex min-h-0 w-full flex-col border-r border-line bg-surface lg:flex lg:w-[450px] lg:shrink-0", mobilePane === "chat" ? "flex" : "hidden")} aria-label="Chat">
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {!messages.length && !busy ? (
              <div className="rounded-xl border border-dashed border-line p-4 text-sm text-muted">
                <p className="font-medium text-ink">What should we build?</p>
                <p className="mt-1">
                  Describe the funnel, website or page. The AI makes the pages, forms, calendars and products as drafts here, and you watch the preview on the right. Nothing goes live until you
                  publish.
                </p>
              </div>
            ) : null}
            {messages.map((m, i) => (
              <ChatItem
                key={m.id}
                m={m}
                tools={tools}
                actions={
                  !busy && lastIndexOfTurn.get(m.turn) === i && versionsByTurn.get(m.turn)?.length ? (
                    <TurnActions versions={versionsByTurn.get(m.turn)!} onUndo={(v) => void restore(v, v === 0 ? "before this build" : `v${v}`)} onCompare={(from, to) => void openCompare(from, to)} />
                  ) : null
                }
              />
            ))}
            {live ? <p className="whitespace-pre-wrap text-sm leading-relaxed">{live.text}</p> : null}
            {busy && !live ? (
              <p className="flex items-center gap-2 text-xs text-muted">
                <Loader2 className="size-3.5 animate-spin" /> Working…
              </p>
            ) : null}
            {statusLine ? (
              <p className="flex items-start gap-1.5 rounded-lg bg-warning/10 px-3 py-2 text-xs text-ink">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {statusLine}
                {!busy && (retry || /Paused/.test(statusLine)) ? (
                  <button type="button" className="ml-auto shrink-0 font-medium underline" onClick={() => void send({ continue: true })}>
                    {retry && statusLine !== "Stopped." ? "Try again" : "Continue"}
                  </button>
                ) : null}
              </p>
            ) : null}
            <div ref={endRef} />
          </div>

          {/* Composer */}
          <div className="border-t border-line p-3">
            {noAi ? (
              <p className="mb-2 rounded-lg bg-warning/10 px-3 py-2 text-xs">
                Add your AI key first in{" "}
                <Link className="underline" href={`/s/${subAccountId}/settings/ai`}>
                  Settings → AI
                </Link>
                . AI usage is billed to whoever owns the key.
              </p>
            ) : null}
            {!busy ? (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {(messages.length ? FOLLOW_UPS : STARTERS).map((s) => (
                  <button key={s} type="button" className="rounded-full border border-line px-2.5 py-1 text-left text-xs text-muted hover:bg-surface-muted" onClick={() => setText(s)}>
                    {s.length > 60 ? `${s.slice(0, 58)}…` : s}
                  </button>
                ))}
              </div>
            ) : null}
            {selection || images.length || docs.length ? (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {selection ? (
                  <Chip onRemove={() => setSelection(null)}>
                    <MousePointerClick className="size-3" /> {selection.label ?? "Selected element"}
                  </Chip>
                ) : null}
                {images.map((url) => (
                  <Chip key={url} onRemove={() => setImages((x) => x.filter((u) => u !== url))}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={url} alt="" className="size-4 rounded object-cover" /> Image
                  </Chip>
                ))}
                {docs.map((d) => (
                  <Chip key={d.name} onRemove={() => setDocs((x) => x.filter((y) => y.name !== d.name))}>
                    <FileText className="size-3" /> {d.name}
                  </Chip>
                ))}
              </div>
            ) : null}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (text.trim()) void send({ text: text.trim() });
              }}
            >
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                enterKeyHint="enter"
                onKeyDown={(e) => {
                  if (chatEnterSends(e)) {
                    e.preventDefault();
                    if (text.trim() && !busy) void send({ text: text.trim() });
                  }
                }}
                rows={3}
                maxLength={20_000}
                placeholder={selection ? "What should change in the selected element?" : messages.length ? "Ask for a change…" : "Describe what to build…"}
                className="w-full resize-none rounded-xl border border-line bg-surface p-3 text-sm focus:border-brand focus:outline-none"
                aria-label="Message"
              />
              <div className="mt-2 flex items-center gap-1.5">
                <MediaPicker kind="image" label="Image" onPick={(url) => setImages((x) => (x.includes(url) || x.length >= 4 ? x : [...x, url]))} />
                <DocButton subAccountId={subAccountId} onAdd={(d) => setDocs((x) => [...x.filter((y) => y.name !== d.name), d])} />
                <button
                  type="button"
                  onClick={() => {
                    if (view?.kind !== "html" && view?.kind !== "sections") return void toast.error("Select works on pages: pick one in the preview.");
                    setSelecting((s) => !s);
                    setMobilePane("preview");
                  }}
                  className={cn("inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs", selecting ? "bg-action text-on-action" : "text-muted hover:bg-surface-muted")}
                  aria-pressed={selecting}
                >
                  <MousePointerClick className="size-3.5" /> Select
                </button>
                {keys.length > 1 || (keys.length && agencyAi) ? (
                  <Select value={provider} onChange={(e) => void changeProvider(e.target.value)} className="ml-auto h-8 max-w-40 text-xs" aria-label="AI model">
                    <option value="">Default AI</option>
                    {keys.map((k) => (
                      <option key={k.provider} value={k.provider}>
                        {k.label} · {k.model}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <span className="ml-auto truncate text-xs text-subtle">{keys[0] ? `${keys[0].label} · ${keys[0].model}` : agencyAi ? "Your agency's AI" : ""}</span>
                )}
                {busy ? (
                  <Button type="button" size="sm" variant="secondary" onClick={stopRun}>
                    <Square /> Stop
                  </Button>
                ) : (
                  <Button type="submit" size="sm" disabled={!text.trim() || noAi}>
                    <Send /> Send
                  </Button>
                )}
              </div>
            </form>
          </div>
        </section>

        {/* Preview */}
        <section className={cn("min-h-0 flex-1 flex-col lg:flex", mobilePane === "preview" ? "flex" : "hidden")} aria-label="Preview">
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface px-3">
            {state.views.length ? (
              <Select value={view?.key ?? ""} onChange={(e) => (setViewKey(e.target.value), setSelecting(false))} className="h-8 max-w-64 text-xs" aria-label="Page">
                {state.views.map((v, i) => (
                  <option key={v.key} value={v.key}>
                    {state.target?.kind === "funnel" ? `${i + 1}. ` : ""}
                    {v.label}
                    {v.kind === "checkout" ? " (checkout)" : ""}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="text-xs text-muted">The preview shows each page as it's built.</span>
            )}
            <div className="ml-auto flex items-center gap-0.5">
              {(["desktop", "tablet", "mobile"] as Device[]).map((d) => {
                const Icon = d === "desktop" ? Laptop : d === "tablet" ? Tablet : Smartphone;
                return (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDevice(d)}
                    className={cn("rounded-md p-1.5", device === d ? "bg-surface-muted text-ink" : "text-muted hover:text-ink")}
                    aria-label={d}
                    aria-pressed={device === d}
                  >
                    <Icon className="size-4" />
                  </button>
                );
              })}
              <button type="button" onClick={() => setReload((n) => n + 1)} className="rounded-md p-1.5 text-muted hover:text-ink" aria-label="Reload preview">
                <RefreshCw className="size-4" />
              </button>
            </div>
          </div>
          <div className="flex min-h-0 flex-1 justify-center overflow-auto p-3">
            {src ? (
              <PreviewFrame
                frameKey={`${view!.key}-${reload}`}
                src={src}
                label={view!.label}
                sandboxed={view!.kind === "html"}
                width={DEVICE_WIDTH[device]}
                selecting={selecting}
                frameRef={frameRef}
              />
            ) : view?.kind === "link" && view.editorUrl ? (
              <p className="self-center text-sm text-muted">
                This step is an outside link:{" "}
                <a className="underline" href={view.editorUrl} target="_blank" rel="noreferrer">
                  {view.editorUrl}
                </a>
              </p>
            ) : view?.kind === "checkout" ? (
              <p className="self-center text-sm text-muted">The checkout shows once the funnel has a product.</p>
            ) : (
              <div className="self-center text-center text-sm text-muted">
                <Sparkles className="mx-auto mb-2 size-6 text-brand" />
                Pages appear here as they&apos;re built.
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Mobile: switch between chat and preview */}
      <div className="flex border-t border-line bg-surface lg:hidden">
        {(["chat", "preview"] as const).map((p) => (
          <button key={p} type="button" onClick={() => setMobilePane(p)} className={cn("flex-1 py-2.5 text-sm capitalize", mobilePane === p ? "font-semibold text-ink" : "text-muted")}>
            {p}
          </button>
        ))}
      </div>

      <Sheet
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        title="Versions"
        description="Each message that changed something saved a version. Restoring puts every page of this build back; what was made later stays unless you choose to delete it."
      >
        <ol className="space-y-2">
          {[...state.versions].reverse().map((v) => (
            <li key={v.version} className="rounded-lg border border-line p-3">
              <div className="flex items-center gap-2">
                <Badge tone={v.version === state.session.version ? "brand" : "neutral"}>v{v.version}</Badge>
                <span className="text-xs text-muted">{new Date(v.createdAt).toLocaleString()}</span>
                {v.version !== state.session.version ? (
                  <Button type="button" size="sm" variant="secondary" className="ml-auto" disabled={busy} onClick={() => void restore(v.version, `v${v.version}`)}>
                    Restore
                  </Button>
                ) : (
                  <span className="ml-auto text-xs text-muted">Current</span>
                )}
              </div>
              <p className="mt-1.5 text-sm">{v.summary}</p>
              <p className="mt-1 text-xs text-muted">{v.pages.map((p) => p.title).join(", ")}</p>
            </li>
          ))}
          {state.versions.length ? (
            <li className="rounded-lg border border-dashed border-line p-3">
              <div className="flex items-center gap-2">
                <Badge>v0</Badge>
                <span className="text-sm">Before this build</span>
                <Button type="button" size="sm" variant="secondary" className="ml-auto" disabled={busy} onClick={() => void restore(0, "before this build")}>
                  Restore
                </Button>
              </div>
            </li>
          ) : (
            <p className="text-sm text-muted">No versions yet.</p>
          )}
        </ol>
      </Sheet>

      <Dialog open={!!later} onOpenChange={(o) => !o && setLater(null)} title={later?.version ? `Made after ${later.label}` : "Made by this build"}>
        {later ? (
          <div className="space-y-3">
            <p className="text-sm text-muted">The build made these{later.version ? " after that version" : ""}. They stay unless you delete them. Ones already in use start unticked.</p>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {later.records.map((r) => {
                const key = recordKey(r);
                return (
                  <li key={key}>
                    <label className="flex items-center gap-2 px-3 py-2 text-sm">
                      <input
                        type="checkbox"
                        checked={later.picked.has(key)}
                        onChange={(e) =>
                          setLater((l) => {
                            if (!l) return l;
                            const picked = new Set(l.picked);
                            if (e.target.checked) picked.add(key);
                            else picked.delete(key);
                            return { ...l, picked };
                          })
                        }
                      />
                      <span className="min-w-0 flex-1 truncate">{`${KIND_LABEL[r.kind]} "${r.name}"`}</span>
                      {r.uses ? <Badge>{r.uses}</Badge> : null}
                    </label>
                  </li>
                );
              })}
            </ul>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setLater(null)}>
                Keep them
              </Button>
              <Button type="button" variant="danger" disabled={removing || !later.picked.size} onClick={() => void removeLater()}>
                {removing ? "Deleting…" : `Delete selected (${later.picked.size})`}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>

      <Dialog open={!!compare} onOpenChange={(o) => !o && setCompare(null)} title={compare?.title ?? "Compare"} extraWide>
        {compare ? (
          <div className="grid gap-3 md:grid-cols-2">
            {(["before", "after"] as const).map((k) => (
              <div key={k}>
                <p className="mb-1 text-xs font-medium text-muted">{k === "before" ? "Before" : "After"}</p>
                {compare[k] && compare.kind === "html" ? (
                  <CompareFrame title={k} html={compare[k]!} sandbox={SITE_IFRAME_SANDBOX} className="h-[65vh] w-full rounded-lg border border-line bg-white" />
                ) : compare[k] ? (
                  <iframe title={k} src={compare[k]!} className="h-[65vh] w-full rounded-lg border border-line bg-white" />
                ) : (
                  <p className="rounded-lg border border-dashed border-line p-6 text-sm text-muted">The page didn&apos;t exist yet.</p>
                )}
              </div>
            ))}
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}

function toolStatuses(messages: Message[]): Record<string, ToolStatus> {
  const out: Record<string, ToolStatus> = {};
  for (const m of messages) {
    if (m.role !== "tool") continue;
    for (const r of (m.content as Extract<PublicMessageContent, { results: unknown }>).results) out[r.id] = { ok: r.ok, summary: r.summary, meta: r.meta };
  }
  return out;
}

function ChatItem({ m, tools, actions }: { m: Message; tools: Record<string, ToolStatus>; actions: React.ReactNode }) {
  if (m.role === "tool") return null;
  if (m.role === "user") {
    const c = m.content as Extract<PublicMessageContent, { images: unknown }>;
    return (
      <div className="ml-8 rounded-2xl rounded-tr-sm bg-brand/10 px-3.5 py-2.5 text-sm">
        {c.selection ? (
          <p className="mb-1 inline-flex items-center gap-1 text-xs text-muted">
            <MousePointerClick className="size-3" /> {c.selection.label ?? "Selected element"}
          </p>
        ) : null}
        <p className="whitespace-pre-wrap">{c.text}</p>
        {c.images.length ? (
          <div className="mt-2 flex gap-1.5">
            {c.images.map((i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={i.url} src={i.url} alt="" className="size-12 rounded-lg object-cover" />
            ))}
          </div>
        ) : null}
      </div>
    );
  }
  const c = m.content as Extract<PublicMessageContent, { toolCalls: unknown }>;
  return (
    <div className="space-y-1.5">
      {c.text ? <p className="whitespace-pre-wrap text-sm leading-relaxed">{c.text}</p> : null}
      {c.toolCalls.map((t) => (
        <ToolCard key={t.id} name={t.name} status={tools[t.id]} />
      ))}
      {actions}
    </div>
  );
}

const LINKS: Record<string, (id: string) => string> = {
  pageId: (id) => `pages/${id}`,
  formId: (id) => `forms/${id}`,
  calendarId: (id) => `calendars/${id}`,
  funnelId: (id) => `funnels/${id}`,
  productId: () => "payments",
};

function ToolCard({ name, status }: { name: string; status?: ToolStatus }) {
  const running = !status || status.running;
  const meta = status?.meta ?? {};
  const link = Object.entries(LINKS).find(([k]) => typeof meta[k] === "string");
  const href = link ? `${typeof window === "undefined" ? "" : window.location.pathname.split("/build")[0]}/${link[1](String(meta[link[0]]))}` : null;
  return (
    <div className={cn("flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs", status && !running && !status.ok ? "border-danger/30 bg-danger/5" : "border-line bg-surface-muted/50")}>
      {running ? <Loader2 className="size-3.5 animate-spin text-muted" /> : status?.ok ? <Check className="size-3.5 text-success" /> : <X className="size-3.5 text-danger" />}
      <span className="min-w-0 flex-1 truncate">{status?.summary || name.replace(/_/g, " ")}</span>
      {href && status?.ok ? (
        <Link href={href} className="shrink-0 text-muted underline-offset-2 hover:text-ink hover:underline">
          Open
        </Link>
      ) : null}
    </div>
  );
}

function TurnActions({ versions, onUndo, onCompare }: { versions: number[]; onUndo: (v: number) => void; onCompare: (from: number, to: number) => void }) {
  const first = Math.min(...versions);
  const last = Math.max(...versions);
  return (
    <div className="flex gap-1 pt-0.5">
      <button type="button" className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-surface-muted hover:text-ink" onClick={() => onUndo(first - 1)}>
        <Undo2 className="size-3" /> Undo this change
      </button>
      <button type="button" className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-surface-muted hover:text-ink" onClick={() => onCompare(first - 1, last)}>
        <GitCompare className="size-3" /> Compare with previous
      </button>
      <span className="ml-auto self-center text-[11px] text-subtle">v{last}</span>
    </div>
  );
}

function Chip({ children, onRemove }: { children: React.ReactNode; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-muted px-2 py-0.5 text-xs">
      {children}
      <button type="button" onClick={onRemove} aria-label="Remove" className="text-muted hover:text-ink">
        <X className="size-3" />
      </button>
    </span>
  );
}

/** Documents (brief, copy, notes: text files or Word) go into the message as context; at most 20,000 characters. */
function DocButton({ subAccountId, onAdd }: { subAccountId: string; onAdd: (d: { name: string; text: string }) => void }) {
  const ref = useRef<HTMLInputElement | null>(null);
  const [reading, setReading] = useState(false);
  return (
    <>
      <input
        ref={ref}
        type="file"
        accept=".txt,.md,.csv,.html,.json,text/*,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        className="hidden"
        aria-label="Attach a document"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          // Word documents are read on the server (their text only); text files here.
          if (/\.docx$/i.test(file.name)) {
            if (file.size > 5 * 1024 * 1024) return void toast.error("That document is too big: attach one under 5 MB.");
            const form = new FormData();
            form.set("file", file);
            setReading(true);
            const res = await briefTextAction(subAccountId, form).finally(() => setReading(false));
            if (!res.ok) return void toast.error(res.error);
            if (res.data.truncated) toast.message("Only the first 20,000 characters of that document go with the message.");
            return onAdd({ name: res.data.name, text: res.data.text });
          }
          if (file.size > 400_000) return void toast.error("That file is too big: attach a text file under 400 KB.");
          const text = (await file.text()).slice(0, 20_000);
          onAdd({ name: file.name, text });
        }}
      />
      <button
        type="button"
        onClick={() => ref.current?.click()}
        className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-muted hover:bg-surface-muted"
        title="Attach a document: a brief, copy or notes (text or Word)"
        disabled={reading}
      >
        <FileText className="size-3.5" /> {reading ? "Reading…" : "Doc"}
      </button>
    </>
  );
}
