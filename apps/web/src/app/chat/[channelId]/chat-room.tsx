"use client";

import { Loader2, Send, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { chatEnterSends } from "@/lib/chat-enter";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

type Widget = { title: string; greeting: string; color: string; askPhone: boolean; business: string; hoursText: string | null; away: boolean; awayMessage: string | null };
type Message = { id: string; direction: "inbound" | "outbound"; body: string; createdAt: string; sender: string | null; cursor: string };

const POLL_MS = 4000;
const time = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, hour: "numeric", minute: "2-digit" });

/** The visitor's side of the website chat: a short form to start, then the conversation (asks for new messages every few seconds). */
export function ChatRoom({ channelId, widget }: { channelId: string; widget: Widget }) {
  const key = `asr-chat:${channelId}`;
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const api = `/api/chat/${channelId}`;

  useEffect(() => {
    try {
      setToken(localStorage.getItem(key));
    } catch {}
    setReady(true);
  }, [key]);

  const forget = useCallback(() => {
    try {
      localStorage.removeItem(key);
    } catch {}
    setToken(null);
    setMessages([]);
  }, [key]);

  const poll = useCallback(
    async (t: string, after?: string) => {
      const r = await fetch(`${api}${after ? `?after=${encodeURIComponent(after)}` : ""}`, { headers: { "x-chat-token": t }, cache: "no-store" }).catch(() => null);
      if (!r) return;
      if (r.status === 401) return forget();
      if (!r.ok) return;
      const { messages: fresh } = (await r.json()) as { messages: Message[] };
      if (fresh.length) setMessages((old) => [...old, ...fresh.filter((m) => !old.some((o) => o.id === m.id))]);
    },
    [api, forget],
  );

  // Every few seconds while the chat is open and the tab is visible.
  const last = messages.at(-1)?.cursor;
  useEffect(() => {
    if (!token) return;
    if (!last) void poll(token);
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void poll(token, last);
    }, POLL_MS);
    return () => clearInterval(t);
  }, [token, last, poll]);

  // A block body: newer browsers return a Promise from scrollIntoView, and React would call it as the cleanup.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  async function start(form: FormData) {
    setBusy(true);
    setError("");
    const r = await fetch(api, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "start", name: form.get("name"), email: form.get("email"), phone: form.get("phone") ?? "", message: form.get("message"), hp: form.get("company") }),
    }).catch(() => null);
    setBusy(false);
    const data = r ? ((await r.json().catch(() => ({}))) as { token?: string; error?: string }) : { error: "Couldn't connect. Check your internet and try again." };
    if (!r?.ok || !data.token) return setError(data.error ?? "Something went wrong. Please try again.");
    try {
      localStorage.setItem(key, data.token);
    } catch {}
    setToken(data.token);
  }

  async function send() {
    const body = draft.trim();
    if (!body || !token) return;
    setBusy(true);
    setError("");
    const r = await fetch(api, { method: "POST", headers: { "content-type": "application/json", "x-chat-token": token }, body: JSON.stringify({ action: "send", body }) }).catch(() => null);
    setBusy(false);
    if (r?.ok) {
      setDraft("");
      await poll(token, last);
    } else {
      const data = r ? ((await r.json().catch(() => ({}))) as { error?: string }) : {};
      setError(data.error ?? "Couldn't send. Try again.");
    }
  }

  const input = "w-full rounded-lg border border-black/15 bg-white px-3 py-2 text-sm text-[#0b0b10] outline-none focus:border-black/40";
  return (
    <div className="flex h-dvh flex-col bg-white text-[#0b0b10]">
      <header className="flex items-start justify-between gap-3 px-4 py-3 text-white" style={{ background: widget.color }}>
        <div className="min-w-0">
          <p className="truncate text-base font-semibold">{widget.title}</p>
          <p className="truncate text-xs opacity-80">{widget.away ? `${widget.business} · Away` : widget.business}</p>
        </div>
        <button type="button" aria-label="Close chat" className="rounded-md p-1 hover:bg-white/15" onClick={() => window.parent.postMessage("asr-chat-close", "*")}>
          <X className="size-5" />
        </button>
      </header>

      {!ready ? null : !token ? (
        <form
          className="flex flex-1 flex-col gap-3 overflow-y-auto p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void start(new FormData(e.currentTarget));
          }}
        >
          {widget.greeting ? <p className="rounded-xl bg-black/5 px-3 py-2 text-sm whitespace-pre-line">{widget.greeting}</p> : null}
          {widget.away && widget.awayMessage ? (
            <p role="status" data-chat-away="" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm whitespace-pre-line text-amber-900">
              {widget.awayMessage}
              {widget.hoursText ? <span className="mt-1 block text-xs text-amber-800/80">Office hours: {widget.hoursText}</span> : null}
            </p>
          ) : null}
          <input name="name" required maxLength={100} aria-label="Your name" placeholder="Your name" autoComplete="name" className={input} />
          <input name="email" type="email" maxLength={200} aria-label={widget.askPhone ? "Email (or phone)" : "Email"} placeholder={widget.askPhone ? "Email (or phone)" : "Email"} autoComplete="email" required={!widget.askPhone} className={input} />
          {widget.askPhone ? <input name="phone" type="tel" maxLength={40} aria-label="Phone" placeholder="Phone with country code, e.g. +91 98765 43210" autoComplete="tel" className={input} /> : null}
          <input name="company" tabIndex={-1} autoComplete="off" aria-hidden className="hidden" />
          <textarea name="message" required maxLength={2000} rows={4} aria-label="Message" placeholder="How can we help?" className={input} />
          {error ? <p className="text-sm text-red-600">{error}</p> : null}
          <button type="submit" disabled={busy} className="mt-auto inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60" style={{ background: widget.color }}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null} Start chat
          </button>
        </form>
      ) : (
        <>
          <div role="log" aria-live="polite" aria-label="Chat messages" className="flex-1 space-y-2 overflow-y-auto p-4">
            {widget.greeting ? <p className="max-w-[85%] rounded-2xl rounded-bl-sm bg-black/5 px-3 py-2 text-sm whitespace-pre-line">{widget.greeting}</p> : null}
            {messages.map((m) => (
              <div key={m.id} className={m.direction === "inbound" ? "flex justify-end" : "flex justify-start"}>
                <div className={m.direction === "inbound" ? "max-w-[85%] rounded-2xl rounded-br-sm px-3 py-2 text-sm text-white" : "max-w-[85%] rounded-2xl rounded-bl-sm bg-black/5 px-3 py-2 text-sm"} style={m.direction === "inbound" ? { background: widget.color } : undefined}>
                  <p className="break-words whitespace-pre-line">{m.body}</p>
                  <p className={m.direction === "inbound" ? "mt-0.5 text-right text-[11px] text-white/75" : "mt-0.5 text-[11px] text-black/45"}>
                    {m.sender ? `${m.sender} · ` : ""}
                    {time.format(new Date(m.createdAt))}
                  </p>
                </div>
              </div>
            ))}
            {messages.length > 0 && messages.every((m) => m.direction === "inbound") ? (
              widget.away && widget.awayMessage ? (
                <p role="status" data-chat-away="" className="pt-1 text-center text-xs text-amber-800">{widget.awayMessage}</p>
              ) : (
                <p className="pt-1 text-center text-xs text-black/45">Thanks! We'll reply here soon. If you leave, we'll get back to you by email or phone.</p>
              )
            ) : null}
            <div ref={end} />
          </div>
          {error ? <p className="px-4 pb-1 text-sm text-red-600">{error}</p> : null}
          <form
            className="flex items-end gap-2 border-t border-black/10 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              enterKeyHint="enter"
              onKeyDown={(e) => {
                if (chatEnterSends(e)) {
                  e.preventDefault();
                  void send();
                }
              }}
              rows={1}
              maxLength={2000}
              placeholder="Write a message…"
              aria-label="Message"
              className={`${input} max-h-32 resize-none`}
            />
            <button type="submit" disabled={busy || !draft.trim()} aria-label="Send" className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg text-white disabled:opacity-50" style={{ background: widget.color }}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
            </button>
          </form>
          <button type="button" onClick={forget} className="pb-2 text-center text-[11px] text-black/40 hover:text-black/70">
            Start a new chat
          </button>
        </>
      )}
    </div>
  );
}
