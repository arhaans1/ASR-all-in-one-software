"use client";

import type { ChatView } from "@asr/core";
import { MessageCircleQuestionMark, Send, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { supportChatHandoffAction, supportChatLoadAction, supportChatSendAction } from "@/app/support/chat-actions";
import { Button, cn, Textarea } from "@/components/ui";
import { chatEnterSends } from "@/lib/chat-enter";
import { HELP_CHAT_EVENT } from "./help-chat-event";

/** The sidebar's "Ask for help" button: opens (or closes) the help chat panel. */
export function SupportChatButton() {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(HELP_CHAT_EVENT))}
      aria-haspopup="dialog"
      data-help-chat-button=""
      className="mb-2 flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-ink hover:bg-surface-muted"
    >
      <MessageCircleQuestionMark className="size-4 text-muted" aria-hidden />
      Ask for help
    </button>
  );
}

/**
 * The Help chat (docs/SUPPORT.md "Support chat"): a sidebar button that opens a chat panel. The assistant answers from
 * the help articles; "Talk to a person" passes the chat to whoever answers it (ASR's support team for an agency's people, the agency
 * for its client accounts when it turned the client chat on), named by `who`, who answer in it, and "Raise a ticket"
 * turns it into a ticket. The open chat is remembered per workspace in this browser. Rendered once in the app frame;
 * the sidebar's {@link SupportChatButton} opens it. Full screen on a phone.
 */
export function SupportChat({ agencyId, subAccountId, helpBase, who }: { agencyId: string; subAccountId: string | null; helpBase: string; who: string }) {
  const storageKey = `asr-support-chat:${subAccountId ?? agencyId}`;
  const [open, setOpen] = useState(false);
  const [chat, setChat] = useState<ChatView | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const toggle = () => setOpen((o) => !o);
    window.addEventListener(HELP_CHAT_EVENT, toggle);
    return () => window.removeEventListener(HELP_CHAT_EVENT, toggle);
  }, []);

  const load = useCallback(
    async (id: string) => {
      const r = await supportChatLoadAction(id);
      if (r.ok) {
        if (r.data && r.data.status !== "solved") setChat(r.data);
        else {
          setChat(null);
          localStorage.removeItem(storageKey);
        }
      }
    },
    [storageKey],
  );

  // The remembered chat comes back when the panel opens.
  useEffect(() => {
    if (!open || chat) return;
    const id = localStorage.getItem(storageKey);
    if (id) void load(id);
  }, [open, chat, load, storageKey]);

  // While a person has the chat, their replies show up without reloading.
  useEffect(() => {
    if (!open || !chat || chat.status === "bot") return;
    const t = setInterval(() => void load(chat.threadId), 8000);
    return () => clearInterval(t);
  }, [open, chat, load]);

  // A block body: newer browsers return a Promise from scrollIntoView, which React would take for a cleanup function.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [chat?.messages.length, open]);

  const send = () => {
    const text = draft.trim();
    if (!text || pending) return;
    setError(null);
    start(async () => {
      const r = await supportChatSendAction({ agencyId, subAccountId }, chat?.threadId ?? null, text);
      if (!r.ok) return setError(r.error);
      setDraft("");
      setChat(r.data);
      localStorage.setItem(storageKey, r.data.threadId);
    });
  };

  const handOff = (asTicket: boolean) => {
    if (!chat || pending) return;
    setError(null);
    start(async () => {
      const r = await supportChatHandoffAction(chat.threadId, asTicket);
      if (!r.ok) return setError(r.error);
      setChat(r.data);
    });
  };

  const newChat = () => {
    setChat(null);
    setError(null);
    localStorage.removeItem(storageKey);
  };

  const withPerson = chat && chat.status !== "bot";
  const lastAssistant = chat?.status === "bot" && chat.messages.at(-1)?.from === "assistant";

  return (
    <>
      {open ? (
        <section
          role="dialog"
          aria-label="Help chat"
          className="fixed inset-0 z-50 flex flex-col bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:inset-auto sm:right-4 sm:bottom-4 sm:max-h-[min(36rem,calc(100vh-2rem))] sm:w-[min(24rem,calc(100vw-2rem))] sm:rounded-xl sm:border sm:border-line sm:p-0 sm:shadow-xl print:hidden"
        >
          <header className="flex items-center gap-2 border-b border-line px-4 py-3">
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-ink">Help</h2>
              <p className="truncate text-xs text-muted">
                {withPerson
                  ? chat.kind === "ticket"
                    ? `Ticket #${chat.number}: ${who} will reply here and by email`
                    : `With ${who}: they'll reply here`
                  : `Answers from the help articles · ${who} if you need a person`}
              </p>
            </div>
            {chat ? (
              <Button variant="ghost" size="sm" onClick={newChat}>
                New chat
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)} aria-label="Close help chat">
              <X />
            </Button>
          </header>

          <div className="min-h-40 flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm" aria-live="polite">
            {!chat ? (
              <p className="text-muted">
                Ask a question about using the app. The assistant answers from the{" "}
                <Link href={helpBase} className="text-brand underline">
                  help articles
                </Link>
                . If you need a person, pass the chat to {who} at any time: they reply here, or by email for a ticket.
              </p>
            ) : (
              chat.messages.map((m) =>
                m.from === "update" ? (
                  <p key={m.id} className="text-center text-xs text-muted" data-chat-message="update">
                    {m.body}
                  </p>
                ) : (
                  <div key={m.id} data-chat-message={m.from} className={cn("flex", m.from === "you" ? "justify-end" : "justify-start")}>
                    <div
                      className={cn(
                        "max-w-[85%] rounded-xl px-3 py-2 whitespace-pre-wrap",
                        m.from === "you" ? "bg-brand text-on-brand" : m.from === "support" ? "border border-brand/30 bg-surface" : "bg-surface-muted text-ink",
                      )}
                    >
                      {m.from === "support" ? <p className="mb-1 text-xs font-medium text-muted">{who}</p> : null}
                      {m.body}
                      {m.articles.length ? (
                        <ul className="mt-2 space-y-1 border-t border-line pt-2 text-xs">
                          {m.articles.map((a) => (
                            <li key={a.slug}>
                              <Link href={`${helpBase}/${a.slug}`} className="text-brand underline" onClick={() => setOpen(false)}>
                                {a.title}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  </div>
                ),
              )
            )}
            {pending ? <p className="text-xs text-muted">…</p> : null}
            <div ref={endRef} />
          </div>

          {lastAssistant ? (
            <div className="flex flex-wrap gap-2 border-t border-line px-4 py-2">
              <Button variant="secondary" size="sm" onClick={() => handOff(false)} disabled={pending}>
                Talk to a person
              </Button>
              <Button variant="ghost" size="sm" onClick={() => handOff(true)} disabled={pending}>
                Raise a ticket
              </Button>
            </div>
          ) : null}
          {withPerson && chat.kind === "chat" ? (
            <div className="border-t border-line px-4 py-2 text-xs text-muted">
              Can&apos;t wait here?{" "}
              <button type="button" className="text-brand underline" onClick={() => handOff(true)} disabled={pending}>
                Turn it into a ticket
              </button>{" "}
              and get the answer by email.
            </div>
          ) : null}

          <form
            className="flex items-end gap-2 border-t border-line p-3"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <Textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              enterKeyHint="enter"
              onKeyDown={(e) => {
                if (chatEnterSends(e)) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={2}
              maxLength={4000}
              placeholder={chat ? "Write a message" : "How do I…?"}
              aria-label="Your message"
              className="min-h-0 flex-1 resize-none"
            />
            <Button type="submit" size="sm" disabled={pending || !draft.trim()} aria-label="Send">
              <Send />
            </Button>
          </form>
          {error ? (
            <p role="alert" className="px-4 pb-3 text-xs text-danger">
              {error}
            </p>
          ) : null}
        </section>
      ) : null}
    </>
  );
}
