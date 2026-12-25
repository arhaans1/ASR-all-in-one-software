"use client";

import type { FeedChannel, PostTag } from "@asr/core";
import { BarChart3, FileText, ImagePlus, Loader2, Paperclip, Smile, Tag, Video, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { discardUploadsAction, richPostAction, startPostFilesAction, uploadPostImageAction } from "./actions";
import { MentionTextarea } from "./mention-textarea";

/**
 * The post box (docs/COMMUNITY.md "Rich posts"): title, text with @mentions, channel, tags, and a toolbar for up to 10
 * images, a video link, up to 5 files (PDF, Word, Excel, PowerPoint), a poll and emoji. What's typed is kept in this
 * browser per channel until it's posted. Images are shrunk here and sent one at a time; files go straight to storage
 * through one-time addresses and are checked by their bytes when posting.
 */

const MAX_IMAGES = 10;
const MAX_FILES = 5;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const EMOJI = ["😀", "😂", "😍", "🥳", "🙏", "👍", "👏", "🔥", "💡", "🎉", "❤️", "🙌", "💪", "✅", "🤔", "😢"];
const DOC = /\.(pdf|docx|xlsx|pptx)$/i;

type Img = { id: string; file: File; preview: string };
type Doc = { id: string; file: File };
type Draft = { title: string; body: string; tags: string[]; poll?: { on: boolean; options: string[]; multiple: boolean; closesAt: string } };

const draftKey = (sub: string, communityId: string, channelId: string) => `asr-draft:${sub}:${communityId}:${channelId}`;
const uid = () => Math.random().toString(36).slice(2);

async function shrink(file: File): Promise<File> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const blob = (await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", 0.82))) ?? (await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85)));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "image"}.${blob.type === "image/webp" ? "webp" : "jpg"}`, { type: blob.type });
  } catch {
    return file; // the server checks and re-encodes it anyway
  }
}

export function Composer({
  sub,
  communityId,
  channels,
  defaultChannel,
  tags,
  memberPolls,
  avatar,
  open: openInitially = false,
}: {
  sub: string;
  communityId: string;
  /** Channels this member may post in. */
  channels: FeedChannel[];
  defaultChannel: string;
  tags: PostTag[];
  memberPolls: boolean;
  avatar: React.ReactNode;
  open?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(openInitially);
  const [channelId, setChannelId] = useState(defaultChannel);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [images, setImages] = useState<Img[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [poll, setPoll] = useState<{ on: boolean; options: string[]; multiple: boolean; closesAt: string }>({ on: false, options: ["", ""], multiple: false, closesAt: "" });
  const [panel, setPanel] = useState<null | "emoji" | "tags" | "video">(null);
  const [video, setVideo] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The post just sent, shown as "Posting…" until the refreshed feed has it (no blank gap while the page reloads).
  const [sent, setSent] = useState<{ title: string; body: string } | null>(null);
  const [refreshing, startRefresh] = useTransition();
  useEffect(() => {
    if (!refreshing) setSent(null);
  }, [refreshing]);
  const imageInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const restored = useRef<string | null>(null);

  // The draft for this channel: restored once per channel, saved as it changes (text, tags and poll; not files).
  const key = draftKey(sub, communityId, channelId);
  useEffect(() => {
    if (restored.current === key) return;
    restored.current = key;
    try {
      const d = JSON.parse(localStorage.getItem(key) ?? "null") as Draft | null;
      setTitle(d?.title ?? "");
      setBody(d?.body ?? "");
      setTagIds((d?.tags ?? []).filter((id) => tags.some((t) => t.id === id)));
      setPoll(d?.poll ?? { on: false, options: ["", ""], multiple: false, closesAt: "" });
      if (d && (d.title || d.body)) setOpen(true);
    } catch {
      /* no storage: nothing to restore */
    }
  }, [key, tags]);
  useEffect(() => {
    if (restored.current !== key) return;
    const t = setTimeout(() => {
      try {
        if (!title && !body && !tagIds.length && !poll.on) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify({ title, body, tags: tagIds, poll } satisfies Draft));
      } catch {
        /* storage full or off */
      }
    }, 400);
    return () => clearTimeout(t);
  }, [key, title, body, tagIds, poll]);
  useEffect(() => () => images.forEach((i) => URL.revokeObjectURL(i.preview)), []); // eslint-disable-line react-hooks/exhaustive-deps

  const canPost = (body.trim() || images.length || docs.length || (poll.on && poll.options.filter((o) => o.trim()).length >= 2)) && !busy;
  const channel = useMemo(() => channels.find((c) => c.id === channelId) ?? channels[0], [channels, channelId]);

  function addImages(files: File[]) {
    setError(null);
    const room = MAX_IMAGES - images.length;
    if (files.length > room) toast.error(`A post can have up to ${MAX_IMAGES} images.`);
    const ok = files.slice(0, Math.max(room, 0)).filter((f) => {
      if (f.size > MAX_IMAGE_BYTES) {
        toast.error(`“${f.name}” is over 5 MB.`);
        return false;
      }
      return true;
    });
    setImages((list) => [...list, ...ok.map((file) => ({ id: uid(), file, preview: URL.createObjectURL(file) }))]);
  }
  function addFiles(files: File[]) {
    setError(null);
    const pics = files.filter((f) => f.type.startsWith("image/"));
    if (pics.length) addImages(pics);
    const room = MAX_FILES - docs.length;
    const picked = files.filter((f) => !f.type.startsWith("image/"));
    const ok = picked.filter((f) => {
      if (!DOC.test(f.name)) {
        toast.error(`“${f.name}” can't be attached. Use PDF, Word, Excel or PowerPoint.`);
        return false;
      }
      if (f.size > MAX_FILE_BYTES) {
        toast.error(`“${f.name}” is over 25 MB.`);
        return false;
      }
      return true;
    });
    if (ok.length > room) toast.error(`A post can have up to ${MAX_FILES} files.`);
    setDocs((list) => [...list, ...ok.slice(0, Math.max(room, 0)).map((file) => ({ id: uid(), file }))]);
  }
  function insert(text: string) {
    const el = bodyRef.current;
    const at = el?.selectionStart ?? body.length;
    const next = `${body.slice(0, at)}${text}${body.slice(el?.selectionEnd ?? at)}`;
    setBody(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + text.length, at + text.length);
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canPost || !channel) return;
    setError(null);
    const uploadedImages: { url: string; width: number; height: number }[] = [];
    const uploadedFiles: { path: string; name: string }[] = [];
    try {
      for (const [i, img] of images.entries()) {
        setBusy(`Uploading image ${i + 1} of ${images.length}…`);
        const fd = new FormData();
        fd.set("image", await shrink(img.file));
        const r = await uploadPostImageAction(sub, fd);
        if ("error" in r) throw new Error(r.error);
        uploadedImages.push(r);
      }
      if (docs.length) {
        setBusy("Uploading files…");
        const start = await startPostFilesAction(sub, docs.map((d) => ({ name: d.file.name, size: d.file.size })));
        if ("error" in start) throw new Error(start.error);
        for (const [i, u] of start.uploads.entries()) {
          const doc = docs[i]!;
          setBusy(`Uploading ${doc.file.name}…`);
          const res = await fetch(u.url, { method: "PUT", headers: { "content-type": u.contentType, "x-upsert": "false" }, body: doc.file });
          if (!res.ok) throw new Error(`Couldn't upload “${doc.file.name}”. Please try again.`);
          uploadedFiles.push({ path: u.path, name: doc.file.name });
        }
      }
      setBusy("Posting…");
      const r = await richPostAction(sub, {
        channelId: channel.id,
        title,
        body,
        images: uploadedImages,
        files: uploadedFiles,
        poll: poll.on ? { options: poll.options.map((o) => o.trim()).filter(Boolean), multiple: poll.multiple, closesAt: poll.closesAt ? new Date(poll.closesAt).toISOString() : null } : null,
        tagIds,
      });
      if ("error" in r) {
        setError(r.error);
        return; // the server already removed the uploads
      }
      try {
        localStorage.removeItem(key);
      } catch {
        /* nothing */
      }
      images.forEach((i) => URL.revokeObjectURL(i.preview));
      setTitle("");
      setBody("");
      setTagIds([]);
      setImages([]);
      setDocs([]);
      setPoll({ on: false, options: ["", ""], multiple: false, closesAt: "" });
      setPanel(null);
      setOpen(false);
      if (r.message) toast.success(r.message);
      setSent({ title: title.trim(), body: body.trim() });
      startRefresh(() => router.refresh());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't post. Please try again.");
      if (uploadedImages.length || uploadedFiles.length) void discardUploadsAction(sub, { images: uploadedImages.map((i) => i.url), files: uploadedFiles.map((f) => f.path) });
    } finally {
      setBusy(null);
    }
  }

  const tool = "inline-flex size-11 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-alt)] hover:text-[var(--text)] focus-visible:outline-2 focus-visible:outline-[var(--primary)] motion-safe:transition-colors motion-safe:duration-200 disabled:opacity-40";
  const sending = sent && refreshing ? (
    <article data-sending-post aria-live="polite" className="rounded-[var(--radius-card,16px)] border border-dashed border-[var(--border)] bg-[var(--surface)] p-4 opacity-80">
      <p className="flex items-center gap-1.5 text-[13px] text-[var(--muted)]">
        <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden="true" /> Posting…
      </p>
      {sent.title ? <p className="mt-2 font-semibold text-[var(--text)]">{sent.title}</p> : null}
      {sent.body ? <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-[15px] text-[var(--text)]">{sent.body}</p> : null}
    </article>
  ) : null;
  if (!open) {
    return (
      <>
      <button
        type="button"
        data-composer
        onClick={() => {
          setOpen(true);
          requestAnimationFrame(() => bodyRef.current?.focus());
        }}
        className="flex w-full items-center gap-3 rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] p-3 text-left sm:p-4 hover:border-[color-mix(in_srgb,var(--text)_20%,transparent)] focus-visible:outline-2 focus-visible:outline-[var(--primary)] motion-safe:transition-colors motion-safe:duration-200"
      >
        {avatar}
        <span className="min-h-11 flex-1 content-center rounded-full bg-[var(--surface-alt)] px-4 text-[15px] text-[var(--muted)]">Write something…</span>
        <span className="hidden items-center gap-1 text-[var(--muted)] sm:flex" aria-hidden="true">
          <ImagePlus className="size-5" /> <Paperclip className="size-5" /> {memberPolls ? <BarChart3 className="size-5" /> : null}
        </span>
      </button>
      {sending}
      </>
    );
  }
  return (
    <form onSubmit={submit} data-composer data-composer-open className="rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)]" aria-label="New post">
      <div className="flex items-center gap-3 border-b border-[var(--border)] px-4 py-3">
        {avatar}
        <p className="flex-1 text-sm font-semibold text-[var(--text)]">New post</p>
        {channels.length > 1 ? (
          <label className="text-[13px] text-[var(--muted)]">
            <span className="sr-only">Channel</span>
            <select value={channelId} onChange={(e) => setChannelId(e.target.value)} className="h-10 max-w-44 rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface-alt)] px-2 text-base text-[var(--text)] sm:text-sm">
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.emoji || "#"} {c.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button type="button" aria-label="Close the post box" onClick={() => setOpen(false)} className={tool}>
          <X className="size-5" />
        </button>
      </div>
      <div className="space-y-3 px-4 pt-3">
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Title (optional)" aria-label="Title" className="w-full border-0 bg-transparent p-0 text-lg font-semibold text-[var(--text)] outline-none placeholder:text-[var(--muted)]" />
        <MentionTextarea
          ref={bodyRef}
          sub={sub}
          value={body}
          onValueChange={setBody}
          rows={4}
          maxLength={10000}
          placeholder="Share something… type @ to mention someone"
          aria-label="Write a post"
          className="min-h-28 w-full resize-y border-0 bg-transparent p-0 text-base leading-relaxed text-[var(--text)] outline-none placeholder:text-[var(--muted)]"
        />
        {images.length ? (
          <ul className="grid grid-cols-4 gap-2 sm:grid-cols-5" aria-label="Images to post">
            {images.map((img) => (
              <li key={img.id} className="relative aspect-square overflow-hidden rounded-[var(--radius-control,12px)] border border-[var(--border)]">
                {/* eslint-disable-next-line @next/next/no-img-element -- local preview of a picked image */}
                <img src={img.preview} alt="" className="size-full object-cover" />
                <button
                  type="button"
                  aria-label={`Remove ${img.file.name}`}
                  onClick={() => {
                    URL.revokeObjectURL(img.preview);
                    setImages((l) => l.filter((x) => x.id !== img.id));
                  }}
                  className="absolute top-1 right-1 flex size-8 items-center justify-center rounded-full bg-black/60 text-white"
                >
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {docs.length ? (
          <ul className="space-y-2" aria-label="Files to post">
            {docs.map((d) => (
              <li key={d.id} className="flex items-center gap-3 rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2 text-sm">
                <FileText className="size-5 shrink-0 text-[var(--primary-ink)]" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-[var(--text)]">{d.file.name}</span>
                <span className="text-[13px] text-[var(--muted)] tabular-nums">{(d.file.size / 1024 / 1024).toFixed(1)} MB</span>
                <button type="button" aria-label={`Remove ${d.file.name}`} onClick={() => setDocs((l) => l.filter((x) => x.id !== d.id))} className={tool}>
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {poll.on ? (
          <fieldset className="space-y-2 rounded-[var(--radius-control,12px)] border border-[var(--border)] p-3" data-composer-poll>
            <legend className="px-1 text-[13px] font-semibold text-[var(--muted)]">Poll</legend>
            {poll.options.map((o, i) => (
              <div key={i} className="flex items-center gap-2">
                <input
                  value={o}
                  maxLength={80}
                  onChange={(e) => setPoll((p) => ({ ...p, options: p.options.map((x, j) => (j === i ? e.target.value : x)) }))}
                  placeholder={`Answer ${i + 1}`}
                  aria-label={`Answer ${i + 1}`}
                  className="h-11 flex-1 rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface)] px-3 text-base text-[var(--text)] outline-none focus:border-[var(--primary)] sm:text-sm"
                />
                {poll.options.length > 2 ? (
                  <button type="button" aria-label={`Remove answer ${i + 1}`} onClick={() => setPoll((p) => ({ ...p, options: p.options.filter((_, j) => j !== i) }))} className={tool}>
                    <X className="size-4" />
                  </button>
                ) : null}
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-sm text-[var(--text)]">
              {poll.options.length < 6 ? (
                <button type="button" onClick={() => setPoll((p) => ({ ...p, options: [...p.options, ""] }))} className="min-h-11 font-medium text-[var(--link)] hover:underline">
                  + Add an answer
                </button>
              ) : null}
              <label className="flex min-h-11 items-center gap-2">
                <input type="checkbox" checked={poll.multiple} onChange={(e) => setPoll((p) => ({ ...p, multiple: e.target.checked }))} className="size-4 accent-[var(--primary)]" />
                Allow several answers
              </label>
              <label className="flex min-h-11 items-center gap-2">
                Closes
                <input type="datetime-local" value={poll.closesAt} onChange={(e) => setPoll((p) => ({ ...p, closesAt: e.target.value }))} className="h-10 rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface)] px-2 text-base sm:text-sm" aria-label="Poll closes (optional)" />
              </label>
              <button type="button" onClick={() => setPoll((p) => ({ ...p, on: false }))} className="ml-auto min-h-11 text-[var(--muted)] hover:text-[var(--danger)]">
                Remove poll
              </button>
            </div>
          </fieldset>
        ) : null}
        {tagIds.length ? (
          <div className="flex flex-wrap gap-1.5" aria-label="Tags">
            {tagIds.map((id) => {
              const t = tags.find((x) => x.id === id);
              return t ? (
                <button key={id} type="button" onClick={() => setTagIds((l) => l.filter((x) => x !== id))} className="inline-flex min-h-8 items-center gap-1 rounded-full bg-[var(--primary-soft)] px-3 text-[13px] font-medium text-[var(--primary-ink)]" aria-label={`Remove tag ${t.name}`}>
                  #{t.name} <X className="size-3" aria-hidden="true" />
                </button>
              ) : null;
            })}
          </div>
        ) : null}
        {panel === "emoji" ? (
          <div role="group" aria-label="Emoji" className="flex flex-wrap gap-1 rounded-[var(--radius-control,12px)] border border-[var(--border)] p-2">
            {EMOJI.map((e) => (
              <button key={e} type="button" onClick={() => insert(e)} className="flex size-11 items-center justify-center rounded-full text-xl hover:bg-[var(--surface-alt)]" aria-label={`Insert ${e}`}>
                {e}
              </button>
            ))}
          </div>
        ) : null}
        {panel === "tags" ? (
          <div role="group" aria-label="Pick up to 3 tags" className="flex flex-wrap gap-1.5 rounded-[var(--radius-control,12px)] border border-[var(--border)] p-2">
            {tags.map((t) => {
              const on = tagIds.includes(t.id);
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={on}
                  disabled={!on && tagIds.length >= 3}
                  onClick={() => setTagIds((l) => (on ? l.filter((x) => x !== t.id) : [...l, t.id]))}
                  className={`min-h-9 rounded-full px-3 text-[13px] font-medium disabled:opacity-40 ${on ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "border border-[var(--border)] text-[var(--text)] hover:bg-[var(--surface-alt)]"}`}
                >
                  #{t.name}
                </button>
              );
            })}
            <p className="w-full px-1 text-[13px] text-[var(--muted)]">Up to 3 tags.</p>
          </div>
        ) : null}
        {panel === "video" ? (
          <div className="flex items-center gap-2">
            <input value={video} onChange={(e) => setVideo(e.target.value)} placeholder="Paste a YouTube, Vimeo or Loom link" aria-label="Video link" className="h-11 flex-1 rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface)] px-3 text-base sm:text-sm" />
            <button
              type="button"
              onClick={() => {
                if (/^https?:\/\/\S+$/.test(video.trim())) {
                  insert(`${body && !body.endsWith("\n") ? "\n" : ""}${video.trim()}\n`);
                  setVideo("");
                  setPanel(null);
                } else toast.error("Paste a full link that starts with https://");
              }}
              className="h-11 rounded-full bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-fg)]"
            >
              Add
            </button>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-[var(--radius-control,12px)] bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] px-3 py-2 text-sm text-[var(--danger)]">
            {error}
          </p>
        ) : null}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1 border-t border-[var(--border)] px-2 py-2 sm:px-3">
        <input ref={imageInput} type="file" accept="image/*" multiple className="hidden" onChange={(e) => (addImages([...(e.target.files ?? [])]), (e.target.value = ""))} aria-label="Add images" />
        <input ref={fileInput} type="file" accept=".pdf,.docx,.xlsx,.pptx,image/*" multiple className="hidden" onChange={(e) => (addFiles([...(e.target.files ?? [])]), (e.target.value = ""))} aria-label="Attach files" />
        <button type="button" className={tool} aria-label="Add images" title="Images (up to 10)" disabled={images.length >= MAX_IMAGES} onClick={() => imageInput.current?.click()}>
          <ImagePlus className="size-5" />
        </button>
        <button type="button" className={tool} aria-label="Add a video link" title="Video link" aria-pressed={panel === "video"} onClick={() => setPanel((p) => (p === "video" ? null : "video"))}>
          <Video className="size-5" />
        </button>
        <button type="button" className={tool} aria-label="Attach files" title="Files (PDF, Word, Excel, PowerPoint; up to 25 MB)" disabled={docs.length >= MAX_FILES} onClick={() => fileInput.current?.click()}>
          <Paperclip className="size-5" />
        </button>
        {memberPolls ? (
          <button type="button" className={tool} aria-label="Add a poll" title="Poll" aria-pressed={poll.on} onClick={() => setPoll((p) => ({ ...p, on: !p.on }))}>
            <BarChart3 className="size-5" />
          </button>
        ) : null}
        <button type="button" className={tool} aria-label="Add emoji" title="Emoji" aria-pressed={panel === "emoji"} onClick={() => setPanel((p) => (p === "emoji" ? null : "emoji"))}>
          <Smile className="size-5" />
        </button>
        {tags.length ? (
          <button type="button" className={tool} aria-label="Add tags" title="Tags" aria-pressed={panel === "tags"} onClick={() => setPanel((p) => (p === "tags" ? null : "tags"))}>
            <Tag className="size-5" />
          </button>
        ) : null}
        <span className="ml-auto flex items-center gap-3">
          {busy ? (
            <span className="flex items-center gap-1.5 text-[13px] text-[var(--muted)]" role="status">
              <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" /> {busy}
            </span>
          ) : null}
          <button type="submit" disabled={!canPost} className="h-11 rounded-full bg-[var(--primary)] px-5 text-sm font-semibold text-[var(--primary-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] disabled:opacity-50">
            Post
          </button>
        </span>
      </div>
    </form>
  );
}
