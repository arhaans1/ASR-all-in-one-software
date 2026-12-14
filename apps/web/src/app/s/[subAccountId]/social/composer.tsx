"use client";

import type { SocialAccountItem, SocialPostItem, SocialSaveAction } from "@asr/core";
import type { MediaItem } from "@asr/core/media-client";
import { isVideoMime, SOCIAL_LIMITS, SOCIAL_MAX_MEDIA, SOCIAL_PLATFORM_LABELS, socialPostKind, socialPostProblems, type SocialPlatform } from "@asr/core/social-client";
import { ArrowLeft, ArrowRight, Film, Images, Loader2, Sparkles, Upload, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { listMediaAction } from "@/app/media-actions";
import { Badge, Button, Card, CardBody, Checkbox, Input, Label, Select, Textarea, cn } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { uploadToLibrary } from "@/lib/media-upload";
import { saveSocialPostAction, writeSocialPostAction } from "./actions";

const POST_KIND_LABEL = { text: "text only", photo: "a photo", carousel: "a carousel", video: "a video", reel: "a reel" } as const;

type Media = { path: string; url: string; mime: string };
const ACCEPT = "image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime";

/** "2026-12-04T09:30" in the browser's time zone, for a datetime-local input. */
function toLocalInput(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Write once, pick Pages and Instagram accounts, optionally change the text per platform, then save, send or schedule. */
export function SocialComposer({
  subAccountId,
  accounts,
  post,
  requireApproval,
  canSchedule,
  defaultDate,
}: {
  subAccountId: string;
  accounts: SocialAccountItem[];
  post: SocialPostItem | null;
  requireApproval: boolean;
  /** May schedule / post now without sending for approval (social.publish, plus social.approve when approval is required). */
  canSchedule: boolean;
  defaultDate?: string | null;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [body, setBody] = useState(post?.body ?? "");
  const [media, setMedia] = useState<Media[]>(post?.media.map((m) => ({ path: m.path, url: m.url, mime: m.mime })) ?? []);
  const [format, setFormat] = useState<"post" | "reel">(post?.format ?? "post");
  const [firstComment, setFirstComment] = useState(post?.firstComment ?? "");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(post ? post.targets.map((t) => t.accountId) : accounts.length === 1 ? [accounts[0]!.id] : []));
  const initialOverride = (p: SocialPlatform) => post?.targets.find((t) => t.platform === p && t.bodyOverride)?.bodyOverride ?? "";
  const [custom, setCustom] = useState(() => !!(initialOverride("facebook") || initialOverride("instagram")));
  const [platformText, setPlatformText] = useState<Record<SocialPlatform, string>>(() => ({ facebook: initialOverride("facebook"), instagram: initialOverride("instagram") }));
  const [when, setWhen] = useState(toLocalInput(post?.scheduledAt ?? (defaultDate ? `${defaultDate}T10:00:00` : null)));

  const selected = accounts.filter((a) => picked.has(a.id));
  const platforms = [...new Set(selected.map((a) => a.platform))];
  const textFor = (p: SocialPlatform) => (custom && platformText[p].trim() ? platformText[p] : body);
  const problems = useMemo(
    () =>
      socialPostProblems({
        body,
        media,
        format,
        firstComment,
        targets: selected.map((a) => ({ platform: a.platform, body: custom ? platformText[a.platform] : null })),
      }),
    [body, media, format, firstComment, selected, custom, platformText],
  );

  const save = (action: SocialSaveAction) => {
    if (action === "schedule" && !when) return void toast.error("Pick a date and time to schedule it.");
    if (action !== "draft" && problems.length) return void toast.error(problems[0]!);
    const overrides: Record<string, string> = {};
    if (custom) for (const a of selected) if (platformText[a.platform].trim()) overrides[a.id] = platformText[a.platform];
    const scheduledAt = when ? new Date(when).toISOString() : null;
    start(async () => {
      const r = await saveSocialPostAction(subAccountId, post?.id ?? null, { body, media: media.map((m) => ({ path: m.path })), format, firstComment: firstComment.trim() || null, accountIds: [...picked], overrides, scheduledAt }, action);
      if ("error" in r) return void toast.error(r.error);
      toast.success(
        action === "draft" ? "Draft saved." : action === "approval" ? "Sent for approval." : action === "now" ? "Publishing now. Check its status here." : `Scheduled for ${new Date(scheduledAt!).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}.`,
      );
      router.push(`/s/${subAccountId}/social/${r.data}`);
      router.refresh();
    });
  };

  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const move = (i: number, d: -1 | 1) =>
    setMedia((m) => {
      const n = [...m];
      const j = i + d;
      if (j < 0 || j >= n.length) return m;
      [n[i], n[j]] = [n[j]!, n[i]!];
      return n;
    });

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="space-y-4">
        <Card>
          <CardBody className="space-y-3">
            <Label>Post to</Label>
            {accounts.length ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {accounts.map((a) => (
                  <label key={a.id} className={cn("flex cursor-pointer items-center gap-2 rounded-lg border p-2 text-sm", picked.has(a.id) ? "border-brand bg-brand/5" : "border-line")}>
                    <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={picked.has(a.id)} onChange={() => toggle(a.id)} />
                    <Avatar account={a} />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-ink">{a.name}</span>
                      <span className="block text-xs text-muted">
                        {SOCIAL_PLATFORM_LABELS[a.platform]}
                        {a.username ? ` · @${a.username}` : ""}
                        {a.status === "error" ? " · needs reconnecting" : ""}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted">
                No accounts connected yet. <Link className="text-brand hover:underline" href={`/s/${subAccountId}/social/accounts`}>Connect a Facebook Page</Link> first; you can still save a draft.
              </p>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardBody className="space-y-3">
            <div>
              <Label htmlFor="social-body">Text</Label>
              <Textarea id="social-body" rows={6} value={body} maxLength={SOCIAL_LIMITS.body} onChange={(e) => setBody(e.target.value)} placeholder="What do you want to say?" />
              <AiWriter subAccountId={subAccountId} body={body} platform={platforms.length === 1 ? platforms[0]! : "both"} onText={setBody} />
              <p className="mt-1 text-right text-xs text-muted">
                {body.length} / {platforms.includes("instagram") ? `${SOCIAL_LIMITS.instagramCaption} on Instagram` : SOCIAL_LIMITS.body}
              </p>
            </div>
            {platforms.length > 1 || custom ? <Checkbox label="Different text for Facebook and Instagram" checked={custom} onChange={(e) => setCustom(e.target.checked)} /> : null}
            {custom
              ? (["facebook", "instagram"] as const)
                  .filter((p) => platforms.includes(p))
                  .map((p) => (
                    <div key={p}>
                      <Label htmlFor={`social-${p}`}>{SOCIAL_PLATFORM_LABELS[p]} text (empty: use the text above)</Label>
                      <Textarea id={`social-${p}`} rows={4} value={platformText[p]} maxLength={SOCIAL_LIMITS.body} onChange={(e) => setPlatformText((t) => ({ ...t, [p]: e.target.value }))} />
                    </div>
                  ))
              : null}
          </CardBody>
        </Card>

        <Card>
          <CardBody className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label>Images or video</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Select aria-label="Format" className="h-8 w-40 py-0 text-xs" value={format} onChange={(e) => setFormat(e.target.value as "post" | "reel")}>
                  <option value="post">Feed post</option>
                  <option value="reel">Reel (one video)</option>
                </Select>
                <MediaChooser subAccountId={subAccountId} disabled={media.length >= SOCIAL_MAX_MEDIA} onPick={(m) => setMedia((cur) => (cur.some((x) => x.path === m.path) ? cur : [...cur, m].slice(0, SOCIAL_MAX_MEDIA)))} />
              </div>
            </div>
            {media.length ? (
              <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {media.map((m, i) => (
                  <li key={m.path} className="group relative overflow-hidden rounded-lg border border-line bg-surface-muted">
                    <Thumb m={m} />
                    <div className="absolute inset-x-0 bottom-0 flex justify-between bg-black/50 p-0.5 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100">
                      <button type="button" className="rounded p-1 text-white disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move earlier">
                        <ArrowLeft className="size-3.5" />
                      </button>
                      <button type="button" className="rounded p-1 text-white" onClick={() => setMedia((cur) => cur.filter((x) => x.path !== m.path))} aria-label="Remove">
                        <X className="size-3.5" />
                      </button>
                      <button type="button" className="rounded p-1 text-white disabled:opacity-30" disabled={i === media.length - 1} onClick={() => move(i, 1)} aria-label="Move later">
                        <ArrowRight className="size-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted">Up to 10 images make a carousel. A video goes on its own; pick &quot;Reel&quot; for a vertical short video. Instagram needs at least one image or video.</p>
            )}
            <p className="text-xs text-muted">
              Posts as: <span className="font-medium text-ink">{POST_KIND_LABEL[socialPostKind(media, format)]}</span>
            </p>
          </CardBody>
        </Card>

        <Card>
          <CardBody className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Label htmlFor="social-comment">First comment (optional)</Label>
              <Textarea id="social-comment" rows={2} value={firstComment} maxLength={SOCIAL_LIMITS.firstComment} onChange={(e) => setFirstComment(e.target.value)} placeholder="Hashtags or a link, posted as the first comment" />
            </div>
            <div>
              <Label htmlFor="social-when">Date and time</Label>
              <Input id="social-when" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
              <p className="mt-1 text-xs text-muted">Your device&apos;s time zone. Empty: as soon as it&apos;s approved.</p>
            </div>
          </CardBody>
        </Card>

        {problems.length && (body || media.length || picked.size) ? (
          <ul className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-ink" aria-live="polite">
            {problems.map((p) => (
              <li key={p}>• {p}</li>
            ))}
          </ul>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={busy} onClick={() => save("draft")}>
            Save draft
          </Button>
          <Button variant={canSchedule ? "secondary" : "primary"} disabled={busy} onClick={() => save("approval")}>
            Send for approval
          </Button>
          {canSchedule ? (
            <>
              <Button disabled={busy || !when} onClick={() => save("schedule")}>
                Schedule
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => save("now")}>
                Post now
              </Button>
            </>
          ) : null}
          {busy ? <Loader2 className="size-5 animate-spin self-center text-muted" aria-label="Saving" /> : null}
        </div>
        {requireApproval ? <p className="text-xs text-muted">This account needs a client&apos;s approval before posts go out{canSchedule ? "; you can approve it yourself as an agency member (logged as an override)" : ""}.</p> : null}
      </div>

      <aside className="space-y-3" aria-label="Preview">
        <h2 className="text-sm font-semibold text-ink">Preview</h2>
        {!selected.length ? <p className="text-sm text-muted">Pick an account to see a preview.</p> : null}
        {platforms.includes("facebook") ? <FacebookPreview account={selected.find((a) => a.platform === "facebook")!} text={textFor("facebook")} media={media} /> : null}
        {platforms.includes("instagram") ? <InstagramPreview account={selected.find((a) => a.platform === "instagram")!} text={textFor("instagram")} media={media} reel={format === "reel"} /> : null}
        {firstComment.trim() && selected.length ? (
          <p className="rounded-lg border border-line bg-surface p-2 text-xs text-muted">
            <span className="font-medium text-ink">First comment:</span> {firstComment}
          </p>
        ) : null}
      </aside>
    </div>
  );
}

function Avatar({ account, size = "size-8" }: { account: SocialAccountItem; size?: string }) {
  return account.pictureUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={account.pictureUrl} alt="" className={cn(size, "shrink-0 rounded-full bg-surface-muted object-cover")} />
  ) : (
    <span className={cn(size, "flex shrink-0 items-center justify-center rounded-full bg-surface-muted text-xs font-semibold text-muted")}>{account.name.slice(0, 1)}</span>
  );
}

function Thumb({ m, className }: { m: Media; className?: string }) {
  return isVideoMime(m.mime) ? (
    <video src={m.url} muted playsInline preload="metadata" className={cn("aspect-square w-full object-cover", className)} />
  ) : (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={m.url} alt="" className={cn("aspect-square w-full object-cover", className)} />
  );
}

function FacebookPreview({ account, text, media }: { account: SocialAccountItem; text: string; media: Media[] }) {
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface text-sm">
      <div className="flex items-center gap-2 p-3">
        <Avatar account={account} size="size-9" />
        <div>
          <p className="font-semibold text-ink">{account.name}</p>
          <p className="text-xs text-muted">Facebook · Just now</p>
        </div>
      </div>
      {text ? <p className="px-3 pb-2 whitespace-pre-wrap text-ink">{text.length > 400 ? `${text.slice(0, 400)}… See more` : text}</p> : null}
      {media.length === 1 ? <Thumb m={media[0]!} className="aspect-auto max-h-80" /> : null}
      {media.length > 1 ? (
        <div className="grid grid-cols-2 gap-0.5">
          {media.slice(0, 4).map((m, i) => (
            <div key={m.path} className="relative">
              <Thumb m={m} />
              {i === 3 && media.length > 4 ? <span className="absolute inset-0 flex items-center justify-center bg-black/50 text-lg font-semibold text-white">+{media.length - 4}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function InstagramPreview({ account, text, media, reel }: { account: SocialAccountItem; text: string; media: Media[]; reel: boolean }) {
  const first = media[0];
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface text-sm">
      <div className="flex items-center gap-2 p-2.5">
        <Avatar account={account} size="size-7" />
        <p className="font-semibold text-ink">{account.username ?? account.name}</p>
        {reel ? <Badge className="ml-auto">Reel</Badge> : media.length > 1 ? <Badge className="ml-auto">1/{media.length}</Badge> : null}
      </div>
      {first ? <Thumb m={first} className={reel ? "aspect-[9/16] max-h-96" : undefined} /> : <div className="flex aspect-square items-center justify-center bg-surface-muted text-xs text-muted">Instagram needs an image or video</div>}
      <p className="p-2.5 whitespace-pre-wrap text-ink">
        <span className="font-semibold">{account.username ?? account.name}</span> {text.length > 125 ? `${text.slice(0, 125)}… more` : text}
      </p>
    </div>
  );
}

/** Pick from the Library (images and videos) or upload new files into its "Social" folder. */
function MediaChooser({ subAccountId, onPick, disabled }: { subAccountId: string; onPick: (m: Media) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<MediaItem[] | null>(null);
  const [loading, startLoad] = useTransition();
  const [uploading, setUploading] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = () =>
    startLoad(async () => {
      const r = await listMediaAction(subAccountId, null, "all");
      if ("error" in r) return void toast.error(r.error);
      setItems(r.data);
    });
  useEffect(() => {
    if (open) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(files.length);
    for (const file of [...files]) {
      const r = await uploadToLibrary(subAccountId, file, "social");
      if (!r.ok) toast.error(`${file.name}: ${r.error}`);
      else {
        const list = await listMediaAction(subAccountId, "social", "all");
        const item = "error" in list ? null : list.data.find((m) => m.id === r.id);
        if (item) onPick({ path: item.path, url: item.url, mime: item.mime });
      }
      setUploading((n) => n - 1);
    }
    if (fileRef.current) fileRef.current.value = "";
    if (open) load();
  };

  return (
    <div className="flex items-center gap-1">
      <input ref={fileRef} type="file" accept={ACCEPT} multiple hidden onChange={(e) => void upload(e.target.files)} />
      <Button size="sm" variant="secondary" disabled={disabled || uploading > 0} onClick={() => fileRef.current?.click()}>
        {uploading ? <Loader2 className="animate-spin" /> : <Upload />} Upload
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        wide
        title="Library"
        description="Click images or a video to add them. Videos can be MP4 or MOV."
        trigger={
          <Button size="sm" variant="secondary" disabled={disabled}>
            <Images /> Library
          </Button>
        }
      >
        {loading && !items ? <p className="text-sm text-muted">Loading…</p> : null}
        {items && !items.length ? <p className="text-sm text-muted">Nothing in the Library yet. Use Upload.</p> : null}
        <ul className="grid max-h-[60vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
          {items
            ?.filter((m) => m.mime.startsWith("image/") || isVideoMime(m.mime))
            .map((m) => (
              <li key={m.id}>
                <button type="button" className="relative block w-full overflow-hidden rounded-lg border border-line text-left hover:border-brand" onClick={() => onPick({ path: m.path, url: m.url, mime: m.mime })}>
                  <Thumb m={{ path: m.path, url: m.url, mime: m.mime }} />
                  {isVideoMime(m.mime) ? <Film className="absolute top-1 right-1 size-4 text-white drop-shadow" aria-label="Video" /> : null}
                  <span className="block truncate px-2 py-1 text-xs text-muted">{m.name}</span>
                </button>
              </li>
            ))}
        </ul>
      </Dialog>
    </div>
  );
}

/** "Write with AI" (docs/SOCIAL.md): an idea becomes post text, or the current text is rewritten as asked. */
function AiWriter({ subAccountId, body, platform, onText }: { subAccountId: string; body: string; platform: SocialPlatform | "both"; onText: (text: string) => void }) {
  const [idea, setIdea] = useState("");
  const [busy, setBusy] = useState(false);
  const rewrite = !!body.trim();
  const run = async () => {
    setBusy(true);
    const r = await writeSocialPostAction(subAccountId, { idea, platform, current: body });
    setBusy(false);
    if (!r.ok) return void toast.error(r.error);
    onText(r.data);
    setIdea("");
  };
  return (
    <div className="mt-2 flex gap-2">
      <Input
        value={idea}
        maxLength={1000}
        onChange={(e) => setIdea(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (idea.trim() && !busy) void run();
          }
        }}
        aria-label={rewrite ? "How to change the text" : "What the post is about"}
        placeholder={rewrite ? "Ask AI to change it, e.g. shorter, more playful, add a question" : "Or describe the post and let AI write it, e.g. Diwali offer on teeth whitening"}
        className="h-8 flex-1 text-sm"
      />
      <Button type="button" size="sm" variant="secondary" disabled={busy || !idea.trim()} onClick={() => void run()}>
        {busy ? <Loader2 className="animate-spin" /> : <Sparkles />} {busy ? "Writing…" : rewrite ? "Rewrite with AI" : "Write with AI"}
      </Button>
    </div>
  );
}
