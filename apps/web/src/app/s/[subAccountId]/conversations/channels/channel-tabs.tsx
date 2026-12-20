"use client";

import { AlertTriangle, Bot, Mail, MessageCircle } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/components/ui";
import { useEdgeFade } from "@/components/ui/edge-fade";
import { CHANNEL_TABS, isChannelTab, type ChannelTabId } from "./channel-tab-ids";


/** What a tab shows next to its name: how many of its channels are connected (or on), and whether one needs attention. */
export type TabStatus = { count: number; attention: boolean; summary: string };

/** A page-level notice above the tabs: something on a tab that needs attention, with a way to open that tab. */
export type ChannelNotice = { tab: ChannelTabId; text: string };

const TAB_META: Record<ChannelTabId, { label: string; short: string; icon: typeof Mail }> = {
  whatsapp: { label: "WhatsApp", short: "WhatsApp", icon: MessageCircle },
  email: { label: "Email", short: "Email", icon: Mail },
  chat: { label: "Website chat and AI", short: "Chat and AI", icon: Bot },
};

const tabId = (id: ChannelTabId) => `channels-tab-${id}`;
const panelId = (id: ChannelTabId) => `channels-panel-${id}`;

/**
 * The Channels page's tab bar: one tab per kind of channel, and only the open tab's section shows. The open tab is in
 * the address (`?tab=whatsapp|email|chat`), so a reload, a link or a connection that refreshes the page (Facebook
 * sign-up, a QR scan, a saved form) lands on the same tab. Old `#email`-style links still open their tab. Every
 * section stays rendered (hidden when not open), so dialogs and live checks keep their state when switching.
 */
export function ChannelTabs({
  initial,
  status,
  notices,
  panels,
}: {
  initial: ChannelTabId;
  status: Record<ChannelTabId, TabStatus>;
  notices: ChannelNotice[];
  panels: Record<ChannelTabId, ReactNode>;
}) {
  const param = useSearchParams().get("tab");
  const [active, setActive] = useState<ChannelTabId>(initial);
  const row = useRef<HTMLDivElement>(null);
  const tabs = useRef<Partial<Record<ChannelTabId, HTMLButtonElement | null>>>({});
  useEdgeFade(row);

  // The address decides: back / forward, or a link to ?tab=… on this page.
  useEffect(() => {
    if (isChannelTab(param)) setActive(param);
  }, [param]);

  // An old link to a section (#whatsapp, #email, #chat) opens its tab.
  useEffect(() => {
    if (param) return;
    const hash = window.location.hash.slice(1);
    if (isChannelTab(hash)) select(hash);
  }, []); // only on first load

  // Keep the open tab in view when the row scrolls sideways (phones).
  useEffect(() => {
    const el = tabs.current[active];
    if (el && row.current && row.current.scrollWidth > row.current.clientWidth) el.scrollIntoView({ block: "nearest", inline: "center" });
  }, [active]);

  function select(id: ChannelTabId, focus = false) {
    setActive(id);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", id);
    url.hash = "";
    // No server round trip: every section is already on the page. Next keeps useSearchParams in step with this.
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    if (focus) tabs.current[id]?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    const i = CHANNEL_TABS.indexOf(active);
    const next =
      e.key === "ArrowRight" ? CHANNEL_TABS[(i + 1) % CHANNEL_TABS.length]
      : e.key === "ArrowLeft" ? CHANNEL_TABS[(i - 1 + CHANNEL_TABS.length) % CHANNEL_TABS.length]
      : e.key === "Home" ? CHANNEL_TABS[0]
      : e.key === "End" ? CHANNEL_TABS[CHANNEL_TABS.length - 1]
      : null;
    if (!next) return;
    e.preventDefault();
    select(next, true);
  }

  return (
    <>
      {notices.length ? (
        <div role="status" data-channel-notices="" className="mb-5 space-y-2">
          {notices.map((n, i) => (
            <div key={i} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-ink">
              <span className="flex min-w-0 items-start gap-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                <span className="min-w-0">{n.text}</span>
              </span>
              {n.tab !== active ? (
                <button type="button" onClick={() => select(n.tab, true)} className="shrink-0 font-medium text-brand hover:underline">
                  Open {TAB_META[n.tab].label}
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <div className="mb-6 border-b border-line">
        <div ref={row} className="no-scrollbar -mb-px flex min-w-0 overflow-x-auto">
          <div role="tablist" aria-label="Channels" className="flex gap-5 text-sm font-medium">
            {CHANNEL_TABS.map((id) => {
              const on = id === active;
              const { label, short, icon: Icon } = TAB_META[id];
              const s = status[id];
              return (
                <button
                  key={id}
                  ref={(el) => {
                    tabs.current[id] = el;
                  }}
                  type="button"
                  role="tab"
                  id={tabId(id)}
                  aria-selected={on}
                  aria-controls={panelId(id)}
                  tabIndex={on ? 0 : -1}
                  data-channel-tab={id}
                  onClick={() => select(id)}
                  onKeyDown={onKeyDown}
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1.5 rounded-t border-b-2 pt-1 pb-2.5 whitespace-nowrap transition-colors",
                    on ? "border-brand text-ink" : "border-transparent text-muted hover:border-line-strong hover:text-ink",
                  )}
                >
                  <Icon className="size-3.5" aria-hidden />
                  <span className="sm:hidden">{short}</span>
                  <span className="hidden sm:inline">{label}</span>
                  <TabIndicator status={s} on={on} />
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {CHANNEL_TABS.map((id) => (
        <div key={id} role="tabpanel" id={panelId(id)} aria-labelledby={tabId(id)} hidden={id !== active} tabIndex={0} className="focus-visible:outline-none">
          {panels[id]}
        </div>
      ))}
    </>
  );
}

/** A small pill with how many are connected (green), an amber mark when one needs attention, nothing when none. */
function TabIndicator({ status, on }: { status: TabStatus; on: boolean }) {
  return (
    <>
      {status.attention ? (
        <span aria-hidden data-tab-attention="" title={status.summary} className="inline-flex items-center gap-1 rounded-full bg-warning/10 px-1.5 text-[11px] leading-4 text-warning tabular-nums">
          <span aria-hidden className="size-1.5 rounded-full bg-warning" />
          {status.count > 0 ? status.count : "!"}
        </span>
      ) : status.count > 0 ? (
        <span aria-hidden data-tab-count="" title={status.summary} className={cn("inline-flex items-center gap-1 rounded-full px-1.5 text-[11px] leading-4 tabular-nums", on ? "bg-success/10 text-success" : "bg-surface-muted text-muted")}>
          <span aria-hidden className="size-1.5 rounded-full bg-success" />
          {status.count}
        </span>
      ) : null}
      <span className="sr-only">, {status.summary}</span>
    </>
  );
}
