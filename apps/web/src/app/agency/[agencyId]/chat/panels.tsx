"use client";

import { Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, cn, Textarea } from "@/components/ui";
import { markTeamChatReadAction, postTeamChatAction } from "./actions";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

type Message = { id: string; body: string; createdAt: string; authorUserId: string | null; author: string };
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
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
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
