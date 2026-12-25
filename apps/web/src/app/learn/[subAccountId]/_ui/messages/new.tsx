"use client";

import type { MessagePerson, NewChatPerson } from "@asr/core/member-messages-view";
import { ArrowLeft, Camera, Users, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { IntentLink as Link } from "@/components/intent-link";
import { createGroupAction, sendMessageAction } from "../../messages/actions";
import { Face, field, iconBtn, primaryBtn } from "./bits";
import { Composer, uploadPicked, type SentUpload } from "./composer";
import { messagesChanged } from "./live";
import { PeoplePicker } from "./panels";

/**
 * Starting a conversation (docs/COMMUNITY.md "Messages"): pick a member to message, or (when the community allows it)
 * start a group with a name, an optional photo and 2 to 49 others. With `to`, the first message to that member: the
 * conversation exists from that message on.
 */
export function NewMessage({ sub, base, to, canCreateGroup, groupMode, preview }: { sub: string; base: string; to: NewChatPerson | null; canCreateGroup: boolean; groupMode: string; preview: boolean }) {
  const [mode, setMode] = useState<"dm" | "group">("dm");
  const router = useRouter();
  return (
    <section aria-label="New message" data-new-thread className="fixed inset-0 z-40 flex flex-col bg-[var(--bg)] pt-[env(safe-area-inset-top)] lg:relative lg:inset-auto lg:z-auto lg:h-full lg:overflow-hidden lg:rounded-[var(--radius-card,16px)] lg:border lg:border-[var(--border)] lg:bg-[var(--surface)] lg:pt-0">
      <header className="flex h-16 shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-1.5 sm:px-3">
        <Link href={to ? `${base}/messages/new` : `${base}/messages`} scroll={false} aria-label="Back" className={`${iconBtn} ${to ? "" : "lg:hidden"}`}>
          <ArrowLeft className="size-5" aria-hidden="true" />
        </Link>
        {to ? (
          <span className="flex min-w-0 items-center gap-3">
            <Face name={to.name} src={to.avatar_url} />
            <span className="truncate font-semibold">{to.name}</span>
          </span>
        ) : (
          <h2 className="font-semibold">{mode === "group" ? "New group" : "New message"}</h2>
        )}
      </header>
      {to ? (
        <FirstMessage sub={sub} base={base} to={to} preview={preview} onSent={(id) => router.replace(`${base}/messages/${id}`, { scroll: false })} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
          {canCreateGroup ? (
            <div role="group" aria-label="Start" className="mb-4 grid grid-cols-2 gap-1 rounded-full bg-[var(--surface-alt)] p-1">
              {(["dm", "group"] as const).map((m) => (
                <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={`h-10 rounded-full text-sm font-semibold transition-colors duration-150 motion-reduce:transition-none ${mode === m ? "bg-[var(--surface)] text-[var(--text)] shadow-sm" : "text-[var(--muted)]"}`}>
                  {m === "dm" ? "Message someone" : "New group"}
                </button>
              ))}
            </div>
          ) : groupMode === "team" ? (
            <p className="mb-4 text-sm text-[var(--muted)]">Only the team can start group chats here.</p>
          ) : null}
          {mode === "group" && canCreateGroup ? (
            <NewGroup sub={sub} base={base} preview={preview} />
          ) : (
            <PeoplePicker sub={sub} single selected={[]} onToggle={(p) => router.push(`${base}/messages/new?to=${p.contact_id}`, { scroll: false })} label="Who do you want to message?" />
          )}
        </div>
      )}
    </section>
  );
}

function FirstMessage({ sub, base, to, preview, onSent }: { sub: string; base: string; to: NewChatPerson; preview: boolean; onSent: (threadId: string) => void }) {
  const send = async ({ body, uploads }: { body: string; uploads: SentUpload[] }) => {
    const r = await sendMessageAction(sub, { to: to.contact_id, body, uploads });
    if (!r.ok) {
      toast.error(r.error);
      return false;
    }
    messagesChanged();
    onSent(r.data.threadId);
    return true;
  };
  const first = to.name.split(" ")[0];
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
        <Face name={to.name} src={to.avatar_url} size="xl" />
        <p className="mt-2 font-semibold">{to.name}</p>
        <p className="text-sm text-[var(--muted)]">{to.can_send ? `Say hello to ${first}.` : to.blocked_by_me ? `You blocked ${first}. Unblock them from their profile to message them.` : `You can't message ${first}.`}</p>
        <Link href={`${base}/members/${to.contact_id}`} className="inline-flex h-11 items-center text-sm font-medium text-[var(--link)] hover:underline">
          View profile
        </Link>
      </div>
      {preview ? (
        <p className="border-t border-[var(--border)] bg-[var(--surface)] p-4 text-center text-sm text-[var(--muted)]">You&apos;re previewing as this member, so you can read but not send.</p>
      ) : to.can_send ? (
        <Composer sub={sub} placeholder={`Message ${first}`} onSend={send} autoFocus />
      ) : null}
    </>
  );
}

function NewGroup({ sub, base, preview }: { sub: string; base: string; preview: boolean }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [people, setPeople] = useState<MessagePerson[]>([]);
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => void (photo && URL.revokeObjectURL(photo.url)), [photo]);
  const ready = title.trim().length > 0 && people.length >= 2 && !preview;

  async function create() {
    if (!ready) return;
    setBusy(true);
    try {
      const up = photo ? (await uploadPicked(sub, [{ file: photo.file }]))[0] : null;
      const r = await createGroupAction(sub, { title: title.trim(), members: people.map((p) => p.contact_id), photo: up ? { path: up.path, name: up.name } : null });
      if (!r.ok) return void toast.error(r.error);
      messagesChanged();
      router.replace(`${base}/messages/${r.data.threadId}`, { scroll: false });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't start the group. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
      className="space-y-4"
      data-new-group
    >
      <div className="flex items-center gap-3">
        <button type="button" onClick={() => input.current?.click()} aria-label={photo ? "Change group photo" : "Add a group photo"} className="relative flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--primary-soft)] text-[var(--primary-ink)]">
          {photo ? (
            // eslint-disable-next-line @next/next/no-img-element -- a local preview of the picked photo
            <img src={photo.url} alt="" className="size-full object-cover" />
          ) : (
            <Users className="size-7" aria-hidden="true" />
          )}
          <span className="absolute right-0 bottom-0 flex size-6 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]">
            <Camera className="size-3.5" aria-hidden="true" />
          </span>
        </button>
        {photo ? (
          <button type="button" onClick={() => setPhoto(null)} aria-label="Remove photo" className={iconBtn}>
            <X className="size-4" aria-hidden="true" />
          </button>
        ) : null}
        <input
          ref={input}
          type="file"
          hidden
          accept="image/jpeg,image/png,image/webp,image/gif,image/heic"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) setPhoto({ file, url: URL.createObjectURL(file) });
          }}
        />
        <label className="min-w-0 flex-1">
          <span className="mb-1 block text-sm font-medium">Group name</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} required placeholder="e.g. Morning study circle" className={field} data-group-title />
        </label>
      </div>
      <div>
        <p className="mb-2 text-sm font-medium">
          People <span className="font-normal text-[var(--muted)]">({people.length} picked, at least 2, up to 49)</span>
        </p>
        <PeoplePicker sub={sub} selected={people} onToggle={(p) => setPeople((cur) => (cur.some((x) => x.contact_id === p.contact_id) ? cur.filter((x) => x.contact_id !== p.contact_id) : cur.length >= 49 ? cur : [...cur, p]))} />
      </div>
      <button type="submit" disabled={!ready || busy} className={`${primaryBtn} w-full`} data-create-group>
        {busy ? "Starting…" : "Start group"}
      </button>
    </form>
  );
}
