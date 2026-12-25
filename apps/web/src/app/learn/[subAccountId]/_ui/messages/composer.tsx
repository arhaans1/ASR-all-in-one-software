"use client";

import type { ThreadMessage } from "@asr/core/member-messages-view";
import { FileText, ImageIcon, Loader2, Mic, Paperclip, Pencil, Reply, SendHorizontal, Smile, Square, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { chatEnterSends } from "@/lib/chat-enter";
import { startUploadsAction } from "../../messages/actions";
import { duration, fileSize, iconBtn } from "./bits";

export type SentUpload = { path: string; name: string; kind: "image" | "file" | "voice"; durationMs?: number | null };
type Picked = { id: string; file: File; voice?: boolean; durationMs?: number; preview?: string };

const ACCEPT_FILES = ".pdf,.docx,.xlsx,.pptx,.mp3,.m4a,.aac,.ogg,.opus,.wav,.webm,application/pdf,audio/*";
const ACCEPT_IMAGES = "image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,image/avif";
const EMOJI = "😀 😂 🥹 😊 😍 🤩 😎 🤔 😅 😢 😭 😡 👍 👎 👏 🙌 🙏 💪 🤝 👋 ❤️ 🔥 ✨ 🎉 💯 ✅ ❌ ⭐ 🚀 💡 📌 📚 🎯 ☕ 🌸 🙂 😉 😴 🤗 👀".split(" ");
const MAX_VOICE_MS = 5 * 60 * 1000;

/**
 * Uploads picked files straight to storage (one-time addresses from the server, in the member's own folder) and
 * returns what to send; the server reads each back and checks it when the message is sent.
 */
export async function uploadPicked(sub: string, picked: { file: File; voice?: boolean; durationMs?: number }[]): Promise<SentUpload[]> {
  const started = await startUploadsAction(
    sub,
    picked.map((p) => ({ name: p.file.name, type: p.file.type, size: p.file.size, voice: p.voice })),
  );
  if (!started.ok) throw new Error(started.error);
  return Promise.all(
    started.data.map(async (u, i) => {
      const p = picked[i]!;
      const res = await fetch(u.url, { method: "PUT", headers: { "content-type": u.contentType, "x-upsert": "false" }, body: p.file });
      if (!res.ok) throw new Error(`"${p.file.name}" didn't upload. Please try again.`);
      return { path: u.path, name: p.file.name, kind: u.kind, durationMs: p.durationMs ?? null };
    }),
  );
}

/**
 * The message box (docs/COMMUNITY.md "Messages"): text, emoji, photos, files and a voice note; Enter sends on a
 * computer (Shift+Enter for a new line), the send button on a phone. Shows what's being replied to or edited.
 */
export function Composer({
  sub,
  placeholder,
  onSend,
  onTyping,
  reply,
  replyName,
  onCancelReply,
  editing,
  onCancelEdit,
  onSaveEdit,
  autoFocus = false,
}: {
  sub: string;
  placeholder: string;
  onSend: (input: { body: string; uploads: SentUpload[] }) => Promise<boolean>;
  onTyping?: () => void;
  reply?: ThreadMessage | null;
  replyName?: string;
  onCancelReply?: () => void;
  editing?: ThreadMessage | null;
  onCancelEdit?: () => void;
  onSaveEdit?: (body: string) => Promise<boolean>;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Picked[]>([]);
  const [busy, setBusy] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const [recording, setRecording] = useState<{ started: number; recorder: MediaRecorder } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const cancelVoice = useRef(false);
  const [canRecord, setCanRecord] = useState(false);
  useEffect(() => setCanRecord("MediaRecorder" in window && !!navigator.mediaDevices?.getUserMedia), []);

  useEffect(() => {
    if (editing) {
      setText(editing.body ?? "");
      requestAnimationFrame(() => box.current?.focus());
    }
  }, [editing]);
  useEffect(() => {
    if (reply) box.current?.focus();
  }, [reply]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    // Empty, it stays one line (a long placeholder would wrap and grow it on a phone).
    if (text) el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);
  useEffect(() => () => picked.forEach((p) => p.preview && URL.revokeObjectURL(p.preview)), [picked]);
  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => {
      const ms = Date.now() - recording.started;
      setElapsed(ms);
      if (ms >= MAX_VOICE_MS && recording.recorder.state === "recording") recording.recorder.stop();
    }, 250);
    return () => clearInterval(t);
  }, [recording]);

  const add = (files: FileList | null) => {
    if (!files?.length) return;
    const next = [...files].map((file) => ({ id: crypto.randomUUID(), file, preview: file.type.startsWith("image/") && !/hei[cf]/.test(file.type) ? URL.createObjectURL(file) : undefined }));
    setPicked((cur) => [...cur, ...next].slice(0, 10));
  };

  const insert = (e: string) => {
    const el = box.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    setText(text.slice(0, start) + e + text.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + e.length, start + e.length);
    });
  };

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    const body = text.trim();
    if (editing) {
      if (!body || !onSaveEdit) return;
      setBusy(true);
      try {
        if (await onSaveEdit(body)) setText("");
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!body && !picked.length) return;
    setBusy(true);
    try {
      const uploads = picked.length ? await uploadPicked(sub, picked) : [];
      if (await onSend({ body, uploads })) {
        setText("");
        setPicked([]);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't send. Please try again.");
    } finally {
      setBusy(false);
      box.current?.focus();
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Escape") {
      if (editing) onCancelEdit?.();
      else if (reply) onCancelReply?.();
      return;
    }
    // Phones: Enter is a new line; the send button sends.
    if (!chatEnterSends(e)) return;
    e.preventDefault();
    void submit();
  }

  async function record() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported(t));
      const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      const chunks: Blob[] = [];
      const started = Date.now();
      cancelVoice.current = false;
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(null);
        setElapsed(0);
        if (cancelVoice.current || !chunks.length) return;
        const mime = recorder.mimeType || type || "audio/webm";
        const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
        const file = new File(chunks, `Voice message.${ext}`, { type: mime.split(";")[0] });
        setPicked((cur) => [...cur, { id: crypto.randomUUID(), file, voice: true, durationMs: Math.min(MAX_VOICE_MS, Date.now() - started) }].slice(0, 10));
      };
      recorder.start(1000);
      setRecording({ started, recorder });
    } catch {
      toast.error("Allow the microphone to record a voice message.");
    }
  }
  const stopRecording = (cancel: boolean) => {
    cancelVoice.current = cancel;
    if (recording?.recorder.state === "recording") recording.recorder.stop();
  };

  const can = editing ? !!text.trim() : !!text.trim() || picked.length > 0;
  return (
    <form onSubmit={submit} data-composer className="border-t border-[var(--border)] bg-[var(--surface)] px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-3 lg:pb-3">
      {reply || editing ? (
        <div className="mb-2 flex items-center gap-2 rounded-[var(--radius-control,12px)] bg-[var(--surface-alt)] py-1.5 pr-1 pl-3 text-sm">
          {editing ? <Pencil className="size-4 shrink-0 text-[var(--primary-ink)]" aria-hidden="true" /> : <Reply className="size-4 shrink-0 text-[var(--primary-ink)]" aria-hidden="true" />}
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-semibold text-[var(--primary-ink)]">{editing ? "Editing message" : `Replying to ${reply!.mine ? "yourself" : (replyName ?? "message")}`}</p>
            <p className="truncate text-[var(--muted)]">{(editing ?? reply)!.body || (editing ?? reply)!.files[0]?.name || "Attachment"}</p>
          </div>
          <button type="button" onClick={() => (editing ? (setText(""), onCancelEdit?.()) : onCancelReply?.())} aria-label={editing ? "Cancel editing" : "Cancel reply"} className={iconBtn}>
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {picked.length ? (
        <ul aria-label="Attachments" className="mb-2 flex gap-2 overflow-x-auto pb-1">
          {picked.map((p) => (
            <li key={p.id} data-picked={p.file.name} className="relative flex h-16 shrink-0 items-center gap-2 rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--bg)] pr-9 pl-1.5">
              {p.preview ? (
                // eslint-disable-next-line @next/next/no-img-element -- a local preview of the picked photo
                <img src={p.preview} alt="" className="size-12 rounded-lg object-cover" />
              ) : p.voice ? (
                <Mic className="mx-1.5 size-5 text-[var(--primary-ink)]" aria-hidden="true" />
              ) : (
                <FileText className="mx-1.5 size-5 text-[var(--primary-ink)]" aria-hidden="true" />
              )}
              <span className="max-w-[10rem] text-[13px]">
                <span className="block truncate font-medium">{p.voice ? "Voice message" : p.file.name}</span>
                <span className="text-[var(--muted)]">{p.voice ? duration(p.durationMs) : fileSize(p.file.size)}</span>
              </span>
              <button type="button" onClick={() => setPicked((cur) => cur.filter((x) => x.id !== p.id))} aria-label={`Remove ${p.file.name}`} className="absolute top-1/2 right-0.5 flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-[var(--muted)] hover:text-[var(--text)]">
                <X className="size-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {recording ? (
        <div className="flex min-h-11 items-center gap-3 px-2" role="status">
          <span className="size-2.5 animate-pulse rounded-full bg-[var(--danger)] motion-reduce:animate-none" aria-hidden="true" />
          <span className="flex-1 text-sm tabular-nums">Recording {duration(elapsed)} / 5:00</span>
          <button type="button" onClick={() => stopRecording(true)} aria-label="Discard recording" className={iconBtn}>
            <Trash2 className="size-5" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => stopRecording(false)} aria-label="Stop recording" className={`${iconBtn} bg-[var(--primary)] text-[var(--primary-fg)] hover:bg-[var(--primary)] hover:text-[var(--primary-fg)]`}>
            <Square className="size-4" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="flex items-end gap-1">
          {!editing ? (
            <div className="relative flex shrink-0 items-center">
              <button type="button" onClick={() => setEmoji((v) => !v)} aria-label="Emoji" aria-expanded={emoji} className={iconBtn}>
                <Smile className="size-5" aria-hidden="true" />
              </button>
              {emoji ? (
                <div role="dialog" aria-label="Emoji" className="absolute bottom-12 left-0 z-20 grid w-72 grid-cols-8 gap-0.5 rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] p-2 shadow-lg">
                  {EMOJI.map((e) => (
                    <button
                      key={e}
                      type="button"
                      onClick={() => {
                        insert(e);
                        setEmoji(false);
                      }}
                      className="flex size-8 items-center justify-center rounded-lg text-xl hover:bg-[var(--surface-alt)]"
                      aria-label={e}
                    >
                      {e}
                    </button>
                  ))}
                </div>
              ) : null}
              <button type="button" onClick={() => imageInput.current?.click()} aria-label="Add a photo" className={`${iconBtn} hidden sm:inline-flex`}>
                <ImageIcon className="size-5" aria-hidden="true" />
              </button>
              <button type="button" onClick={() => fileInput.current?.click()} aria-label="Attach a file" className={iconBtn}>
                <Paperclip className="size-5" aria-hidden="true" />
              </button>
              <input ref={imageInput} type="file" accept={ACCEPT_IMAGES} multiple hidden onChange={(e) => (add(e.target.files), (e.target.value = ""))} />
              <input ref={fileInput} type="file" accept={`${ACCEPT_IMAGES},${ACCEPT_FILES}`} multiple hidden data-message-file-input onChange={(e) => (add(e.target.files), (e.target.value = ""))} />
            </div>
          ) : null}
          <label className="min-w-0 flex-1">
            <span className="sr-only">Message</span>
            <textarea
              ref={box}
              value={text}
              rows={1}
              maxLength={2000}
              autoFocus={autoFocus}
              placeholder={placeholder}
              onChange={(e) => {
                setText(e.target.value);
                if (e.target.value) onTyping?.();
              }}
              enterKeyHint="enter"
              onKeyDown={onKey}
              className="block max-h-40 min-h-11 w-full resize-none rounded-[1.375rem] border border-[var(--border)] bg-[var(--bg)] px-4 py-2.5 text-base leading-normal text-[var(--text)] outline-none placeholder:truncate placeholder:text-[var(--muted)] focus:border-[var(--primary)] lg:text-[15px]"
            />
          </label>
          {!editing && canRecord && !can ? (
            <button type="button" onClick={record} aria-label="Record a voice message" className={iconBtn}>
              <Mic className="size-5" aria-hidden="true" />
            </button>
          ) : (
            <button type="submit" disabled={!can || busy} aria-label={editing ? "Save" : "Send"} data-send className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--primary)] text-[var(--primary-fg)] transition-opacity duration-150 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] disabled:opacity-40 motion-reduce:transition-none">
              {busy ? <Loader2 className="size-5 animate-spin" aria-hidden="true" /> : <SendHorizontal className="size-5" aria-hidden="true" />}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
