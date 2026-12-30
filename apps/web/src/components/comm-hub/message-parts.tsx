"use client";

import { CHAT_URL_RE, chatPieces, type ChatFormat, type ChatMark } from "@asr/core/chat-format";
import type { CommCards } from "@asr/core/comm-cards-client";
import { commMentionToken, commQuoteLabel, isVoiceNoteMime, type CommCallEvent, type CommConversation, type CommFile, type CommMessage, type CommPerson, type CommQuote, type CommTick } from "@asr/core/comm-hub-client";
import { storedFileType } from "@asr/core/file-types";
import { Check, CheckCheck, Download, FileArchive, FileAudio, FileSpreadsheet, FileText, Film, Paperclip } from "lucide-react";
import { createContext, Fragment, useContext, type ReactNode } from "react";
import { cn } from "@/components/ui";

/** The chats' own times (bubbles, days, Message info). */
export const ZONE = "Asia/Kolkata";
const TIME = new Intl.DateTimeFormat("en-IN", { timeZone: ZONE, hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("en-IN", { timeZone: ZONE, weekday: "short", day: "numeric", month: "short", year: "numeric" });
const DAY_KEY = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

export const timeOf = (iso: string) => TIME.format(new Date(iso));
export const dayKey = (iso: string) => DAY_KEY.format(new Date(iso));
export function dayLabel(iso: string, now = new Date()) {
  const k = dayKey(iso);
  if (k === DAY_KEY.format(now)) return "Today";
  if (k === DAY_KEY.format(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  return DAY.format(new Date(iso));
}

/**
 * Extension points for later phases (docs/COMM-HUB.md "Extension slots"): a client wrapper can provide these, and the
 * chat renders them in place (the header's actions, the header ⋯ menu's extra items, each message's ⋯ menu, under each
 * message). A wrapper merges with the one around it (`useCommExtensions()`), so phases compose.
 */
export type CommExtensions = {
  headerActions?: ReactNode;
  /** A strip under the header (a live huddle). */
  banner?: ReactNode;
  menuItems?: ReactNode;
  messageMenuItems?: (m: CommMessage) => ReactNode;
  messageFooter?: (m: CommMessage) => ReactNode;
  /** A finished call's line in # General: what its "Call back" does for this person (null: no button). */
  callBack?: (e: CommCallEvent) => (() => void) | null;
  /** A person's card: what "Call" does for this viewer (null: no Call). */
  callPerson?: (p: CommPerson) => (() => void) | null;
};
export const CommExtensionsContext = createContext<CommExtensions>({});
export const useCommExtensions = () => useContext(CommExtensionsContext);

/**
 * What the open chat is, for things rendered in its slots (they render inside the ChatPane, so they can read this):
 * the conversation as this person sees it (`clientView` already applied), the open topic, its tickets and meetings,
 * and a refresh after a change.
 */
export type CommPane = {
  conversation: CommConversation;
  topicId: string;
  me: string;
  clientView: boolean;
  cards: CommCards;
  /** Shows cards the person just made or changed at once, before the next refresh. */
  putCards: (update: Partial<CommCards>) => void;
  refresh: () => Promise<void>;
  /** Shows a line above the messages (null clears it). */
  notify: (text: string | null) => void;
};
export const CommPaneContext = createContext<CommPane | null>(null);
export const useCommPane = () => useContext(CommPaneContext);

/**
 * One message's own bubble (docs/COMM-HUB.md "How messages look"): its text and files, as wide as they need. Yours are
 * tinted with the brand colour, everyone else's neutral; the first of a group has a tighter corner on its sender's side.
 * `faint`: a deleted message (outline only).
 */
export function MessageBubble({ mine, first, faint, children }: { mine: boolean; first: boolean; faint: boolean; children: ReactNode }) {
  return (
    <div
      className={cn(
        "w-fit max-w-full min-w-0 rounded-2xl border px-3 py-1.5",
        first && (mine ? "rounded-tr-md" : "rounded-tl-md"),
        faint ? "border-dashed border-line-strong" : mine ? "border-bubble-own-line bg-bubble-own" : "border-line bg-surface-muted",
      )}
      data-comm-bubble={mine ? "own" : "other"}
    >
      {children}
    </div>
  );
}

const TICKS: Record<CommTick, string> = { sent: "Sent", delivered: "Delivered", read: "Read" };
/** One grey tick: sent. Two: it reached them. Two blue: read (in a group, by everyone). */
export function Ticks({ tick }: { tick: CommTick }) {
  const Icon = tick === "sent" ? Check : CheckCheck;
  return (
    <span role="img" aria-label={TICKS[tick]} title={TICKS[tick]} data-tick={tick} className={cn("inline-flex align-[-3px]", tick === "read" ? "text-tick-read" : "text-ink/55")}>
      <Icon className="size-[15px]" strokeWidth={2.25} aria-hidden />
    </span>
  );
}

/** The quoted message at the top of a reply's bubble, and over the message box while replying. `onOpen` goes to the original. */
export function QuoteBlock({ quote, me, onOpen }: { quote: CommQuote; me: string; onOpen?: () => void }) {
  const from = quote.authorId === me ? "You" : quote.authorName;
  const text = (
    <>
      <span className="block truncate text-xs font-semibold text-bubble-link">{from}</span>
      <span className={cn("line-clamp-2 text-xs leading-snug [overflow-wrap:anywhere] text-ink/75", quote.deleted && "italic")}>{quote.body && !quote.deleted ? <Formatted body={quote.body} format={quote.format} /> : commQuoteLabel(quote)}</span>
    </>
  );
  const look = "block w-full min-w-0 rounded-lg border-l-[3px] border-brand bg-ink/5 px-2.5 py-1.5 text-left";
  if (!onOpen) return <div className={look}>{text}</div>;
  return (
    <button type="button" onClick={onOpen} className={cn(look, "mt-0.5 mb-1.5 hover:bg-ink/10")} data-comm-quote={quote.id} aria-label={`Go to the quoted message. ${from}: ${commQuoteLabel(quote)}`}>
      {text}
    </button>
  );
}

/** The end of a bubble: "(edited)" and the time (and your own message's ticks), or "Sending…". Floats so it shares the text's last line when it fits. */
export function MessageMeta({ at, edited, pending, tick }: { at: string; edited: boolean; pending: boolean; tick?: CommTick | null }) {
  return (
    <span className="float-right mt-1.5 ml-3 text-[11px] leading-4 whitespace-nowrap text-ink/65 tabular-nums select-none" data-comm-meta>
      {edited ? "(edited) " : null}
      {pending ? "Sending…" : <time dateTime={at} suppressHydrationWarning>{timeOf(at)}</time>}
      {tick && !pending ? <> <Ticks tick={tick} /></> : null}
    </span>
  );
}

const MARK_TAGS: Record<ChatMark, "strong" | "em" | "u" | "s"> = { b: "strong", i: "em", u: "u", s: "s" };
/** Text with its bold, italic, underline and strikethrough (docs/COMM-HUB.md "Formatting"): only ever text in these four tags, never HTML from a message. `from`, `to`: that part of it. */
export function Formatted({ body, format, from = 0, to = body.length }: { body: string; format: ChatFormat | null | undefined; from?: number; to?: number }) {
  if (!format?.length) return <>{body.slice(from, to)}</>;
  return chatPieces(body, format).map((p) => {
    const text = body.slice(Math.max(from, p.from), Math.min(to, p.from + p.text.length));
    if (!text) return null;
    return (
      <Fragment key={p.from}>
        {p.marks.reduce<ReactNode>((inner, k) => {
          const Tag = MARK_TAGS[k];
          return <Tag>{inner}</Tag>;
        }, text)}
      </Fragment>
    );
  });
}

/** A message's text: line breaks kept, links clickable, @mentions of people in the chat highlighted, formatting shown. `end` floats at the end of its last line. */
export function MessageText({ body, format, people, me, end }: { body: string; format: ChatFormat | null; people: CommPerson[]; me: string; end?: ReactNode }) {
  const tokens = people.map((p) => ({ id: p.id, token: commMentionToken(p.name) })).sort((a, b) => b.token.length - a.token.length);
  const parts: ReactNode[] = [];
  let at = 0;
  const part = (from: number, len: number) => <Formatted body={body} format={format} from={from} to={from + len} />;
  body.split(CHAT_URL_RE).forEach((chunk, i) => {
    const start = at;
    at += chunk.length;
    if (i % 2 === 1) {
      parts.push(
        <a key={`u${i}`} href={chunk} target="_blank" rel="noopener noreferrer nofollow" className="text-bubble-link underline underline-offset-2">
          {part(start, chunk.length)}
        </a>,
      );
      return;
    }
    let rest = chunk;
    let k = 0;
    while (rest) {
      const lower = rest.toLowerCase();
      const here = start + chunk.length - rest.length;
      let hit: { at: number; len: number; id: string } | null = null;
      for (const t of tokens) {
        const at = lower.indexOf(t.token.toLowerCase());
        if (at >= 0 && (!hit || at < hit.at)) hit = { at, len: t.token.length, id: t.id };
      }
      if (!hit) {
        parts.push(<Fragment key={`t${i}-${k}`}>{part(here, rest.length)}</Fragment>);
        break;
      }
      if (hit.at) parts.push(<Fragment key={`t${i}-${k}`}>{part(here, hit.at)}</Fragment>);
      parts.push(
        <span key={`m${i}-${k}`} className={cn("rounded px-0.5 font-medium", hit.id === me ? "bg-warning/20 text-ink" : "bg-brand-soft text-bubble-link")}>
          {part(here + hit.at, hit.len)}
        </span>,
      );
      rest = rest.slice(hit.at + hit.len);
      k++;
    }
  });
  return <div className="flow-root min-w-0 text-sm leading-relaxed [overflow-wrap:anywhere] break-words whitespace-pre-wrap text-ink">{parts}{end}</div>;
}

const sizeOf = (n: number) => (n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The icon and type name of a file that shows as a chip. */
function FileIcon({ file, label }: { file: CommFile; label: string }) {
  const Icon = file.video ? Film : file.mime.startsWith("audio/") ? FileAudio : label === "CSV" || label === "Excel" ? FileSpreadsheet : label === "ZIP" ? FileArchive : FileText;
  return <Icon className="size-4 shrink-0 text-muted" aria-hidden />;
}
/** "CSV · 12 KB". */
const FileMeta = ({ file, label }: { file: CommFile; label: string }) => <span className="shrink-0 text-xs text-muted">{label} · {sizeOf(file.size)}</span>;

/** An attached MP3: its name, a player and a download. */
function AudioFile({ file }: { file: CommFile }) {
  const { label } = storedFileType(file);
  return (
    <div className="w-80 max-w-full min-w-0 rounded-lg border border-line bg-surface p-2" data-comm-audio-file>
      <div className="mb-1.5 flex min-w-0 items-center gap-2 pl-1 text-sm">
        <FileIcon file={file} label={label} />
        <span className="min-w-0 flex-1 truncate font-medium text-ink" title={file.name}>{file.name}</span>
        <FileMeta file={file} label={label} />
        <a href={`/api/comm-hub/files/${file.id}?download=1`} aria-label={`Download ${file.name}`} title="Download" className="shrink-0 rounded-lg p-1.5 text-muted hover:bg-surface-muted hover:text-ink">
          <Download className="size-4" aria-hidden />
        </a>
      </div>
      <audio src={`/api/comm-hub/files/${file.id}`} controls preload="metadata" className="h-10 w-full" aria-label={file.name} />
    </div>
  );
}

/** A file that isn't shown in place: its icon, name, type and size; a click downloads it. */
function FileChip({ file }: { file: CommFile }) {
  const { label } = storedFileType(file);
  return (
    <a href={`/api/comm-hub/files/${file.id}?download=1`} title={`Download ${file.name}`} className="inline-flex max-w-full items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm hover:bg-surface-muted" data-comm-file={label}>
      <FileIcon file={file} label={label} />
      <span className="min-w-0 truncate font-medium text-ink">{file.name}</span>
      <FileMeta file={file} label={label} />
    </a>
  );
}

/** A message's files (fixed widths, not percentages: the bubble around them is as wide as they are): images as thumbnails, recordings and MP3s with a player, everything else as a chip. Opened through /api/comm-hub/files (RLS first). */
export function MessageFiles({ files }: { files: CommFile[] }) {
  if (!files.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-2">
      {files.map((f) =>
        f.removed ? (
          <span key={f.id} className="inline-flex items-center gap-2 rounded-lg border border-dashed border-line px-3 py-2 text-xs text-muted">
            <Paperclip className="size-3.5" /> {f.name}: file removed from Library
          </span>
        ) : isVoiceNoteMime(f.mime) ? (
          // A voice note plays here (docs/COMM-HUB.md "Voice notes"); the link is the person's own RLS read.
          <audio key={f.id} src={`/api/comm-hub/files/${f.id}`} controls preload="metadata" className="h-10 w-80 max-w-full" aria-label={f.name} data-comm-voice-note />
        ) : f.mime.startsWith("audio/") ? (
          <AudioFile key={f.id} file={f} />
        ) : f.image ? (
          <a key={f.id} href={`/api/comm-hub/files/${f.id}`} target="_blank" rel="noopener noreferrer" className="block max-w-80 min-w-0 overflow-hidden rounded-lg border border-line bg-surface-muted">
            {/* eslint-disable-next-line @next/next/no-img-element -- a private redirecting link, not a static image */}
            <img src={`/api/comm-hub/files/${f.id}`} alt={f.name} loading="lazy" className="max-h-56 max-w-full object-contain" width={f.width ?? undefined} height={f.height ?? undefined} />
          </a>
        ) : (
          <FileChip key={f.id} file={f} />
        ),
      )}
    </div>
  );
}
