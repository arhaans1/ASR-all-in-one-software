"use client";

import { CHAT_ACCEPT, chatFileType, COMM_FILES_PER_MESSAGE, commMentionToken, findCommMentions, type CommPerson } from "@asr/core/comm-hub-client";
import { Loader2, Paperclip, SendHorizontal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Avatar, Button, cn } from "@/components/ui";
import { commTypingAction, postCommMessageAction, startChatUploadsAction } from "./actions";

/** Sends in flight, by draft (topic and thread), across composers: a box remounted by a topic switch can't send it twice. */
const inFlight = new Set<string>();

type Uploaded = { bucket: "media" | "library"; storage: "supabase" | "r2"; path: string; name: string; mime: string };

/** Sends each file straight to storage on its one-time address (the app's server never carries the bytes). */
async function upload(topicId: string, files: File[]): Promise<Uploaded[]> {
  const targets = await startChatUploadsAction(topicId, files.map((f) => ({ name: f.name, type: f.type, size: f.size })));
  if (!targets.ok) throw new Error(targets.error);
  return Promise.all(
    targets.data.map(async (t, i) => {
      const res = await fetch(t.url, { method: "PUT", headers: t.headers, body: files[i] });
      if (!res.ok) throw new Error(`${files[i]!.name} didn't upload. Please try again.`);
      return { bucket: t.bucket, storage: t.storage, path: t.path, name: t.name, mime: t.mime };
    }),
  );
}

/**
 * The message box (docs/COMM-HUB.md "Composer"): Enter sends, Shift+Enter adds a line, Ctrl/Cmd+Enter sends too; "@"
 * opens the people picker; files by the clip, drag and drop or paste. In a thread, "Also send to #Topic".
 */
export function Composer({
  topicId,
  topicName,
  people,
  me,
  parentId = null,
  placeholder,
  disabled,
  onSent,
  autoFocus,
}: {
  topicId: string;
  topicName: string;
  people: CommPerson[];
  me: string;
  parentId?: string | null;
  placeholder: string;
  disabled?: string | null;
  onSent: () => void;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [also, setAlso] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mention, setMention] = useState<{ query: string; start: number; index: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const lastTyping = useRef(0);
  const sending = useRef(false);
  const draftKey = `comm-draft:${topicId}:${parentId ?? ""}`;

  // Drafts survive switching topics and reloads (this browser only).
  useEffect(() => {
    setText(sessionStorage.getItem(draftKey) ?? "");
  }, [draftKey]);
  useEffect(() => {
    if (text) sessionStorage.setItem(draftKey, text);
    else sessionStorage.removeItem(draftKey);
  }, [text, draftKey]);
  // Grows with the text, up to about eight lines.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const candidates = mention
    ? people
        .filter((p) => p.current && p.id !== me && p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(mention.query.toLowerCase()) || p.name.toLowerCase().startsWith(mention.query.toLowerCase())))
        .slice(0, 6)
    : [];

  function addFiles(list: FileList | File[]) {
    const next = [...files];
    for (const f of Array.from(list)) {
      const t = chatFileType({ name: f.name, type: f.type, size: f.size });
      if ("problem" in t) {
        setError(t.problem);
        continue;
      }
      if (next.length >= COMM_FILES_PER_MESSAGE) {
        setError(`Up to ${COMM_FILES_PER_MESSAGE} files at a time.`);
        break;
      }
      next.push(f);
    }
    setFiles(next);
  }

  function track(value: string, caret: number) {
    setText(value);
    const before = value.slice(0, caret);
    const m = /(^|\s)@([\p{L}\p{N}._-]{0,30}(?: [\p{L}\p{N}._-]{0,30})?)$/u.exec(before);
    setMention(m ? { query: m[2] ?? "", start: caret - (m[2]?.length ?? 0) - 1, index: 0 } : null);
    if (value.trim() && Date.now() - lastTyping.current > 3_000) {
      lastTyping.current = Date.now();
      void commTypingAction(topicId);
    }
  }

  function pick(p: CommPerson) {
    if (!mention) return;
    const caret = area.current?.selectionStart ?? text.length;
    const token = `${commMentionToken(p.name)} `;
    const value = text.slice(0, mention.start) + token + text.slice(caret);
    setText(value);
    setMention(null);
    requestAnimationFrame(() => {
      const at = mention.start + token.length;
      area.current?.focus();
      area.current?.setSelectionRange(at, at);
    });
  }

  /**
   * One send at a time per box (Enter and a Send click, or Enter twice, are one message). The box empties at once (and
   * so does its saved draft, so a box remounted by a topic switch doesn't bring the text back); on an error what was
   * typed comes back, unless something new was typed meanwhile.
   */
  async function send() {
    if (sending.current || inFlight.has(draftKey) || disabled) return;
    const raw = text;
    const body = raw.trim();
    const sent = files;
    const alsoSent = !!parentId && also;
    if (!body && !sent.length) return;
    sending.current = true;
    inFlight.add(draftKey);
    setBusy(true);
    setError(null);
    setText("");
    setFiles([]);
    setAlso(false);
    setMention(null);
    sessionStorage.removeItem(draftKey);
    try {
      const uploaded = sent.length ? await upload(topicId, sent) : [];
      const res = await postCommMessageAction({ topicId, body, parentId, alsoInTopic: alsoSent, mentions: findCommMentions(body, people.filter((p) => p.id !== me)), files: uploaded });
      if (!res.ok) throw new Error(res.error);
      onSent();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't send. Please try again.");
      // Kept as the draft too, so it's back even when this box was replaced by a topic switch meanwhile.
      if (!sessionStorage.getItem(draftKey)) sessionStorage.setItem(draftKey, raw);
      setText((cur) => cur || raw);
      setFiles((cur) => (cur.length ? cur : sent));
      setAlso(alsoSent);
    } finally {
      sending.current = false;
      inFlight.delete(draftKey);
      setBusy(false);
      area.current?.focus();
    }
  }

  if (disabled) return <p className="border-t border-line px-4 py-3 text-sm text-muted">{disabled}</p>;

  return (
    <div
      className={cn("relative border-t border-line bg-surface px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-4", dragging && "ring-2 ring-brand ring-inset")}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      {candidates.length ? (
        <ul role="listbox" aria-label="Mention someone" className="absolute bottom-full left-3 z-20 mb-1 w-72 overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-lg">
          {candidates.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === mention?.index}>
              <button type="button" onMouseDown={(e) => (e.preventDefault(), pick(p))} className={cn("flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm", i === mention?.index ? "bg-surface-muted" : "hover:bg-surface-muted")}>
                <Avatar name={p.name} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-ink">{p.name}</span>
                  {p.label ? <span className="block truncate text-xs text-muted">{p.label}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {files.length ? (
        <ul className="mb-2 flex flex-wrap gap-1.5" aria-label="Files to send">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-surface-muted px-2 py-1 text-xs text-ink">
              <Paperclip className="size-3 shrink-0 text-muted" />
              <span className="max-w-48 truncate">{f.name}</span>
              <button type="button" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`} className="rounded p-0.5 text-muted hover:text-ink">
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-end gap-2">
        <button type="button" onClick={() => picker.current?.click()} className="mb-1 rounded-lg p-2 text-muted hover:bg-surface-muted hover:text-ink" aria-label="Attach files">
          <Paperclip className="size-4" />
        </button>
        <input ref={picker} type="file" multiple accept={CHAT_ACCEPT} className="hidden" onChange={(e) => (e.target.files ? addFiles(e.target.files) : null, (e.target.value = ""))} />
        <textarea
          ref={area}
          value={text}
          rows={1}
          autoFocus={autoFocus}
          placeholder={placeholder}
          aria-label={placeholder}
          maxLength={5000}
          onChange={(e) => track(e.target.value, e.target.selectionStart)}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              addFiles(e.clipboardData.files);
            }
          }}
          onKeyDown={(e) => {
            if (candidates.length && mention) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const n = candidates.length;
                setMention({ ...mention, index: (mention.index + (e.key === "ArrowDown" ? 1 : n - 1)) % n });
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                pick(candidates[mention.index] ?? candidates[0]!);
                return;
              }
              if (e.key === "Escape") {
                setMention(null);
                return;
              }
            }
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            // Enter and Ctrl/Cmd+Enter send; Shift+Enter is a new line.
            if (e.shiftKey && !(e.ctrlKey || e.metaKey)) return;
            e.preventDefault();
            void send();
          }}
          className="max-h-[200px] min-h-10 flex-1 resize-none rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink outline-none placeholder:text-subtle focus:border-brand focus:ring-2 focus:ring-brand/20"
        />
        <Button type="button" size="sm" onClick={() => void send()} disabled={busy || (!text.trim() && !files.length)} aria-label="Send" className="mb-0.5">
          {busy ? <Loader2 className="animate-spin" /> : <SendHorizontal />}
        </Button>
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-subtle">
        {parentId ? (
          <label className="inline-flex items-center gap-1.5 text-muted">
            <input type="checkbox" checked={also} onChange={(e) => setAlso(e.target.checked)} className="size-3.5 accent-[var(--color-brand)]" />
            Also send to #{topicName}
          </label>
        ) : (
          <span className="hidden sm:inline">Enter to send · Shift+Enter for a new line · @ to mention</span>
        )}
        {error ? <span role="alert" className="text-danger">{error}</span> : null}
      </div>
    </div>
  );
}
