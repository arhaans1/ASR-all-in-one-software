"use client";

import type { TierBadge as Badge } from "@asr/core";
import { presenceLabel, type MessagePerson, type Thread } from "@asr/core/member-messages-view";
import { Archive, Ban, Bell, BellOff, Camera, Check, Flag, LogOut, Pin, PinOff, Search, ShieldCheck, UserMinus, UserPlus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { IntentLink as Link } from "@/components/intent-link";
import { addMembersAction, blockAction, flagThreadAction, leaveGroupAction, peopleAction, reportAction, setRoleAction, updateGroupAction } from "../../messages/actions";
import { TierBadge } from "../tier-badge";
import { Face, field, ghostBtn, iconBtn, primaryBtn, ThreadFace } from "./bits";
import { uploadPicked } from "./composer";
import { messagesChanged } from "./live";

const REASONS = [
  ["spam", "Spam"],
  ["harassment", "Harassment or bullying"],
  ["inappropriate", "Inappropriate content"],
  ["scam", "Scam or fraud"],
  ["other", "Something else"],
] as const;

/** A centred dialog on desktop, a sheet from the bottom on phones. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("input,textarea,button")?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-[#000]/40 sm:items-center sm:p-4" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90dvh] w-full overflow-y-auto rounded-t-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-[var(--text)] sm:max-w-md sm:rounded-[var(--radius-card,16px)]"
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className={iconBtn}>
            <X className="size-5" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Report a conversation or one message to the community's team (the message's text only if the member shares it). */
export function ReportDialog({ sub, threadId, message, onClose }: { sub: string; threadId: string; message: { id: string; body: string | null } | null; onClose: () => void }) {
  const [reason, setReason] = useState<string>("spam");
  const [note, setNote] = useState("");
  const [share, setShare] = useState(!!message?.body);
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true);
    const r = await reportAction(sub, { threadId, messageId: message?.id ?? null, reason, note: note.trim() || null, share: share && !!message?.body });
    setBusy(false);
    if (!r.ok) return toast.error(r.error);
    toast.success("Thanks. The team will take a look.");
    onClose();
  }
  return (
    <Modal title={message ? "Report message" : "Report conversation"} onClose={onClose}>
      <fieldset className="space-y-1">
        <legend className="mb-2 text-sm text-[var(--muted)]">What&apos;s wrong?</legend>
        {REASONS.map(([key, label]) => (
          <label key={key} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--radius-control,12px)] px-2 hover:bg-[var(--surface-alt)]">
            <input type="radio" name="reason" value={key} checked={reason === key} onChange={() => setReason(key)} className="size-4 accent-[var(--primary)]" />
            <span className="text-sm">{label}</span>
          </label>
        ))}
      </fieldset>
      <label className="mt-3 block">
        <span className="mb-1 block text-sm font-medium">Anything to add? (optional)</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={3} className={`${field} h-auto py-2`} />
      </label>
      {message?.body ? (
        <label className="mt-3 flex min-h-11 items-start gap-3 text-sm">
          <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} className="mt-1 size-4 accent-[var(--primary)]" />
          <span>Share this message&apos;s text with the team. Otherwise they only see who you reported, never your messages.</span>
        </label>
      ) : (
        <p className="mt-3 text-sm text-[var(--muted)]">The team sees who you reported and why, never your messages.</p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={ghostBtn}>
          Cancel
        </button>
        <button type="button" onClick={send} disabled={busy} className={primaryBtn} data-report-send>
          Send report
        </button>
      </div>
    </Modal>
  );
}

/** Search the portal's members (debounced) and pick one or several. */
export function PeoplePicker({ sub, selected, onToggle, exclude = [], label = "Search people", single = false }: { sub: string; selected: MessagePerson[]; onToggle: (p: MessagePerson) => void; exclude?: string[]; label?: string; single?: boolean }) {
  const [q, setQ] = useState("");
  const [people, setPeople] = useState<MessagePerson[] | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(
      async () => {
        const r = await peopleAction(sub, q);
        if (live) setPeople(r.ok ? r.data : []);
      },
      q ? 250 : 0,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [sub, q]);
  const picked = new Set(selected.map((p) => p.contact_id));
  const list = (people ?? []).filter((p) => !exclude.includes(p.contact_id));
  return (
    <div>
      <label className="relative block">
        <span className="sr-only">{label}</span>
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={label} className={`${field} pl-9`} data-people-search />
      </label>
      {selected.length ? (
        <ul aria-label="Picked" className="mt-3 flex flex-wrap gap-1.5">
          {selected.map((p) => (
            <li key={p.contact_id}>
              <button type="button" onClick={() => onToggle(p)} className="flex h-9 items-center gap-1.5 rounded-full bg-[var(--primary-soft)] pr-2.5 pl-1 text-sm font-medium text-[var(--primary-ink)]" aria-label={`Remove ${p.name}`}>
                <Face name={p.name} src={p.avatar_url} size="sm" className="size-7" /> {p.name.split(" ")[0]} <X className="size-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <ul className="mt-2 max-h-72 space-y-0.5 overflow-y-auto">
        {people === null
          ? [0, 1, 2].map((i) => (
              <li key={i} className="flex h-14 items-center gap-3 px-2" aria-hidden="true">
                <span className="size-11 animate-pulse rounded-full bg-[var(--surface-alt)] motion-reduce:animate-none" />
                <span className="h-3 w-32 animate-pulse rounded bg-[var(--surface-alt)] motion-reduce:animate-none" />
              </li>
            ))
          : null}
        {people !== null && !list.length ? <li className="px-2 py-6 text-center text-sm text-[var(--muted)]">{q ? "Nobody by that name." : "Nobody else here yet."}</li> : null}
        {list.map((p) => (
          <li key={p.contact_id}>
            <button type="button" onClick={() => onToggle(p)} aria-pressed={single ? undefined : picked.has(p.contact_id)} data-person={p.name} className="flex min-h-14 w-full items-center gap-3 rounded-[var(--radius-control,12px)] px-2 text-left hover:bg-[var(--surface-alt)]">
              <Face name={p.name} src={p.avatar_url} />
              <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
              {p.team ? <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-[13px] font-semibold text-[var(--muted)]">Team</span> : null}
              {single ? null : (
              <span className={`flex size-6 items-center justify-center rounded-full border ${picked.has(p.contact_id) ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-fg)]" : "border-[var(--border)]"}`} aria-hidden="true">
                {picked.has(p.contact_id) ? <Check className="size-4" /> : null}
              </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A conversation's info (docs/COMMUNITY.md "Messages"): who's in it; for a group its name and photo, members and
 * admins (owner and admins add and remove people, the owner names admins), and Leave; for everyone Mute, Pin, Archive,
 * Block (one-to-one) and Report.
 */
export function InfoPanel({ sub, base, thread, tiers, onClose, onChanged }: { sub: string; base: string; thread: Thread; tiers: Record<string, Badge>; onClose: () => void; onChanged: () => void }) {
  const router = useRouter();
  const [report, setReport] = useState(false);
  const [adding, setAdding] = useState<MessagePerson[] | null>(null);
  const [title, setTitle] = useState(thread.title);
  const [busy, setBusy] = useState(false);
  const photo = useRef<HTMLInputElement>(null);
  const group = thread.kind === "group";
  const admin = group && (thread.role === "owner" || thread.role === "admin");
  const other = thread.members.find((m) => !m.me && m.contact_id === thread.other);
  const present = thread.members.filter((m) => m.contact_id);
  const presence = other ? presenceLabel(other.last_active_at) : null;

  async function act(fn: () => Promise<{ ok?: boolean; error?: string }>, done?: string) {
    setBusy(true);
    const r = await fn();
    setBusy(false);
    if (!r.ok) {
      toast.error(r.error ?? "Something went wrong. Please try again.");
      return false;
    }
    if (done) toast.success(done);
    onChanged();
    messagesChanged();
    return true;
  }
  const row = "flex min-h-12 w-full items-center gap-3 rounded-[var(--radius-control,12px)] px-3 text-left text-sm font-medium hover:bg-[var(--surface-alt)] disabled:opacity-50";

  return (
    <aside
      aria-label="Conversation info"
      data-thread-info
      className="fixed inset-0 z-50 flex flex-col bg-[var(--surface)] pt-[env(safe-area-inset-top)] lg:absolute lg:inset-y-0 lg:right-0 lg:left-auto lg:w-80 lg:rounded-r-[var(--radius-card,16px)] lg:border-l lg:border-[var(--border)] lg:pt-0"
    >
      <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-3">
        <h2 className="font-semibold">{group ? "Group info" : "Info"}</h2>
        <button type="button" onClick={onClose} aria-label="Close info" className={iconBtn}>
          <X className="size-5" aria-hidden="true" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <div className="flex flex-col items-center text-center">
          <div className="relative">
            <ThreadFace thread={{ ...thread, avatar_url: other?.avatar_url, faces: present.filter((m) => !m.me).slice(0, 2) }} base={base} size="xl" />
            {admin ? (
              <>
                <button type="button" onClick={() => photo.current?.click()} aria-label="Change group photo" className="absolute -right-1 -bottom-1 flex size-9 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]">
                  <Camera className="size-4" aria-hidden="true" />
                </button>
                <input
                  ref={photo}
                  type="file"
                  hidden
                  accept="image/jpeg,image/png,image/webp,image/gif,image/heic"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    await act(async () => {
                      try {
                        const [u] = await uploadPicked(sub, [{ file }]);
                        return updateGroupAction(sub, thread.id, { photo: { path: u!.path, name: u!.name } });
                      } catch (error) {
                        return { error: error instanceof Error ? error.message : "That photo didn't upload." };
                      }
                    }, "Photo updated.");
                    router.refresh();
                  }}
                />
              </>
            ) : null}
          </div>
          {admin ? (
            <form
              className="mt-3 flex w-full gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (title.trim() && title.trim() !== thread.title) void act(() => updateGroupAction(sub, thread.id, { title: title.trim() }), "Group renamed.");
              }}
            >
              <label className="min-w-0 flex-1">
                <span className="sr-only">Group name</span>
                <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} className={field} data-group-name />
              </label>
              <button type="submit" disabled={busy || !title.trim() || title.trim() === thread.title} className={ghostBtn}>
                Save
              </button>
            </form>
          ) : (
            <p className="mt-3 flex items-center gap-1.5 text-lg font-semibold">
              {thread.title}
              {other ? <TierBadge badge={tiers[other.contact_id]} /> : null}
            </p>
          )}
          <p className="mt-1 text-sm text-[var(--muted)]">{group ? `${present.length} members` : (presence?.label ?? "")}</p>
          {other ? (
            <Link href={`${base}/members/${other.contact_id}`} className="mt-2 inline-flex h-11 items-center text-sm font-medium text-[var(--link)] hover:underline">
              View profile
            </Link>
          ) : null}
        </div>

        {group ? (
          <section aria-labelledby="group-members" className="mt-6">
            <div className="mb-1 flex items-center justify-between">
              <h3 id="group-members" className="text-[13px] font-semibold tracking-wider text-[var(--muted)] uppercase">
                Members
              </h3>
              {admin && adding === null ? (
                <button type="button" onClick={() => setAdding([])} className="inline-flex h-11 items-center gap-1.5 text-sm font-medium text-[var(--link)] lg:h-9" data-add-people>
                  <UserPlus className="size-4" aria-hidden="true" /> Add people
                </button>
              ) : null}
            </div>
            {adding !== null ? (
              <div className="mb-3 rounded-[var(--radius-control,12px)] border border-[var(--border)] p-3">
                <PeoplePicker sub={sub} selected={adding} exclude={present.map((m) => m.contact_id)} onToggle={(p) => setAdding((cur) => (cur!.some((x) => x.contact_id === p.contact_id) ? cur!.filter((x) => x.contact_id !== p.contact_id) : [...cur!, p]))} />
                <div className="mt-3 flex justify-end gap-2">
                  <button type="button" onClick={() => setAdding(null)} className={ghostBtn}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={!adding.length || busy}
                    className={primaryBtn}
                    onClick={async () => {
                      if (await act(() => addMembersAction(sub, thread.id, adding.map((p) => p.contact_id)), "Added.")) setAdding(null);
                    }}
                  >
                    Add {adding.length || ""}
                  </button>
                </div>
              </div>
            ) : null}
            <ul className="space-y-0.5">
              {present.map((m) => (
                <li key={m.contact_id} data-group-member={m.name} className="flex min-h-14 items-center gap-3 rounded-[var(--radius-control,12px)] px-1">
                  <Face name={m.name} src={m.avatar_url} online={presenceLabel(m.last_active_at).online} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium">{m.me ? "You" : m.name}</span>
                      <TierBadge badge={tiers[m.contact_id]} />
                    </span>
                    {m.role !== "member" ? <span className="text-[13px] text-[var(--muted)]">{m.role === "owner" ? "Owner" : "Admin"}</span> : null}
                  </span>
                  {!m.me && admin && m.role !== "owner" ? (
                    <span className="flex shrink-0">
                      {thread.role === "owner" ? (
                        <button
                          type="button"
                          title={m.role === "admin" ? "Remove admin" : "Make admin"}
                          aria-label={m.role === "admin" ? `Remove ${m.name} as admin` : `Make ${m.name} an admin`}
                          disabled={busy}
                          onClick={() => void act(() => setRoleAction(sub, thread.id, m.contact_id, m.role === "admin" ? "member" : "admin"))}
                          className={iconBtn}
                        >
                          <ShieldCheck className={`size-4 ${m.role === "admin" ? "text-[var(--primary-ink)]" : ""}`} aria-hidden="true" />
                        </button>
                      ) : null}
                      {thread.role === "owner" || m.role === "member" ? (
                        <button
                          type="button"
                          title="Remove from group"
                          aria-label={`Remove ${m.name} from the group`}
                          disabled={busy}
                          onClick={() => confirm(`Remove ${m.name} from the group?`) && void act(() => leaveGroupAction(sub, thread.id, m.contact_id))}
                          className={iconBtn}
                        >
                          <UserMinus className="size-4" aria-hidden="true" />
                        </button>
                      ) : null}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section aria-label="Options" className="mt-6 space-y-0.5 border-t border-[var(--border)] pt-4">
          <button type="button" className={row} disabled={busy} onClick={() => void act(() => flagThreadAction(sub, thread.id, "muted", !thread.muted), thread.muted ? "Notifications on." : "Muted.")} data-mute>
            {thread.muted ? <Bell className="size-5 text-[var(--muted)]" aria-hidden="true" /> : <BellOff className="size-5 text-[var(--muted)]" aria-hidden="true" />}
            {thread.muted ? "Unmute" : "Mute"}
          </button>
          <button type="button" className={row} disabled={busy} onClick={() => void act(() => flagThreadAction(sub, thread.id, "pinned", !thread.pinned), thread.pinned ? "Unpinned." : "Pinned to the top.")} data-pin>
            {thread.pinned ? <PinOff className="size-5 text-[var(--muted)]" aria-hidden="true" /> : <Pin className="size-5 text-[var(--muted)]" aria-hidden="true" />}
            {thread.pinned ? "Unpin" : "Pin to top"}
          </button>
          <button type="button" className={row} disabled={busy} onClick={() => void act(() => flagThreadAction(sub, thread.id, "archived", !thread.archived), thread.archived ? "Moved back to your messages." : "Archived. A new message brings it back.")} data-archive>
            <Archive className="size-5 text-[var(--muted)]" aria-hidden="true" />
            {thread.archived ? "Unarchive" : "Archive"}
          </button>
          {other ? (
            <button
              type="button"
              className={`${row} ${other.blocked ? "" : "text-[var(--danger)]"}`}
              disabled={busy}
              data-block
              onClick={() => (other.blocked || confirm(`Block ${other.name}? Neither of you will be able to message the other.`)) && void act(() => blockAction(sub, other.contact_id, !other.blocked), other.blocked ? "Unblocked." : "Blocked.")}
            >
              <Ban className="size-5" aria-hidden="true" />
              {other.blocked ? `Unblock ${other.name.split(" ")[0]}` : `Block ${other.name.split(" ")[0]}`}
            </button>
          ) : null}
          <button type="button" className={row} onClick={() => setReport(true)} data-report-thread>
            <Flag className="size-5 text-[var(--muted)]" aria-hidden="true" /> Report
          </button>
          {group ? (
            <button
              type="button"
              className={`${row} text-[var(--danger)]`}
              disabled={busy}
              data-leave
              onClick={async () => {
                if (!confirm(`Leave "${thread.title}"? You won't get its messages any more.`)) return;
                if (await act(() => leaveGroupAction(sub, thread.id), "You left the group.")) router.push(`${base}/messages`, { scroll: false });
              }}
            >
              <LogOut className="size-5" aria-hidden="true" /> Leave group
            </button>
          ) : null}
        </section>
      </div>
      {report ? <ReportDialog sub={sub} threadId={thread.id} message={null} onClose={() => setReport(false)} /> : null}
    </aside>
  );
}
