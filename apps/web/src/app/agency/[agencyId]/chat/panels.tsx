"use client";

import { Plus, Send, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, cn, Input, Textarea } from "@/components/ui";
import { deleteTeamNoteAction, markTeamChatReadAction, newTeamNoteAction, postTeamChatAction, saveTeamNoteAction } from "./actions";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

type Message = { id: string; body: string; createdAt: string; authorUserId: string | null; author: string };
type Note = { id: string; title: string; content: string; updatedAt: string; updatedBy: string | null };
const TIME = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export function TeamChatThread({ agencyId, subAccountId, me, unread, messages }: { agencyId: string; subAccountId: string; me: string; unread: number; messages: Message[] }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [pending, start] = useTransition();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);
  useEffect(() => {
    // Clears the unread count beside this client (and in the menu) once it's read.
    if (unread > 0) void markTeamChatReadAction(agencyId, subAccountId).then(() => router.refresh());
  }, [agencyId, subAccountId, unread, messages.length, router]);
  // New messages from colleagues every 15 s while the tab is visible.
  useEffect(() => {
    const id = setInterval(() => document.visibilityState === "visible" && router.refresh(), 15_000);
    return () => clearInterval(id);
  }, [router]);
  const send = () =>
    start(async () => {
      if (!body.trim()) return;
      const r = await postTeamChatAction(agencyId, subAccountId, body);
      if (!r.ok) return void toast.error(r.error);
      setBody("");
      router.refresh();
    });
  return (
    <>
      <div className="flex-1 space-y-3 overflow-y-auto p-4" style={{ maxHeight: "60vh" }}>
        {messages.length === 0 ? <p className="py-10 text-center text-sm text-muted">No messages yet. Start the conversation.</p> : null}
        {messages.map((m) => {
          const mine = m.authorUserId === me;
          return (
            <div key={m.id} className={cn("flex", mine ? "justify-end" : "justify-start")}>
              <div className={cn("max-w-[80%] rounded-2xl px-3.5 py-2 text-sm", mine ? "bg-brand text-on-brand" : "bg-surface-muted text-ink")}>
                <p className="whitespace-pre-wrap">{m.body}</p>
                <p className={cn("mt-1 text-[11px]", mine ? "text-white/70" : "text-muted")}>{mine ? "You" : m.author} · {TIME.format(new Date(m.createdAt))}</p>
              </div>
            </div>
          );
        })}
        <div ref={end} />
      </div>
      <form className="flex items-end gap-2 border-t border-line p-3" onSubmit={(e) => (e.preventDefault(), send())}>
        <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={2} aria-label="Message" placeholder="Message your team… (Ctrl+Enter to send)" className="min-h-[44px] flex-1" onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && send()} />
        <Button type="submit" aria-label="Send" disabled={pending || !body.trim()}><Send /></Button>
      </form>
    </>
  );
}

export function TeamNotes({ agencyId, subAccountId, notes }: { agencyId: string; subAccountId: string; notes: Note[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string | null>(notes[0]?.id ?? null);
  const note = notes.find((n) => n.id === selected) ?? null;
  const [title, setTitle] = useState(note?.title ?? "");
  const [content, setContent] = useState(note?.content ?? "");
  const [saved, setSaved] = useState(true);
  const [, start] = useTransition();
  useEffect(() => {
    setTitle(note?.title ?? "");
    setContent(note?.content ?? "");
    setSaved(true);
  }, [note?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveNow = async () => {
    if (saved || !note) return true;
    const r = await saveTeamNoteAction(agencyId, subAccountId, note.id, title, content);
    if (!r.ok) {
      toast.error(r.error);
      return false;
    }
    setSaved(true);
    router.refresh(); // the list shows the new title and time
    return true;
  };
  // Leaving for another client (or page) within that second still saves it.
  const latest = useRef({ id: note?.id, title, content, saved });
  latest.current = { id: note?.id, title, content, saved };
  useEffect(
    () => () => {
      const l = latest.current;
      if (!l.saved && l.id) void saveTeamNoteAction(agencyId, subAccountId, l.id, l.title, l.content);
    },
    [agencyId, subAccountId],
  );
  // Autosave a second after typing stops.
  useEffect(() => {
    if (saved || !note) return;
    const t = setTimeout(() => void saveNow(), 1000);
    return () => clearTimeout(t);
  }, [title, content, saved, note, agencyId, subAccountId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Switching notes (or adding one) within that second must not drop what was just typed.
  const pick = (id: string) =>
    start(async () => {
      if (id !== selected && (await saveNow())) setSelected(id);
    });
  const add = () =>
    start(async () => {
      if (!(await saveNow())) return;
      const r = await newTeamNoteAction(agencyId, subAccountId);
      if (!r.ok) return void toast.error(r.error);
      setSelected(r.data);
      router.refresh();
    });
  const remove = () =>
    start(async () => {
      if (!note || !confirm(`Delete the note “${title || "Untitled note"}”? Your team won't be able to get it back.`)) return;
      const r = await deleteTeamNoteAction(agencyId, subAccountId, note.id);
      if (!r.ok) return void toast.error(r.error);
      setSelected(notes.find((n) => n.id !== note.id)?.id ?? null);
      router.refresh();
    });
  return (
    <div className="grid flex-1 md:grid-cols-[220px_minmax(0,1fr)]">
      <div className="border-b border-line p-2 md:border-r md:border-b-0">
        <Button size="sm" variant="secondary" className="mb-2 w-full" onClick={add}><Plus /> New note</Button>
        <ul className="space-y-1">
          {notes.map((n) => (
            <li key={n.id}>
              <button type="button" onClick={() => pick(n.id)} className={cn("w-full rounded-md px-2 py-1.5 text-left text-sm", n.id === selected ? "bg-brand-soft text-brand" : "text-ink hover:bg-surface-muted")}>
                <span className="block truncate">{n.id === selected ? title || "Untitled note" : n.title}</span>
                <span className="block text-[11px] text-muted">{n.updatedBy ?? ""} · {TIME.format(new Date(n.updatedAt))}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {note ? (
        <div className="flex flex-col gap-2 p-3">
          <div className="flex items-center gap-2">
            <Input aria-label="Note title" value={title} onChange={(e) => (setTitle(e.target.value), setSaved(false))} className="font-medium" />
            <span className="shrink-0 text-xs text-muted">{saved ? "Saved" : "Saving…"}</span>
            <Button size="sm" variant="ghost" className="text-danger" onClick={remove} aria-label="Delete note"><Trash2 /></Button>
          </div>
          <Textarea aria-label="Note" value={content} onChange={(e) => (setContent(e.target.value), setSaved(false))} rows={16} placeholder="Logins, preferences, links, anything the team should remember about this client…" />
        </div>
      ) : (
        <p className="p-6 text-sm text-muted">No notes yet. Add one for logins, preferences or links.</p>
      )}
    </div>
  );
}
