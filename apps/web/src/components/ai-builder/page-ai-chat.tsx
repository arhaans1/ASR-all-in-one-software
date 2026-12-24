"use client";

import { Loader2, Send, Sparkles, Square, Undo2, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { Button, cn, Textarea } from "@/components/ui";
import { pageChatAction, pageChatHistoryAction, restoreBuildVersionAction } from "@/app/s/[subAccountId]/build/actions";
import { chatEnterSends } from "@/lib/chat-enter";
import { streamBuildTurn } from "@/lib/ai-builder/stream";

/** What "Ask AI" picked: a builder block (its node id) or an HTML page's element (its HTML). */
type Picked = { nodeId?: string; html?: string; label?: string };

/** `undo`: the version to go back to (the one before that message's changes); `undone` once it was. */
type Line = { key: string; role: "user" | "assistant" | "tool" | "error" | "undo"; text: string; undo?: number; undone?: boolean };

/**
 * The page editors' AI chat (docs/AI-BUILDER.md "In the page editor"): shown in the builder's AI panel (its
 * `#builder-ai-slot`, docs/HANDOVER-W1-BUILDER.md) or the HTML page editor's "Ask AI" panel (`#page-ai-slot`). Messages go to this page's Build with AI chat (the same sessions,
 * versions and tools, with the account's own AI key); "Ask AI" on a block (or an element picked in the HTML
 * editor) sends it with the next message.
 * After a change it fires `asr:page-changed`, so the builder shows the new draft; "Undo this change" puts the page back
 * to the version before that message (the build's own versions, as in Build with AI).
 */
export function PageAiChat({ subAccountId, pageId }: { subAccountId: string; pageId: string }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [live, setLive] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const loaded = useRef(false);

  // The slot is in the builder's AI panel or the HTML editor's (#page-ai-slot), which come and go with their panel.
  useEffect(() => {
    const find = () => setSlot(document.getElementById("builder-ai-slot") ?? document.getElementById("page-ai-slot"));
    find();
    const observer = new MutationObserver(find);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  // The page's chat so far, once, when the panel first shows: the next message goes on with it.
  useEffect(() => {
    if (!slot || loaded.current) return;
    loaded.current = true;
    void pageChatHistoryAction(subAccountId, pageId).then((res) => {
      if (!res.ok || !res.data.sessionId) return;
      setSessionId((id) => id ?? res.data.sessionId);
      const earlier: Line[] = res.data.lines.map((l, i) => ({ key: `h${i}`, role: l.role, text: l.text, undo: l.undo }));
      setLines((now) => [...earlier, ...now]);
    });
  }, [slot, subAccountId, pageId]);

  // "Ask AI" on a block in the builder's canvas, or an element picked in the HTML editor's preview (with its HTML).
  useEffect(() => {
    const onAsk = (e: Event) => {
      const d = (e as CustomEvent<{ pageId?: string } & Picked>).detail;
      if (d?.pageId === pageId && (d.nodeId || d.html)) setPicked({ nodeId: d.nodeId, html: d.html?.slice(0, 8000), label: d.label?.slice(0, 200) });
    };
    window.addEventListener("asr:page-ai", onAsk);
    return () => window.removeEventListener("asr:page-ai", onAsk);
  }, [pageId]);

  const add = (role: Line["role"], value: string, undo?: number) => setLines((l) => [...l, { key: `${Date.now()}-${l.length}`, role, text: value, undo }]);
  const changed = () => window.dispatchEvent(new CustomEvent("asr:page-changed", { detail: { pageId } }));

  const undo = async (line: Line) => {
    if (!sessionId || line.undo === undefined || busy) return;
    if (!window.confirm("Put this page back to how it was before this change? Changes made after it are undone too; the current draft stays in the page's history.")) return;
    setBusy(true);
    const res = await restoreBuildVersionAction(subAccountId, sessionId, line.undo);
    setBusy(false);
    if (!res.ok) return void toast.error(res.error);
    setLines((l) => l.map((x) => (x.key === line.key ? { ...x, undone: true } : x)));
    changed();
  };

  const send = async () => {
    const message = text.trim();
    if (busy || message.length < 2) return;
    // The editor can save what's typed there first (the HTML editor saves unsaved code), or stop the message.
    const waitFor: Promise<boolean>[] = [];
    window.dispatchEvent(new CustomEvent("asr:page-ai-send", { detail: { pageId, waitFor } }));
    if ((await Promise.all(waitFor)).includes(false)) return;
    // From the builder the page tree tools apply (docs/AI-BUILDER.md "In the page editor").
    const editor = slot?.id === "builder-ai-slot" ? "builder" : undefined;
    const selection = picked ? { pageId, nodeId: picked.nodeId, html: picked.html, label: picked.label ?? "the block picked with Ask AI" } : null;
    setBusy(true);
    setText("");
    setPicked(null);
    add("user", message);
    let touched = false;
    const versions: number[] = [];
    const controller = new AbortController();
    abort.current = controller;
    try {
      let id = sessionId;
      if (!id) {
        const res = await pageChatAction(subAccountId, pageId);
        if (!res.ok) throw new Error(res.error);
        id = res.data.id;
        setSessionId(id);
      }
      // A message that runs out of time goes on by itself (a few times at most).
      for (let round = 0; round < 6; round++) {
        let stop: string | null = null;
        await streamBuildTurn(
          subAccountId,
          id,
          round === 0 ? { text: message, selection, editor } : { continue: true, editor },
          (ev) => {
            if (ev.type === "text") setLive((l) => l + String(ev.delta ?? ""));
            else if (ev.type === "assistant") {
              setLive("");
              if (String(ev.text ?? "").trim()) add("assistant", String(ev.text));
            } else if (ev.type === "tool_end") {
              add(ev.ok ? "tool" : "error", String(ev.summary ?? ""));
              const meta = ev.meta as { pageId?: string } | undefined;
              if (ev.ok && meta?.pageId === pageId) touched = true;
            } else if (ev.type === "version" && typeof ev.version === "number") versions.push(ev.version);
            else if (ev.type === "done") stop = String(ev.stop ?? "done");
            else if (ev.type === "error") add("error", String(ev.message ?? "Something went wrong."));
          },
          controller.signal,
        );
        if (stop !== "time") break;
      }
    } catch (error) {
      if ((error as Error).name === "AbortError") add("error", "Stopped.");
      else {
        add("error", (error as Error).message);
        toast.error((error as Error).message);
      }
    } finally {
      setBusy(false);
      setLive("");
      abort.current = null;
      if (touched) {
        if (versions.length) add("undo", "", Math.min(...versions) - 1);
        changed();
      }
    }
  };

  if (!slot) return null;
  return createPortal(
    <section aria-label="AI chat" className="mt-4 space-y-2 border-t border-line pt-4">
      <div className="flex items-center gap-2">
        <Sparkles className="size-4 text-brand" />
        <h3 className="text-sm font-semibold">Chat with AI</h3>
        {sessionId ? (
          <Link href={`/s/${subAccountId}/build/${sessionId}`} className="ml-auto text-xs text-muted underline-offset-2 hover:underline">
            Open in Build with AI
          </Link>
        ) : null}
      </div>
      <p className="text-xs text-muted">Changes this page with your account&apos;s AI key. Nothing goes live until you publish.</p>
      {lines.length || live ? (
        <ol className="max-h-72 space-y-1.5 overflow-y-auto text-sm">
          {lines.map((l) =>
            l.role === "undo" ? (
              <li key={l.key}>
                {l.undone ? (
                  <span className="px-2 text-xs text-muted">Undone.</span>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void undo(l)}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-50"
                  >
                    <Undo2 className="size-3" /> Undo this change
                  </button>
                )}
              </li>
            ) : (
              <li
                key={l.key}
                className={cn("rounded-md px-2 py-1", l.role === "user" && "bg-brand/10", l.role === "tool" && "text-xs text-muted", l.role === "error" && "text-xs text-red-700 dark:text-red-300")}
              >
                {l.text}
              </li>
            ),
          )}
          {live ? <li className="px-2 py-1 text-muted">{live}</li> : null}
        </ol>
      ) : null}
      {picked ? (
        <p className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-xs">
          {picked.nodeId ? "Selected block" : `Selected: ${picked.label ?? "element"}`}
          <button type="button" aria-label="Clear the selection" onClick={() => setPicked(null)} className="text-muted hover:text-ink">
            <X className="size-3" />
          </button>
        </p>
      ) : null}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="space-y-2"
      >
        <label htmlFor="page-ai-chat" className="sr-only">
          Ask AI to change this page
        </label>
        <Textarea
          id="page-ai-chat"
          rows={3}
          maxLength={20_000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          enterKeyHint="enter"
          onKeyDown={(e) => {
            if (chatEnterSends(e)) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={picked ? "What should change in this part?" : "e.g. Add an FAQ before the last button"}
        />
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={busy || text.trim().length < 2}>
            {busy ? <Loader2 className="animate-spin" /> : <Send />} {busy ? "Working…" : "Send"}
          </Button>
          {busy ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => abort.current?.abort()}>
              <Square /> Stop
            </Button>
          ) : null}
        </div>
      </form>
    </section>,
    slot,
  );
}
