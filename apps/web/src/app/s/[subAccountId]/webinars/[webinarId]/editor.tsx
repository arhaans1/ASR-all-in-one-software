"use client";

import { YOUTUBE_LIVE_LINK_HELP, youtubeLiveLinkError } from "@asr/core/course-video";
import { formatClock, newMomentId, parseChatScript, parseClock, REMINDER_DEFAULTS, REMINDER_KINDS, simulatedAttendees, type Interaction, type ReminderKey, type ReminderSetting, type RoomSettings } from "@asr/core/webinar-interactions";
import { sessionOptions, type WebinarSchedule } from "@asr/core/webinar-schedule";
import { BarChart3, FileText, Loader2, Megaphone, MessageSquare, Plus, ShoppingCart, Trash2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, CardBody, CardHeader, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { ConfirmButton } from "@/components/confirm-button";
import type { WebinarForm } from "../actions";
import { LibraryPicker } from "@/components/library-picker";
import { Dialog } from "@/components/ui/overlay";
import { VSL_VIDEO_SOURCES, VslVideoHint } from "@/components/video/vsl-video-hint";

export type EditorWebinar = {
  title: string;
  description: string;
  kind: "live" | "evergreen";
  status: "draft" | "published";
  videoUrl: string;
  joinUrl: string;
  durationMinutes: number;
  timezone: string;
  startsAtLocal: string;
  dailyTimes: string[];
  schedule: Required<WebinarSchedule>;
  room: RoomSettings;
  interactions: Interaction[];
  replayHours: number;
  tags: string[];
  /** The pitch moment (seconds in) for watch-time reports and automations; null = the first offer's time. */
  pitchAtSeconds: number | null;
  hasPassword: boolean;
  reminders: Record<ReminderKey, ReminderSetting>;
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York", "America/Los_Angeles", "Australia/Sydney"];
const TYPE_META = {
  chat: { label: "Chat", icon: MessageSquare, tone: "neutral" },
  offer: { label: "Offer", icon: ShoppingCart, tone: "success" },
  poll: { label: "Poll", icon: BarChart3, tone: "brand" },
  handout: { label: "Handout", icon: FileText, tone: "neutral" },
  announcement: { label: "Announcement", icon: Megaphone, tone: "warning" },
} as const;

/** The webinar editor: setup (details, schedule, room) and the timeline of moments. Saved together. */
export function WebinarEditor({ initial, joinLink, tab, onSave }: { initial: EditorWebinar; joinLink: string; tab: "setup" | "moments"; onSave: (input: WebinarForm) => Promise<{ ok: true; data: null } | { ok?: false; error: string }> }) {
  const router = useRouter();
  const [w, setW] = useState(initial);
  const [password, setPassword] = useState<{ mode: "keep" | "set" | "clear"; value: string }>({ mode: "keep", value: "" });
  const [pending, start] = useTransition();
  const [dirty, setDirty] = useState(false);
  const set = (patch: Partial<EditorWebinar>) => {
    setW((cur) => ({ ...cur, ...patch }));
    setDirty(true);
  };
  const setSchedule = (patch: Partial<EditorWebinar["schedule"]>) => set({ schedule: { ...w.schedule, ...patch } });
  const setRoom = (patch: Partial<RoomSettings>) => set({ room: { ...w.room, ...patch } });

  const save = () =>
    start(async () => {
      const { hasPassword: _h, ...rest } = w;
      const res = await onSave({ ...rest, passwordMode: password.mode, password: password.value });
      if (!res.ok) return void toast.error(res.error);
      toast.success("Webinar saved.");
      setDirty(false);
      setPassword({ mode: "keep", value: "" });
      router.refresh();
    });

  return (
    <div className="space-y-6 pb-20">
      {tab === "setup" ? (
        <>
          <Setup w={w} savedVideoUrl={initial.videoUrl} joinLink={joinLink} set={set} setSchedule={setSchedule} setRoom={setRoom} password={password} setPassword={(p) => { setPassword(p); setDirty(true); }} />
          <Reminders value={w.reminders} onChange={(reminders) => set({ reminders })} />
        </>
      ) : (
        <Moments w={w} setItems={(interactions) => set({ interactions })} />
      )}
      <div className="sticky bottom-4 z-10 flex justify-end">
        <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-2.5 shadow-lg">
          <span className="text-sm text-muted">{dirty ? "Unsaved changes" : "All changes saved"}</span>
          <Button onClick={save} disabled={pending || !dirty}>
            {pending ? <Loader2 className="animate-spin" /> : null} Save
          </Button>
        </div>
      </div>
    </div>
  );
}

// ── Setup ────────────────────────────────────────────────────────────────────────────────

function Setup({
  w,
  savedVideoUrl,
  joinLink,
  set,
  setSchedule,
  setRoom,
  password,
  setPassword,
}: {
  w: EditorWebinar;
  savedVideoUrl: string;
  joinLink: string;
  set: (p: Partial<EditorWebinar>) => void;
  setSchedule: (p: Partial<EditorWebinar["schedule"]>) => void;
  setRoom: (p: Partial<RoomSettings>) => void;
  password: { mode: "keep" | "set" | "clear"; value: string };
  setPassword: (p: { mode: "keep" | "set" | "clear"; value: string }) => void;
}) {
  const [time, setTime] = useState("");
  const [date, setDate] = useState("");
  const [blackout, setBlackout] = useState("");
  const preview = useMemo(
    () => sessionOptions({ kind: w.kind, startsAt: null, dailyTimes: w.dailyTimes, timezone: w.timezone, durationMinutes: w.durationMinutes, schedule: w.schedule }).slice(0, 6),
    [w.kind, w.dailyTimes, w.timezone, w.durationMinutes, w.schedule],
  );
  const fmt = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: w.timezone });
  const curve = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1].map((f) => simulatedAttendees(w.room.attendees, f * w.durationMinutes * 60, w.durationMinutes * 60, 3));

  return (
    <>
      <Card>
        <CardHeader title="Details" />
        <CardBody className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label htmlFor="t">Title</Label>
            <Input id="t" value={w.title} onChange={(e) => set({ title: e.target.value })} />
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="d">Description (registration page)</Label>
            <Textarea id="d" rows={3} value={w.description} onChange={(e) => set({ description: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="k">Type</Label>
            <Select id="k" value={w.kind} onChange={(e) => set({ kind: e.target.value as "live" | "evergreen" })}>
              <option value="evergreen">Evergreen (a recording that plays as if live)</option>
              <option value="live">Live (you stream at a set time)</option>
            </Select>
          </div>
          <div>
            <Label htmlFor="s">Registration</Label>
            <Select id="s" value={w.status} onChange={(e) => set({ status: e.target.value as "draft" | "published" })}>
              <option value="draft">Closed (draft)</option>
              <option value="published">Open</option>
            </Select>
          </div>
          {w.kind === "live" ? (
            <div className="sm:col-span-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <Label htmlFor="v" hint="The stream's own link (unlisted is fine); the webinar page plays it">
                  YouTube live link
                </Label>
                <LiveLinkHelp />
              </div>
              <Input id="v" value={w.videoUrl} placeholder="https://youtube.com/live/…" aria-invalid={youtubeLiveLinkError(w.videoUrl) ? true : undefined} onChange={(e) => set({ videoUrl: e.target.value })} />
              {youtubeLiveLinkError(w.videoUrl) ? (
                <p className="mt-1 text-xs text-danger">{youtubeLiveLinkError(w.videoUrl)}</p>
              ) : w.videoUrl.trim() ? (
                <p className="mt-1 text-xs text-muted">✓ Plays in your webinar room: no YouTube logo, links or suggested videos.</p>
              ) : (
                <p className="mt-1 text-xs text-muted">{YOUTUBE_LIVE_LINK_HELP}.</p>
              )}
            </div>
          ) : (
            <div className="sm:col-span-2">
              <Label htmlFor="v" hint={VSL_VIDEO_SOURCES}>
                Video link
              </Label>
              <div className="flex items-center gap-2">
                <Input id="v" className="min-w-0 flex-1" value={w.videoUrl} placeholder="https://youtu.be/…" onChange={(e) => set({ videoUrl: e.target.value })} />
                <LibraryPicker kind="video" onPick={(f) => set({ videoUrl: f.url })} />
              </div>
              {/youtu/.test(w.videoUrl) ? <p className="mt-1 text-xs text-muted">✓ Plays in your own player: no YouTube logo, links or suggested videos, and no skipping ahead.</p> : null}
              <VslVideoHint url={w.videoUrl} saved={savedVideoUrl} />
            </div>
          )}
          <div>
            <Label htmlFor="len">Length (minutes)</Label>
            <Input id="len" type="number" min={5} max={600} value={w.durationMinutes} onChange={(e) => set({ durationMinutes: Number(e.target.value) })} />
          </div>
          <div>
            <Label htmlFor="tz">Time zone</Label>
            <Select id="tz" value={w.timezone} onChange={(e) => set({ timezone: e.target.value })}>
              {[...new Set([w.timezone, ...ZONES])].map((z) => (
                <option key={z} value={z}>
                  {z.replace(/_/g, " ")}
                </option>
              ))}
            </Select>
          </div>
          {w.kind === "live" ? (
            <div>
              <Label htmlFor="sa">Live session</Label>
              <Input id="sa" type="datetime-local" value={w.startsAtLocal} onChange={(e) => set({ startsAtLocal: e.target.value })} />
            </div>
          ) : null}
          {w.kind === "live" ? (
            <div className="sm:col-span-2">
              <Label htmlFor="ju" hint="Optional: leave empty to run it in our webinar room">
                Held on Zoom, Google Meet or another platform? Its link
              </Label>
              <Input id="ju" value={w.joinUrl} placeholder="https://us02web.zoom.us/j/…" onChange={(e) => set({ joinUrl: e.target.value })} />
              {w.joinUrl ? (
                <p className="mt-1 text-xs text-muted">
                  Share the tracked link instead: <span className="font-mono text-ink">{joinLink}</span>. People who come through it are marked as attended (starting &ldquo;Attended a webinar&rdquo; automations) and then sent to this link. Registrants&apos; emails and room links use it automatically; anyone else types their email first and becomes a contact.
                </p>
              ) : null}
            </div>
          ) : null}
          <div>
            <Label htmlFor="rh" hint="0 turns replays off">Replay available for (hours)</Label>
            <Input id="rh" type="number" min={0} max={720} value={w.replayHours} onChange={(e) => set({ replayHours: Number(e.target.value) })} />
          </div>
          <div>
            <Label htmlFor="pitch" hint="optional">Pitch starts at (minute)</Label>
            <Input
              id="pitch"
              type="number"
              min={0}
              max={w.durationMinutes}
              step={1}
              value={w.pitchAtSeconds === null ? "" : Math.round(w.pitchAtSeconds / 60)}
              onChange={(e) => set({ pitchAtSeconds: e.target.value === "" ? null : Math.max(0, Math.round(Number(e.target.value) * 60)) })}
            />
            <p className="mt-1 text-xs text-muted">Empty uses the first offer&apos;s time. Watch-time reports show who stayed to this point, and automations can start when someone stays to it or leaves before it.</p>
          </div>
          <div>
            <Label htmlFor="tags" hint="comma-separated">Tag registrants</Label>
            <Input id="tags" value={w.tags.join(", ")} onChange={(e) => set({ tags: e.target.value.split(",").map((t) => t.trim()).filter(Boolean) })} />
          </div>
          <div>
            <Label htmlFor="pw" hint={w.hasPassword ? "A password is set" : "Optional"}>Registration password</Label>
            {password.mode === "set" ? (
              <Input id="pw" type="text" value={password.value} placeholder="New password" onChange={(e) => setPassword({ mode: "set", value: e.target.value })} />
            ) : (
              <div className="flex gap-2">
                <Button type="button" size="sm" variant="secondary" onClick={() => setPassword({ mode: "set", value: "" })}>
                  {w.hasPassword ? "Change" : "Set a password"}
                </Button>
                {w.hasPassword ? (
                  <Button type="button" size="sm" variant="ghost" className={password.mode === "clear" ? "text-danger" : ""} onClick={() => setPassword({ mode: password.mode === "clear" ? "keep" : "clear", value: "" })}>
                    {password.mode === "clear" ? "Will be removed" : "Remove"}
                  </Button>
                ) : null}
              </div>
            )}
          </div>
        </CardBody>
      </Card>

      {w.kind === "evergreen" ? (
        <Card>
          <CardHeader title="Schedule" description="Sessions show in each visitor's own time zone." />
          <CardBody className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,260px)]">
            <div className="space-y-5">
              <div>
                <Label>Daily session times</Label>
                <div className="flex flex-wrap items-center gap-2">
                  {w.dailyTimes.map((t) => (
                    <Chip key={t} label={t} onRemove={() => set({ dailyTimes: w.dailyTimes.filter((x) => x !== t) })}>{t}</Chip>
                  ))}
                  <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Add a time" className="h-8 w-32" />
                  <Button size="sm" variant="secondary" disabled={!time} onClick={() => { set({ dailyTimes: [...new Set([...w.dailyTimes, time])].sort() }); setTime(""); }}>
                    <Plus /> Add
                  </Button>
                </div>
              </div>
              <div>
                <Label hint="none selected: every day">On these days</Label>
                <div className="flex flex-wrap gap-1.5">
                  {DAYS.map((d, i) => {
                    const on = w.schedule.weekdays.includes(i);
                    return (
                      <button key={d} type="button" aria-pressed={on} onClick={() => setSchedule({ weekdays: on ? w.schedule.weekdays.filter((x) => x !== i) : [...w.schedule.weekdays, i].sort() })} className={cn("rounded-lg border px-3 py-1.5 text-sm", on ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink")}>
                        {d}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <Label>One-off sessions</Label>
                <div className="flex flex-wrap items-center gap-2">
                  {w.schedule.specificDates.map((d) => (
                    <Chip key={d} label={d.replace("T", " ")} onRemove={() => setSchedule({ specificDates: w.schedule.specificDates.filter((x) => x !== d) })}>{d.replace("T", " ")}</Chip>
                  ))}
                  <Input type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Add a one-off session" className="h-8 w-52" />
                  <Button size="sm" variant="secondary" disabled={!date} onClick={() => { setSchedule({ specificDates: [...new Set([...w.schedule.specificDates, date.slice(0, 16)])].sort() }); setDate(""); }}>
                    <Plus /> Add
                  </Button>
                </div>
              </div>
              <div>
                <Label hint="holidays, days off">Blackout dates</Label>
                <div className="flex flex-wrap items-center gap-2">
                  {w.schedule.blackoutDates.map((d) => (
                    <Chip key={d} label={d} onRemove={() => setSchedule({ blackoutDates: w.schedule.blackoutDates.filter((x) => x !== d) })}>{d}</Chip>
                  ))}
                  <Input type="date" value={blackout} onChange={(e) => setBlackout(e.target.value)} aria-label="Add a blackout date" className="h-8 w-40" />
                  <Button size="sm" variant="secondary" disabled={!blackout} onClick={() => { setSchedule({ blackoutDates: [...new Set([...w.schedule.blackoutDates, blackout])].sort() }); setBlackout(""); }}>
                    <Plus /> Add
                  </Button>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Toggle label="Just in time" hint="A session that starts within minutes of registering" checked={w.schedule.justInTime.enabled} onChange={(v) => setSchedule({ justInTime: { ...w.schedule.justInTime, enabled: v } })}>
                  {w.schedule.justInTime.enabled ? (
                    <Select value={w.schedule.justInTime.everyMinutes} onChange={(e) => setSchedule({ justInTime: { enabled: true, everyMinutes: Number(e.target.value) } })} aria-label="Every" className="mt-2 h-8">
                      {[5, 10, 15, 20, 30, 60].map((m) => (
                        <option key={m} value={m}>
                          Every {m} minutes
                        </option>
                      ))}
                    </Select>
                  ) : null}
                </Toggle>
                <Toggle label="Watch now" hint="Starts the moment they register (on-demand)" checked={w.schedule.instantWatch} onChange={(v) => setSchedule({ instantWatch: v })} />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="ss">Sessions to offer</Label>
                  <Input id="ss" type="number" min={1} max={20} value={w.schedule.sessionsShown} onChange={(e) => setSchedule({ sessionsShown: Number(e.target.value) })} />
                </div>
                <div>
                  <Label htmlFor="lj" hint="0: no limit">Late-join limit (minutes)</Label>
                  <Input id="lj" type="number" min={0} max={600} value={w.room.lateJoinMinutes} onChange={(e) => setRoom({ lateJoinMinutes: Number(e.target.value) })} />
                  <p className="mt-1 text-xs text-muted">Anyone who arrives later than this goes to the next session.</p>
                </div>
              </div>
            </div>
            <div className="self-start rounded-lg bg-surface-muted p-3 text-sm">
              <p className="mb-2 font-medium text-ink">Next sessions ({w.timezone.replace(/_/g, " ")})</p>
              {preview.length === 0 ? <p className="text-muted">No sessions yet.</p> : null}
              <ul className="space-y-1">
                {preview.map((s) => (
                  <li key={s.at.toISOString()} className="flex justify-between gap-2">
                    <span className="text-ink">{s.kind === "instant" ? "Watch now" : s.kind === "jit" ? `Just in time (${fmt.format(s.at).split(", ").pop()})` : fmt.format(s.at)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="Room" description="What attendees see around the video." />
        <CardBody className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="hn">Host name</Label>
            <Input id="hn" value={w.room.hostName} placeholder="e.g. Dr. Mehta" onChange={(e) => setRoom({ hostName: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="ht">Host title</Label>
            <Input id="ht" value={w.room.hostTitle} placeholder="e.g. Fertility coach" onChange={(e) => setRoom({ hostTitle: e.target.value })} />
          </div>
          <div>
            <Label htmlFor="cm">Chat</Label>
            <Select id="cm" value={w.room.chat} onChange={(e) => setRoom({ chat: e.target.value as RoomSettings["chat"] })}>
              <option value="simulated">Chat with the scripted messages (attendees' messages come to you)</option>
              <option value="questions">Q&A only (questions come to you privately)</option>
              <option value="off">Off</option>
            </Select>
          </div>
          <div className="space-y-2">
            <Toggle label="Reactions" hint="👏 👍 ❤️ buttons" checked={w.room.reactions} onChange={(v) => setRoom({ reactions: v })} />
          </div>
          <div className="sm:col-span-2">
            <Toggle label="Show an attendee count" hint="Rises as people join, holds, and eases off near the end" checked={w.room.attendees.enabled} onChange={(v) => setRoom({ attendees: { ...w.room.attendees, enabled: v } })}>
              {w.room.attendees.enabled ? (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                  From <Input type="number" min={0} value={w.room.attendees.min} onChange={(e) => setRoom({ attendees: { ...w.room.attendees, min: Number(e.target.value) } })} aria-label="Minimum" className="h-8 w-24" />
                  to <Input type="number" min={0} value={w.room.attendees.max} onChange={(e) => setRoom({ attendees: { ...w.room.attendees, max: Number(e.target.value) } })} aria-label="Maximum" className="h-8 w-24" />
                  <span className="text-muted">Over the session: {curve.join(" → ")}</span>
                </div>
              ) : null}
            </Toggle>
          </div>
        </CardBody>
      </Card>
    </>
  );
}

/** `label` names the chip for its remove button (several chips sit side by side). */
function Chip({ children, label, onRemove }: { children: React.ReactNode; label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2.5 py-1 text-sm text-ink">
      {children}
      <button type="button" aria-label={`Remove ${label}`} onClick={onRemove} className="text-muted hover:text-danger">
        ×
      </button>
    </span>
  );
}

function Toggle({ label, hint, checked, onChange, children }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; children?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-line p-3">
      <label className="flex items-start gap-2.5 text-sm">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 accent-[var(--brand)]" />
        <span>
          <span className="font-medium text-ink">{label}</span>
          {hint ? <span className="block text-muted">{hint}</span> : null}
        </span>
      </label>
      {children}
    </div>
  );
}

// ── Moments ──────────────────────────────────────────────────────────────────────────────

function Moments({ w, setItems }: { w: EditorWebinar; setItems: (items: Interaction[]) => void }) {
  const [filter, setFilter] = useState<Interaction["type"] | "all">("all");
  const [open, setOpen] = useState<string | null>(null);
  const [importText, setImportText] = useState("");
  const [showImport, setShowImport] = useState(false);
  const items = [...w.interactions].sort((a, b) => a.at - b.at);
  const shown = filter === "all" ? items : items.filter((i) => i.type === filter);
  const update = (id: string, patch: Partial<Interaction>) => setItems(items.map((i) => (i.id === id ? ({ ...i, ...patch } as Interaction) : i)));
  const remove = (id: string) => setItems(items.filter((i) => i.id !== id));
  const last = items.at(-1)?.at ?? 60;
  const add = (type: Interaction["type"]) => {
    const id = newMomentId();
    const at = Math.min(last + 30, w.durationMinutes * 60);
    const item: Interaction =
      type === "chat"
        ? { id, type, at, name: "Priya", text: "Hello from Mumbai!" }
        : type === "offer"
          ? { id, type, at: Math.max(at, Math.round(w.durationMinutes * 60 * 0.7)), title: "Join the program", buttonLabel: "Enroll now", url: "https://", countdownMinutes: 15, spots: null, until: null }
          : type === "poll"
            ? { id, type, at, question: "Where are you watching from?", options: ["India", "Outside India"], duration: 60, showResults: true }
            : type === "handout"
              ? { id, type, at, name: "Workbook (PDF)", url: "https://" }
              : { id, type, at, text: "The special offer closes when the webinar ends!", until: null };
    setItems([...items, item]);
    setOpen(id);
  };
  const counts = Object.fromEntries((Object.keys(TYPE_META) as Interaction["type"][]).map((t) => [t, items.filter((i) => i.type === t).length]));

  return (
    <Card>
      <CardHeader
        title="Moments"
        description="Chat messages, offers, polls, handouts and announcements appear at the second you set, for everyone in the session."
        actions={
          <div className="flex flex-wrap gap-2">
            {(Object.keys(TYPE_META) as Interaction["type"][]).map((t) => {
              const M = TYPE_META[t];
              return (
                <Button key={t} size="sm" variant="secondary" onClick={() => add(t)}>
                  <M.icon /> {M.label}
                </Button>
              );
            })}
            <Button size="sm" variant="ghost" onClick={() => setShowImport(!showImport)}>
              <Upload /> Import chat
            </Button>
          </div>
        }
      />
      {showImport ? (
        <CardBody className="space-y-2 border-b border-line bg-surface-muted/50">
          <Label htmlFor="imp" hint="one per line: time, name, message (time as 75, 1:15 or 1:02:03)">Paste a chat script (CSV)</Label>
          <Textarea id="imp" rows={6} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder={"0:45, Priya, Hello from Pune!\n1:30, Rahul, Is this live?\n12:05, Anita, This is so helpful"} className="font-mono text-xs" />
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              onClick={() => {
                const { lines, errors } = parseChatScript(importText);
                const fit = lines.filter((l) => l.at <= w.durationMinutes * 60);
                setItems([...items, ...fit]);
                toast.success(`Added ${fit.length} chat messages${errors.length ? `; skipped lines ${errors.slice(0, 5).join(", ")}${errors.length > 5 ? "…" : ""}` : ""}.`);
                setImportText("");
                setShowImport(false);
              }}
              disabled={!importText.trim()}
            >
              Add messages
            </Button>
            <label className="cursor-pointer text-sm text-brand hover:underline">
              or choose a .csv file
              <input type="file" accept=".csv,.txt,.tsv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then(setImportText); }} />
            </label>
          </div>
        </CardBody>
      ) : null}
      <div className="flex flex-wrap gap-1.5 border-b border-line px-5 py-2.5 text-sm">
        <FilterChip on={filter === "all"} onClick={() => setFilter("all")}>All ({items.length})</FilterChip>
        {(Object.keys(TYPE_META) as Interaction["type"][]).map((t) => (counts[t] ? <FilterChip key={t} on={filter === t} onClick={() => setFilter(t)}>{TYPE_META[t].label} ({counts[t]})</FilterChip> : null))}
        {filter === "chat" && counts.chat ? (
          <ConfirmButton className="ml-auto h-auto px-1 py-0 text-danger" title="Remove all chat messages?" description="Every scripted chat message is removed from this webinar when you save." confirmLabel="Remove all" onConfirm={() => setItems(items.filter((i) => i.type !== "chat"))}>
            Remove all chat
          </ConfirmButton>
        ) : null}
      </div>
      {shown.length === 0 ? <p className="p-8 text-center text-sm text-muted">Nothing here yet. Add a moment above.</p> : null}
      <ul className="divide-y divide-line">
        {shown.map((i) => {
          const M = TYPE_META[i.type];
          const expanded = open === i.id;
          return (
            <li key={i.id} className={cn(expanded && "bg-surface-muted/40")}>
              <div className="flex items-center gap-3 px-5 py-2.5">
                <ClockInput aria-label={`Time of ${M.label.toLowerCase()} "${summary(i)}"`} value={i.at} max={w.durationMinutes * 60} onChange={(at) => update(i.id, { at })} />
                <Badge tone={M.tone}>
                  <M.icon className="mr-1 inline size-3" />
                  {M.label}
                </Badge>
                <button type="button" onClick={() => setOpen(expanded ? null : i.id)} className="min-w-0 flex-1 truncate text-left text-sm text-ink hover:underline">
                  {summary(i)}
                </button>
                <button type="button" aria-label={`Remove ${M.label.toLowerCase()} "${summary(i)}"`} onClick={() => remove(i.id)} className="rounded p-1.5 text-muted hover:bg-surface-muted hover:text-danger">
                  <Trash2 className="size-4" />
                </button>
              </div>
              {expanded ? <MomentForm item={i} onChange={(p) => update(i.id, p)} durationSeconds={w.durationMinutes * 60} /> : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

const summary = (i: Interaction) =>
  i.type === "chat" ? `${i.host ? "🎙 " : ""}${i.name}: ${i.text}` : i.type === "offer" ? `${i.title} → ${i.buttonLabel}` : i.type === "poll" ? `${i.question} (${i.options.length} options, ${i.duration}s)` : i.type === "handout" ? i.name : i.text;

function FilterChip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={cn("rounded-full px-2.5 py-0.5", on ? "bg-brand text-on-brand" : "text-muted hover:bg-surface-muted hover:text-ink")}>
      {children}
    </button>
  );
}

function ClockInput({ value, max, onChange, "aria-label": label = "Time" }: { value: number; max: number; onChange: (s: number) => void; "aria-label"?: string }) {
  const [text, setText] = useState(formatClock(value));
  return (
    <Input
      value={text}
      aria-label={label}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const s = parseClock(text);
        if (s === null || s > max) return setText(formatClock(value));
        onChange(s);
        setText(formatClock(s));
      }}
      className="h-8 w-20 font-mono text-xs tabular-nums"
    />
  );
}

function MomentForm({ item, onChange, durationSeconds }: { item: Interaction; onChange: (p: Partial<Interaction>) => void; durationSeconds: number }) {
  const field = "grid gap-3 px-5 pb-4 sm:grid-cols-2";
  switch (item.type) {
    case "chat":
      return (
        <div className={field}>
          <div>
            <Label>Name</Label>
            <Input aria-label="Name" value={item.name} onChange={(e) => onChange({ name: e.target.value })} />
          </div>
          <label className="flex items-end gap-2 pb-2 text-sm">
            <input type="checkbox" checked={Boolean(item.host)} onChange={(e) => onChange({ host: e.target.checked })} className="accent-[var(--brand)]" /> From the host
          </label>
          <div className="sm:col-span-2">
            <Label>Message</Label>
            <Input aria-label="Message" value={item.text} onChange={(e) => onChange({ text: e.target.value })} />
          </div>
        </div>
      );
    case "offer":
      return (
        <div className={field}>
          <div>
            <Label>Headline</Label>
            <Input aria-label="Headline" value={item.title} onChange={(e) => onChange({ title: e.target.value })} />
          </div>
          <div>
            <Label>Button text</Label>
            <Input aria-label="Button text" value={item.buttonLabel} onChange={(e) => onChange({ buttonLabel: e.target.value })} />
          </div>
          <div className="sm:col-span-2">
            <Label hint="e.g. a checkout link from Payments">Button link</Label>
            <Input aria-label="Button link" value={item.url} onChange={(e) => onChange({ url: e.target.value })} />
          </div>
          <div className="sm:col-span-2">
            <Label>Short description</Label>
            <Input aria-label="Short description" value={item.description ?? ""} onChange={(e) => onChange({ description: e.target.value })} />
          </div>
          <div>
            <Label hint="optional">Image link</Label>
            <div className="flex items-center gap-2">
              <Input aria-label="Image link" className="min-w-0 flex-1" value={item.image ?? ""} placeholder="https://…" onChange={(e) => onChange({ image: e.target.value })} />
              <LibraryPicker kind="image" onPick={(f) => onChange({ image: f.url })} />
            </div>
          </div>
          <div>
            <Label hint="optional">Hide again at</Label>
            <ClockInput aria-label="Hide again at" value={item.until ?? durationSeconds} max={durationSeconds} onChange={(s) => onChange({ until: s >= durationSeconds ? null : s })} />
          </div>
          <div>
            <Label hint="optional">Countdown (minutes)</Label>
            <Input aria-label="Countdown (minutes)" type="number" min={0} value={item.countdownMinutes ?? 0} onChange={(e) => onChange({ countdownMinutes: Number(e.target.value) || null })} />
          </div>
          <div>
            <Label hint="optional, counts down">Spots left</Label>
            <Input aria-label="Spots left" type="number" min={0} value={item.spots ?? 0} onChange={(e) => onChange({ spots: Number(e.target.value) || null })} />
          </div>
        </div>
      );
    case "poll":
      return (
        <div className={field}>
          <div className="sm:col-span-2">
            <Label>Question</Label>
            <Input aria-label="Question" value={item.question} onChange={(e) => onChange({ question: e.target.value })} />
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label>Options</Label>
            {item.options.map((o, idx) => (
              <div key={idx} className="flex gap-2">
                <Input value={o} onChange={(e) => onChange({ options: item.options.map((x, j) => (j === idx ? e.target.value : x)) })} aria-label={`Option ${idx + 1}`} />
                {item.options.length > 2 ? (
                  <Button size="sm" variant="ghost" onClick={() => onChange({ options: item.options.filter((_, j) => j !== idx) })}>
                    <Trash2 />
                  </Button>
                ) : null}
              </div>
            ))}
            {item.options.length < 6 ? (
              <button type="button" className="text-sm text-brand hover:underline" onClick={() => onChange({ options: [...item.options, `Option ${item.options.length + 1}`] })}>
                + Add option
              </button>
            ) : null}
          </div>
          <div>
            <Label>Open for (seconds)</Label>
            <Input aria-label="Open for (seconds)" type="number" min={10} max={3600} value={item.duration} onChange={(e) => onChange({ duration: Number(e.target.value) })} />
          </div>
          <label className="flex items-end gap-2 pb-2 text-sm">
            <input type="checkbox" checked={item.showResults} onChange={(e) => onChange({ showResults: e.target.checked })} className="accent-[var(--brand)]" /> Show results after answering
          </label>
        </div>
      );
    case "handout":
      return (
        <div className={field}>
          <div>
            <Label>Name</Label>
            <Input aria-label="Name" value={item.name} onChange={(e) => onChange({ name: e.target.value })} />
          </div>
          <div>
            <Label hint="Drive, Dropbox…">Link</Label>
            <Input aria-label="Link" value={item.url} onChange={(e) => onChange({ url: e.target.value })} />
          </div>
        </div>
      );
    case "announcement":
      return (
        <div className={field}>
          <div className="sm:col-span-2">
            <Label>Text (shows as a banner above the video)</Label>
            <Input aria-label="Text (shows as a banner above the video)" value={item.text} onChange={(e) => onChange({ text: e.target.value })} />
          </div>
          <div>
            <Label hint="optional">Hide again at</Label>
            <ClockInput aria-label="Hide again at" value={item.until ?? durationSeconds} max={durationSeconds} onChange={(s) => onChange({ until: s >= durationSeconds ? null : s })} />
          </div>
        </div>
      );
  }
}

// ── Reminder emails ──────────────────────────────────────────────────────────────────────

function Reminders({ value, onChange }: { value: Record<ReminderKey, ReminderSetting>; onChange: (v: Record<ReminderKey, ReminderSetting>) => void }) {
  const [open, setOpen] = useState<ReminderKey | null>(null);
  const set = (k: ReminderKey, patch: Partial<ReminderSetting>) => onChange({ ...value, [k]: { ...value[k], ...patch } });
  return (
    <Card>
      <CardHeader title="Reminder emails" description="Sent from your connected email account, with times in each person's own time zone. Merge fields: {{first_name}}, {{webinar}}, {{date_time}}, {{link}}." />
      <ul className="divide-y divide-line">
        {REMINDER_KINDS.map((k) => {
          const v = value[k.key];
          const expanded = open === k.key;
          return (
            <li key={k.key} className="px-5 py-3">
              <div className="flex items-center gap-3">
                <input type="checkbox" checked={v.enabled} onChange={(e) => set(k.key, { enabled: e.target.checked })} aria-label={`Send: ${k.label}`} className="accent-[var(--brand)]" />
                <div className="min-w-0 flex-1">
                  <p className={cn("text-sm font-medium", v.enabled ? "text-ink" : "text-muted line-through")}>{k.label}</p>
                  <p className="truncate text-xs text-muted">{k.when} · {v.subject}</p>
                </div>
                <Button size="sm" variant="ghost" onClick={() => setOpen(expanded ? null : k.key)}>{expanded ? "Done" : "Edit"}</Button>
              </div>
              {expanded ? (
                <div className="mt-3 space-y-2">
                  <Input value={v.subject} aria-label={`${k.label} subject`} onChange={(e) => set(k.key, { subject: e.target.value })} />
                  <Textarea rows={6} value={v.body} aria-label={`${k.label} text`} onChange={(e) => set(k.key, { body: e.target.value })} />
                  <button type="button" className="text-xs text-brand hover:underline" onClick={() => set(k.key, { ...REMINDER_DEFAULTS[k.key] })}>Reset to the default wording</button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** "How do I get this link?": going live on YouTube from the browser, no stream key or software. */
function LiveLinkHelp() {
  return (
    <Dialog
      title="How do I get this link?"
      description="Go live from YouTube Studio in your browser: no stream key or software needed."
      trigger={
        <button type="button" className="text-xs font-medium text-brand hover:underline">
          How do I get this link?
        </button>
      }
    >
      <ol className="list-decimal space-y-2 pl-5 text-sm text-ink">
        <li>
          In <b>YouTube Studio</b> click <b>Create</b> → <b>Go live</b>, then choose <b>Webcam</b> (it streams from your browser).
        </li>
        <li>Give it a title and set the date and time (unlisted is fine).</li>
        <li>
          Click <b>Share</b> and copy the stream&apos;s link (youtube.com/live/… or youtu.be/…).
        </li>
        <li>Paste it here and save.</li>
      </ol>
      <p className="mt-4 rounded-lg bg-surface-muted p-3 text-sm text-muted">
        <b className="text-ink">Do it a day early.</b> A channel&apos;s first-ever live needs YouTube to turn on live streaming, which can take up to 24 hours.
      </p>
      <p className="mt-3 text-sm text-muted">
        Tip: to show slides or share your screen, use <b className="text-ink">StreamYard</b> (free, in the browser) and send it to YouTube, then paste that stream&apos;s link here.
      </p>
    </Dialog>
  );
}
