"use client";

import { parseChatFormat, type ChatMark } from "@asr/core/chat-format";
import { CHAT_ACCEPT, CHAT_TYPES_TEXT, chatFileType, COMM_FILES_PER_MESSAGE, commMentionToken, findCommMentions, commQuoteOf, type CommMessage, type CommPerson } from "@asr/core/comm-hub-client";
import { ALargeSmall, Paperclip, SendHorizontal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Avatar, Button, cn } from "@/components/ui";
import { chatEnterSends, isTouchDevice } from "@/lib/chat-enter";
import { insertSpoken } from "@/lib/voice-typing/insert-text";
import { EmojiButton } from "./emoji-button";
import { BOX_TOOL, FormatBar, markBox, markOfKey } from "./format-bar";
import { QuoteBlock, SIDES } from "./message-parts";
import { commTypingAction, postCommMessageAction, startChatUploadsAction } from "./actions";
import { useVoiceTypingBox, VoiceTypingBar, VoiceTypingButton } from "./voice-typing";

const MAX_TEXT = 5000;
const TOO_LONG = "That's as long as a message can be.";

/**
 * Sends in flight, by draft (topic and thread), across composers: each waits for the one before, so messages typed in
 * quick succession arrive in order, also when the box was remounted by a topic switch meanwhile.
 */
const queues = new Map<string, Promise<unknown>>();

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
 * The message box (docs/COMM-HUB.md "Composer"): Enter sends, Shift+Enter adds a line, Ctrl/Cmd+Enter sends too (on
 * phones and tablets Enter adds a line and the button sends: lib/chat-enter.ts); "@"
 * opens the people picker; files by the clip, drag and drop or paste; the microphone
 * types what's said (voice-typing.tsx); emojis; formatting under the box, or behind its own button on a phone (format-bar.tsx; typed as *bold*, _italic_,
 * __underline__ and ~strike~, and read when it's sent). In a thread, "Also send to #Topic".
 */
export function Composer({
  topicId,
  topicName,
  people,
  me,
  parentId = null,
  placeholder,
  disabled,
  onPending,
  onSent,
  onFailed,
  autoFocus,
  replyTo = null,
  onReplyTo,
}: {
  topicId: string;
  topicName: string;
  people: CommPerson[];
  me: string;
  parentId?: string | null;
  placeholder: string;
  disabled?: string | null;
  /** The "Sending…" copy, shown in the chat at once. */
  onPending: (message: CommMessage) => void;
  /** The saved message, in place of the copy. */
  onSent: (pendingId: string, saved: CommMessage) => void;
  /** Not sent: the copy goes (what was typed comes back into the box). */
  onFailed: (pendingId: string) => void;
  autoFocus?: boolean;
  /** The message being quoted (an inline reply), shown over the box. */
  replyTo?: CommMessage | null;
  /** Changes it: null once it's sent or taken off, the message again when the send failed. */
  onReplyTo?: (m: CommMessage | null) => void;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [also, setAlso] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mention, setMention] = useState<{ query: string; start: number; index: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  /** The formatting buttons on a phone, over the messages (on a computer they're always under the box). */
  const [tools, setTools] = useState(false);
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
  // Replying starts typing at once.
  const quoting = replyTo?.id;
  useEffect(() => {
    if (quoting) area.current?.focus();
  }, [quoting]);
  // Grows with the text, up to about eight lines.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    // Empty: one line, whatever the length of the hint in it.
    if (!text) return void (el.style.height = "");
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
    const m = /(^|[\s*_~])@([\p{L}\p{N}._-]{0,30}(?: [\p{L}\p{N}._-]{0,30})?)$/u.exec(before);
    setMention(m ? { query: m[2] ?? "", start: caret - (m[2]?.length ?? 0) - 1, index: 0 } : null);
    if (value.trim() && Date.now() - lastTyping.current > 3_000) {
      lastTyping.current = Date.now();
      void commTypingAction(topicId);
    }
  }

  /** Voice typing's words go in at the cursor, to read over and send like anything typed. */
  function insertVoice(spoken: string) {
    const el = area.current;
    const { value, caret, cut } = insertSpoken(text, el?.selectionStart ?? text.length, el?.selectionEnd ?? text.length, spoken, MAX_TEXT);
    track(value, caret);
    setError(cut ? "That's as long as a message can be, so the end of what you said was left off." : null);
    requestAnimationFrame(() => {
      // Not on phones: the keyboard would jump up over the text that's to be read.
      if (!isTouchDevice()) el?.focus();
      el?.setSelectionRange(caret, caret);
    });
  }
  function insertEmoji(emoji: string) {
    const el = area.current;
    // What's in the box now: a second emoji can come before this page has drawn the first.
    const typed = el?.value ?? text;
    const [from, to] = [el?.selectionStart ?? typed.length, el?.selectionEnd ?? typed.length];
    const value = typed.slice(0, from) + emoji + typed.slice(to);
    if (value.length > MAX_TEXT) return setError(TOO_LONG);
    const caret = from + emoji.length;
    track(value, caret);
    if (el) {
      el.value = value;
      el.setSelectionRange(caret, caret);
    }
  }
  const mark = (k: ChatMark) => setError(markBox(area.current, k, MAX_TEXT, track) ? null : TOO_LONG);
  const voice = useVoiceTypingBox(me, insertVoice);
  const talking = voice.state.phase !== "idle";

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
   * The box empties at once (and so does its saved draft, so a box remounted by a topic switch doesn't bring the text
   * back) and the message shows in the chat straight away as "Sending…"; files upload meanwhile. Sends go one after
   * another per box (Enter and a Send click, or Enter twice, are one message: the second finds the box empty). On an
   * error the copy goes and what was typed comes back, unless something new was typed meanwhile.
   */
  function send() {
    if (sending.current || disabled || talking) return;
    const raw = text;
    // Shown as the server will save it: plain text, and where it's formatted.
    const { body, format } = parseChatFormat(raw.trim());
    const sent = files;
    const alsoSent = !!parentId && also;
    const quoted = replyTo;
    if (!body && !sent.length) return;
    // Until the emptied box has rendered (a second Enter in the same moment still sees the old text).
    sending.current = true;
    setTimeout(() => (sending.current = false), 0);
    setError(null);
    voice.cancel();
    setText("");
    setFiles([]);
    setAlso(false);
    setMention(null);
    if (quoted) onReplyTo?.(null);
    sessionStorage.removeItem(draftKey);
    const mentions = findCommMentions(body, people.filter((p) => p.id !== me));
    const pendingId = `pending-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    onPending({
      id: pendingId, topicId, parentId, kind: "user", body, format, authorId: me, authorName: people.find((p) => p.id === me)?.name ?? "You",
      createdAt: now, placedAt: now, readBefore: [], replyTo: quoted ? commQuoteOf(quoted) : null, editedAt: null, deleted: false, alsoInTopic: alsoSent, mentions, systemEvent: null, movedFromName: null,
      replyCount: 0, lastReplyAt: null, replyAuthors: [], files: [], reactions: [], pending: true, pendingFiles: sent.length,
    });
    const uploading = sent.length ? upload(topicId, sent) : Promise.resolve([]);
    uploading.catch(() => undefined); // handled in the queue below
    const job = (queues.get(draftKey) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const res = await postCommMessageAction({ topicId, body: raw.trim(), parentId, alsoInTopic: alsoSent, mentions, files: await uploading, replyToId: quoted?.id ?? null });
        if (!res.ok) throw new Error(res.error);
        onSent(pendingId, res.data);
      })
      .catch((e: unknown) => {
        onFailed(pendingId);
        setError(e instanceof Error ? e.message : "That didn't send. Please try again.");
        // Kept as the draft too, so it's back even when this box was replaced by a topic switch meanwhile.
        if (!sessionStorage.getItem(draftKey)) sessionStorage.setItem(draftKey, raw);
        setText((cur) => cur || raw);
        setFiles((cur) => (cur.length ? cur : sent));
        setAlso(alsoSent);
        if (quoted) onReplyTo?.(quoted);
      });
    queues.set(draftKey, job);
    void job.finally(() => {
      if (queues.get(draftKey) === job) queues.delete(draftKey);
    });
    area.current?.focus();
  }

  if (disabled) return <p className="border-t border-line px-4 py-3 text-sm text-muted">{disabled}</p>;

  return (
    <div
      data-chat-composer=""
      className={cn("shrink-0 bg-chat pt-1 pb-[max(0.5rem,env(safe-area-inset-bottom))]", parentId ? "px-2 sm:px-4" : SIDES, dragging && "ring-2 ring-brand ring-inset")}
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
      onKeyDownCapture={voice.onKeyDown}
    >
      <div className="relative">
      {candidates.length ? (
        <ul role="listbox" aria-label="Mention someone" className="absolute bottom-full left-0 z-20 mb-2 w-72 max-w-full overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-lg">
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
      {replyTo ? (
        <div className="mb-1.5 flex items-start gap-1 rounded-2xl bg-bubble-other p-1.5 shadow-xs" data-comm-replying={replyTo.id}>
          <div className="min-w-0 flex-1"><QuoteBlock quote={commQuoteOf(replyTo)} me={me} /></div>
          <button type="button" onClick={() => onReplyTo?.(null)} aria-label="Cancel reply" className={BOX_TOOL}><X className="size-4" /></button>
        </div>
      ) : null}
      {files.length ? (
        <ul className="mb-2 flex flex-wrap gap-1.5" aria-label="Files to send">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-bubble-other px-2.5 py-1 text-xs text-ink shadow-xs">
              <Paperclip className="size-3 shrink-0 text-muted" />
              <span className="max-w-48 truncate">{f.name}</span>
              <button type="button" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`} className="rounded p-0.5 text-muted hover:text-ink">
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {tools && !talking ? (
        <div className="absolute right-0 bottom-full z-10 mb-2 rounded-xl border border-line bg-surface p-0.5 shadow-lg lg:hidden" data-format-strip><FormatBar area={area} onMark={mark} /></div>
      ) : null}
      <div className="flex items-end gap-1.5">
        <input ref={picker} type="file" multiple accept={CHAT_ACCEPT} className="hidden" onChange={(e) => (e.target.files ? addFiles(e.target.files) : null, (e.target.value = ""))} />
        {/* One rounded box: files, the text, emojis, the microphone. Every part keeps its size while typing and recording. */}
        <div className={cn("flex min-w-0 flex-1 items-end rounded-[22px] border border-line bg-bubble-other shadow-xs has-[textarea:focus]:border-chat-accent has-[textarea:focus]:ring-2 has-[textarea:focus]:ring-chat-accent/20", talking && "border-chat-accent")} data-message-box>
        <div className="relative flex min-w-0 flex-1 items-end">
          <button type="button" onClick={() => picker.current?.click()} disabled={talking} className={cn(BOX_TOOL, "mb-[3px] ml-[3px]")} aria-label="Attach files" title={`Attach ${CHAT_TYPES_TEXT}. Up to 25 MB each (images 15 MB), ${COMM_FILES_PER_MESSAGE} at a time.`}>
            <Paperclip className="size-5" />
          </button>
          <textarea
            ref={area}
            readOnly={talking}
            value={text}
            rows={1}
            autoFocus={autoFocus}
            placeholder={placeholder}
            aria-label={placeholder}
            maxLength={MAX_TEXT}
            enterKeyHint="enter"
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
              const k = markOfKey(e);
              if (k) {
                e.preventDefault();
                return mark(k);
              }
              if (e.key === "Escape" && replyTo) return onReplyTo?.(null);
              if (!chatEnterSends(e)) return;
              e.preventDefault();
              send();
            }}
            // Under the recording bar it keeps the focus (Enter, Escape). The hint stays on one line.
            className={cn("max-h-[200px] min-h-10 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-2 text-sm leading-6 text-ink outline-none! placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap placeholder:text-muted", talking && "opacity-0")}
          />
          <button type="button" onClick={() => setTools(!tools)} onMouseDown={(e) => (area.current === document.activeElement ? e.preventDefault() : null)} disabled={talking} aria-expanded={tools} className={cn(BOX_TOOL, "mb-[3px] max-[359px]:hidden lg:hidden", tools && "bg-ink/10 text-ink")} aria-label="Formatting" title="Bold, italic, underline, strikethrough">
            <ALargeSmall className="size-5" />
          </button>
          <div className="mb-[3px] shrink-0"><EmojiButton person={me} area={area} disabled={talking} onPick={insertEmoji} onProblem={setError} /></div>
          <VoiceTypingBar voice={voice} />
        </div>
        <VoiceTypingButton voice={voice} />
        </div>
        <Button type="button" onClick={send} disabled={(!text.trim() && !files.length) || talking} aria-label="Send" className="size-[42px] rounded-full p-0">
          <SendHorizontal />
        </Button>
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 text-xs text-bubble-meta ">
        <div className="hidden lg:block"><FormatBar area={area} disabled={talking} onMark={mark} /></div>
        {parentId ? (
          <label className="inline-flex min-h-6 items-center gap-1.5">
            <input type="checkbox" checked={also} onChange={(e) => setAlso(e.target.checked)} className="size-3.5 accent-[var(--color-brand)]" />
            Also send to #{topicName}
          </label>
        ) : (
          <span className="hidden lg:pointer-fine:inline">Enter to send · Shift+Enter for a new line · @ to mention</span>
        )}
        {voice.problem ?? error ? <span role="alert" className="text-danger">{voice.problem ?? error}</span> : null}
      </div>
      </div>
    </div>
  );
}
