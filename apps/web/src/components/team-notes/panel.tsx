"use client";

import { Check, CircleAlert, Link2, Loader2, Lock, MessagesSquare, MoreHorizontal, NotebookPen, Pencil, Plus, Trash2, X } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { deleteTeamNoteAction, newTeamNoteAction, saveTeamNoteAction, teamNotesAction } from "@/app/agency/[agencyId]/chat/actions";
import { saveProjectNoteAction } from "@/app/s/[subAccountId]/projects/actions";
import { IntentLink as Link } from "@/components/intent-link";
import { Button } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import type { NoteEditorHandle } from "./editor";
import { closeNotesPanel, useNotesPanel } from "./panel-state";

// The editor's code comes only to the team, and only where there's a note.
const NoteEditor = dynamic(() => import("./editor").then((m) => m.NoteEditor), { ssr: false, loading: () => <p className="text-sm text-subtle">Opening…</p> });

export type TeamNote = { id: string; title: string; content: string; updatedAt: string; updatedBy: string | null };
/** What a save came back with: saved, or the version a colleague saved in the meantime. */
export type NoteSave = { saved: true; updatedAt: string; updatedBy: string | null } | { saved: false; current: Omit<TeamNote, "id"> };
export type ProjectNote = { projectId: string; content: string; updatedAt: string };

const PROJECT = "project";
const UNTITLED = "Untitled note";
const TIME = new Intl.DateTimeFormat("en-US", { timeZone: DEFAULT_TIME_ZONE, hour: "numeric", minute: "2-digit" });
const DATE = new Intl.DateTimeFormat("en-US", { timeZone: DEFAULT_TIME_ZONE, month: "short", day: "numeric" });
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: DEFAULT_TIME_ZONE });
const clock = (iso: string) => `${DAY.format(new Date(iso)) === DAY.format(new Date()) ? "" : `${DATE.format(new Date(iso))}, `}${TIME.format(new Date(iso))}`;

type Status = "saved" | "saving" | "error";

/**
 * Team notes (docs/COMM-HUB.md "Team notes"): a client's private notes for the agency's team, as tabs, edited where
 * they're read. Every change saves by itself a second after the typing stops (and on leaving); there is no Edit or Save.
 * Beside the tasks on a computer (the card scrolls inside), a screen of its own on a phone (`?panel=notes`).
 *
 * `notes` is null for someone on the project without the Client Hub: they have the project's own notes only.
 * Never render this for the client's people.
 */
export function TeamNotesPanel({ agencyId, subAccountId, clientName, notes: initial, project, className }: {
  agencyId: string;
  subAccountId: string;
  clientName: string;
  notes: TeamNote[] | null;
  project: ProjectNote | null;
  className?: string;
}) {
  const open = useNotesPanel();
  const withProject = useCallback(
    (list: TeamNote[] | null): TeamNote[] => [...(list ?? []), ...(project && (project.content.trim() || !list) ? [{ id: PROJECT, title: "Project notes", content: project.content, updatedAt: project.updatedAt, updatedBy: null }] : [])],
    [project],
  );
  const [notes, setNotes] = useState(() => withProject(initial));
  const [selected, setSelected] = useState<string | null>(() => withProject(initial)[0]?.id ?? null);
  const [status, setStatus] = useState<Status>("saved");
  const [problem, setProblem] = useState<string | null>(null);
  const [theirs, setTheirs] = useState<Omit<TeamNote, "id"> | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false); // times are in the reader's own "today": after the page is on screen

  // What's on screen now, for saves that run later (a timer, leaving the page).
  const live = useRef(notes);
  const dirty = useRef<string | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const conflict = useRef(false);
  const listed = useRef(0); // counts your own new and deleted notes: a list asked for before one is out of date
  const editor = useRef<NoteEditorHandle>(null);
  const title = useRef<HTMLTextAreaElement>(null);
  const focusWhenReady = useRef(false);
  const put = (next: TeamNote[]) => {
    live.current = next;
    setNotes(next);
  };

  const send = useCallback(
    async (n: TeamNote) => {
      if (n.id !== PROJECT) return saveTeamNoteAction(agencyId, subAccountId, n.id, n.title, n.content, n.updatedAt);
      return saveProjectNoteAction(subAccountId, project!.projectId, n.content, n.updatedAt);
    },
    [agencyId, subAccountId, project],
  );

  /** Saves what's been typed, one save at a time. True once nothing is waiting. */
  const save = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current);
    if (saving.current) await saving.current;
    const id = dirty.current;
    const note = id ? live.current.find((n) => n.id === id) : null;
    if (!note) return true;
    if (conflict.current) return false;
    dirty.current = null;
    setStatus("saving");
    const run = (async () => {
      const r = await send(note).catch(() => ({ ok: false as const, error: "Not saved: check your connection. Trying again…" }));
      if (!r.ok) {
        dirty.current ??= note.id;
        setStatus("error");
        setProblem(r.error);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => void save(), 5_000);
        return false;
      }
      if (!r.data.saved) {
        dirty.current = note.id;
        conflict.current = true;
        setTheirs(r.data.current);
        setStatus("error");
        setProblem(null);
        return false;
      }
      const { updatedAt, updatedBy } = r.data;
      put(live.current.map((n) => (n.id === note.id ? { ...n, updatedAt, updatedBy } : n)));
      setProblem(null);
      setJustSaved(true);
      if (!dirty.current) setStatus("saved");
      return true;
    })();
    saving.current = run;
    const ok = await run;
    saving.current = null;
    return ok && (dirty.current ? save() : true);
  }, [send]);

  const edit = (id: string, change: Partial<Pick<TeamNote, "title" | "content">>) => {
    put(live.current.map((n) => (n.id === id ? { ...n, ...change } : n)));
    dirty.current = id;
    setStatus("saving");
    if (conflict.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 1000);
  };

  const shown = useRef<((n: TeamNote) => void) | null>(null);
  useEffect(() => {
    shown.current = (n) => n.id === selected && editor.current?.replace(n.content);
  });

  /** Colleagues' changes: new and deleted notes, and newer text, except in the note being typed in. */
  const merge = useCallback((fresh: TeamNote[]) => {
    const mine = dirty.current;
    const known = new Map(live.current.map((n) => [n.id, n]));
    const next = fresh.map((n) => {
      const have = known.get(n.id);
      return have && (n.id === mine || have.updatedAt >= n.updatedAt) ? have : n;
    });
    // What's typed in a note a colleague just deleted stays on screen (saving it says so).
    const typing = mine ? known.get(mine) : undefined;
    if (typing && !next.some((n) => n.id === mine)) next.push(typing);
    live.current = next;
    setNotes(next);
    setSelected((cur) => (cur && next.some((n) => n.id === cur) ? cur : (next[0]?.id ?? null)));
    for (const n of next) if (n.id !== mine && known.get(n.id) && known.get(n.id)!.content !== n.content) shown.current?.(n);
  }, []);

  // The editor's code is here before the first note is opened, so typing straight after "+ New" goes into it.
  useEffect(() => void import("./editor"), []);
  const hub = initial !== null;
  useEffect(() => {
    if (hub) merge(withProject(initial));
  }, [hub, initial, merge, withProject]);
  // The page can come from the browser's Back cache: ask for the notes as they are now, then every 20 s while looking.
  useEffect(() => {
    setReady(true);
    if (!hub) return;
    const pull = async () => {
      if (document.visibilityState !== "visible" || saving.current) return;
      const at = listed.current;
      const r = await teamNotesAction(agencyId, subAccountId).catch(() => null);
      if (r?.ok && !saving.current && at === listed.current) merge([...r.data, ...live.current.filter((n) => n.id === PROJECT)]);
    };
    void pull();
    const t = setInterval(() => void pull(), 20_000);
    return () => clearInterval(t);
  }, [hub, agencyId, subAccountId, merge]);
  // Leaving within that second still saves it: another page, another client, the phone's home button, closing the tab.
  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && void save();
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!dirty.current && !saving.current) return;
      void save();
      e.preventDefault();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", onUnload);
      void save();
      clearTimeout(timer.current);
    };
  }, [save]);
  useEffect(() => {
    if (!justSaved) return;
    const t = setTimeout(() => setJustSaved(false), 60_000);
    return () => clearTimeout(t);
  }, [justSaved, notes]);

  const note = notes.find((n) => n.id === selected) ?? null;
  const pick = async (id: string) => {
    if (id === selected) return;
    if (!(await save())) return void toast.error(conflict.current ? "Choose which version to keep first." : "This note isn't saved yet. Try again in a moment.");
    setSelected(id);
    setJustSaved(false);
    setStatus("saved");
  };
  const add = async () => {
    if (busy || !(await save())) return;
    setBusy(true);
    const r = await newTeamNoteAction(agencyId, subAccountId).catch(() => ({ ok: false as const, error: "That didn't work. Check your connection and try again." }));
    setBusy(false);
    if (!r.ok) return void toast.error(r.error);
    listed.current++;
    const at = live.current.findIndex((n) => n.id === PROJECT);
    const list = live.current.filter((n) => n.id !== r.data.id);
    put(at < 0 ? [...list, r.data] : [...list.slice(0, at), r.data, ...list.slice(at)]);
    setSelected(r.data.id);
    setTimeout(() => title.current?.focus(), 0);
  };
  const remove = async () => {
    if (!note || !confirm(note.id === PROJECT ? "Clear the project notes? Your team won't be able to get them back." : `Delete the note “${note.title || UNTITLED}”? Your team won't be able to get it back.`)) return;
    clearTimeout(timer.current);
    if (saving.current) await saving.current;
    const wasDirty = dirty.current;
    dirty.current = null;
    const r = await (note.id === PROJECT ? saveProjectNoteAction(subAccountId, project!.projectId, "") : deleteTeamNoteAction(agencyId, subAccountId, note.id)).catch(() => ({ ok: false as const, error: "That didn't work. Check your connection and try again." }));
    if (!r.ok) {
      dirty.current = wasDirty;
      return void toast.error(r.error);
    }
    listed.current++;
    conflict.current = false;
    setTheirs(null);
    setStatus("saved");
    const next = live.current.filter((n) => n.id !== note.id);
    if (note.id === PROJECT && !hub) return void (edit(PROJECT, { content: "" }), editor.current?.replace(""));
    put(next);
    setSelected(next[0]?.id ?? null);
  };
  /** After a colleague's version came back: keep yours over it, or take theirs. */
  const settle = (keep: "mine" | "theirs") => {
    if (!note || !theirs) return;
    conflict.current = false;
    setTheirs(null);
    if (keep === "theirs") {
      dirty.current = null;
      put(live.current.map((n) => (n.id === note.id ? { ...n, ...theirs, title: n.id === PROJECT ? n.title : theirs.title } : n)));
      editor.current?.replace(theirs.content);
      return setStatus("saved");
    }
    put(live.current.map((n) => (n.id === note.id ? { ...n, updatedAt: theirs.updatedAt } : n)));
    dirty.current = note.id;
    void save();
  };

  const chip = "inline-flex h-7 shrink-0 items-center rounded-lg px-2.5 text-xs font-medium whitespace-nowrap";
  return (
    <section
      aria-label="Team notes"
      data-team-notes
      className={cn(
        "flex min-w-0 flex-col bg-surface",
        // A phone: the whole screen (above the keyboard: the chat screen's own height), or not at all.
        "max-lg:fixed max-lg:inset-x-0 max-lg:top-[var(--chat-top,0px)] max-lg:z-40 max-lg:h-[var(--chat-height,100dvh)] max-lg:pt-[env(safe-area-inset-top)] max-lg:pb-[env(safe-area-inset-bottom)]",
        !open && "max-lg:hidden",
        "lg:overflow-hidden lg:rounded-2xl lg:border lg:border-line lg:shadow-xs",
        className,
      )}
    >
      <header className="flex shrink-0 items-center gap-2.5 px-4 pt-3 pb-2">
        <button type="button" onClick={closeNotesPanel} aria-label="Close team notes" className="-ml-1.5 rounded-lg p-1.5 text-muted hover:bg-surface-muted hover:text-ink lg:hidden">
          <X className="size-5" />
        </button>
        <span className="hidden size-9 shrink-0 items-center justify-center rounded-xl bg-warning/15 text-warning-strong lg:inline-flex">
          <NotebookPen className="size-4.5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-semibold text-ink">Team notes</h3>
          <p className="flex min-w-0 text-xs text-muted">
            <span className="truncate font-medium text-ink lg:hidden">{clientName}</span>
            <span className="shrink-0"><span className="lg:hidden">&nbsp;· </span>Only your agency&apos;s team sees these.</span>
          </p>
        </div>
        {note ? (
          <DropdownMenu
            trigger={
              <button type="button" aria-label="Note options" className="shrink-0 rounded-lg p-1.5 text-muted hover:bg-surface-muted hover:text-ink">
                <MoreHorizontal className="size-4" />
              </button>
            }
          >
            <DropdownItem onSelect={() => editor.current?.addLink()}><Link2 /> Add a link</DropdownItem>
            {note.id !== PROJECT ? <DropdownItem onSelect={() => setTimeout(() => title.current?.select(), 60)}><Pencil /> Rename note</DropdownItem> : null}
            <DropdownSeparator />
            <DropdownItem danger onSelect={() => void remove()}><Trash2 /> {note.id === PROJECT ? "Clear project notes" : "Delete note"}</DropdownItem>
          </DropdownMenu>
        ) : null}
      </header>

      {/* "+ New" stays in view however many notes there are. */}
      <div className="flex shrink-0 gap-1.5 px-4 pb-2.5">
        <div role="tablist" aria-label="Notes" className="no-scrollbar flex min-w-0 gap-1.5 overflow-x-auto">
          {notes.map((n) => (
            <button key={n.id} type="button" role="tab" aria-selected={n.id === selected} onClick={() => void pick(n.id)} className={cn(chip, n.id === selected ? "bg-warning/15 text-warning-strong ring-1 ring-warning/30 ring-inset" : "bg-surface-muted text-muted hover:text-ink")}>
              <span className="max-w-44 truncate">{n.title.trim() || UNTITLED}</span>
            </button>
          ))}
        </div>
        {hub ? (
          <button type="button" onClick={() => void add()} disabled={busy} aria-label="New note" className={cn(chip, "gap-1 border border-dashed border-line-strong text-muted hover:text-ink")}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />} New
          </button>
        ) : null}
      </div>

      {note ? (
        <>
          <div className="shrink-0 border-t border-line px-4 pt-3">
            {note.id === PROJECT ? (
              <h4 className="text-xl leading-tight font-bold text-ink">Project notes</h4>
            ) : (
              <textarea
                ref={title}
                aria-label="Note title"
                rows={1}
                maxLength={200}
                value={note.title === UNTITLED ? "" : note.title}
                placeholder={UNTITLED}
                onChange={(e) => edit(note.id, { title: e.target.value.replace(/\n/g, " ") })}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  if (!editor.current?.focus()) focusWhenReady.current = true;
                }}
                className="block max-h-24 w-full resize-none bg-transparent text-xl leading-tight font-bold text-ink outline-none [field-sizing:content] placeholder:text-subtle"
              />
            )}
            <div className="mt-1.5 mb-2 flex min-h-5 items-center gap-2 text-xs text-muted" data-note-status={status}>
              <span role="status" className="min-w-0 flex-1 truncate">
                {status === "saving" ? (
                  "Saving…"
                ) : status === "error" ? (
                  <span className="text-danger" title={problem ?? undefined}><CircleAlert className="mr-1 inline size-3.5 align-[-2px]" aria-hidden />{theirs ? "Not saved yet" : problem}</span>
                ) : (
                  <>
                    <Check className="mr-1 inline size-3.5 align-[-2px] text-success-strong" aria-hidden />
                    <span className="text-success-strong">Saved</span>
                    {justSaved ? " · just now" : ""}
                    {ready ? ` · ${note.updatedBy ? `${note.updatedBy}, ` : ""}${clock(note.updatedAt)}` : ""}
                  </>
                )}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-muted px-2 py-0.5 font-medium"><Lock className="size-3" aria-hidden /> Team only</span>
            </div>
            {theirs ? (
              <div role="alert" className="mb-2 rounded-lg border border-warning/30 bg-warning/10 p-2.5 text-xs text-ink">
                <p>{theirs.updatedBy ?? "A colleague"} changed this note while you were typing. Which version should it keep?</p>
                <div className="mt-2 flex gap-2">
                  <Button size="sm" variant="secondary" onClick={() => settle("mine")}>Keep mine</Button>
                  <Button size="sm" variant="ghost" onClick={() => settle("theirs")}>Use theirs</Button>
                </div>
              </div>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4" data-note-scroll>
            <NoteEditor
              key={note.id}
              ref={editor}
              onReady={() => {
                if (focusWhenReady.current) editor.current?.focus();
                focusWhenReady.current = false;
              }}
              content={note.content}
              onChange={(content) => edit(note.id, { content })}
            />
          </div>
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 border-t border-line p-6 text-center text-sm text-muted">
          <p>No notes yet. Keep logins, preferences and links here for the team.</p>
          {hub ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void add()}><Plus /> Write the first note</Button> : null}
        </div>
      )}

      <footer className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-2 text-xs text-muted">
        {hub ? (
          <Link href={`/agency/${agencyId}/chat?notes=${subAccountId}&old=1`} className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
            <MessagesSquare className="size-3.5" aria-hidden /> Earlier team chat →
          </Link>
        ) : null}
        <span className="ml-auto">Saves automatically</span>
        {note ? (
          <button type="button" onClick={() => void remove()} aria-label={note.id === PROJECT ? "Clear project notes" : "Delete note"} className="-mr-1.5 rounded-lg p-1.5 text-muted hover:text-danger lg:hidden">
            <Trash2 className="size-4" />
          </button>
        ) : null}
      </footer>
    </section>
  );
}
