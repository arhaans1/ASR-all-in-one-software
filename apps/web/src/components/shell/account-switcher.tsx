"use client";

import { matchAccounts, oneLine, type SwitcherAccount } from "@asr/core/account-match";
import { Building2, Check, ChevronsUpDown, LayoutGrid, Pin, Search } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { IntentLink as Link } from "@/components/intent-link";
import { pinAccountAction, switcherAccountsAction, type SwitcherList } from "@/app/switcher-actions";
import { accountHome } from "@/lib/account-home";
import { cn } from "@/components/ui/cn";

export type SwitcherData = {
  current: { name: string; subtitle: string; logoUrl?: string | null; logoUrlDark?: string | null };
  currentHref?: string;
  /** The "All workspaces" / "All accounts" link for their level; none for someone with a single client account or a single agency (`soleAgency`). */
  home: { href: string; label: string } | null;
  /** They only work in client accounts: just their accounts, no agency names or wording. */
  accountOnly: boolean;
  agencies: { id: string; name: string; role?: "owner" | "staff" | "support"; visitEndsAt?: Date }[];
  /** Some client accounts (the open, pinned and recent ones among them); the rest load when the switcher opens. */
  accounts: SwitcherAccount[];
  /** How many client accounts they can open in all. */
  total: number;
  pins: string[];
  /** Client accounts opened last, newest first. */
  recent: string[];
};

/** Rows drawn at a time; more as the list scrolls (an agency can have hundreds of clients). */
const PAGE = 60;
/** The Recent section shows this many, once there are more accounts than fit at a glance. */
const RECENT_SHOWN = 3;

const timeIn = (d: Date) => new Date(d).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const fold = (s: string | null | undefined) => oneLine(s).toLowerCase();

/** The name with the searched part marked. */
function Marked({ text, q }: { text: string; q: string }) {
  const needle = oneLine(q).toLowerCase();
  const at = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-brand-soft text-ink">{text.slice(at, at + needle.length)}</mark>
      {text.slice(at + needle.length)}
    </>
  );
}

type Item = { key: string; href: string };

/**
 * The block at the top of the sidebar: the current workspace; click to switch (docs/HIERARCHY.md "Account switcher").
 * Opens a panel with a search box (name, address or agency, any case, anywhere in it), "Switch to Agency View" (or the
 * agencies, when they work in several), the accounts opened last and every account with pinned ones first. Arrow keys
 * and Enter pick one, Escape closes. Pins and recents are saved to the person's preferences.
 */
export function AccountSwitcher({ data }: { data: SwitcherData }) {
  const { current } = data;
  const router = useRouter();
  const pathname = usePathname();
  const uid = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listbox = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(-1);
  // Where the pointer last was: the browser also sends mousemove when the list shifts under a still pointer,
  // which mustn't move the highlight away from the keyboard's pick.
  const pointer = useRef("");
  const [shown, setShown] = useState(PAGE);
  const [list, setList] = useState<SwitcherList | null>(null);
  const [remote, setRemote] = useState<{ q: string; accounts: SwitcherAccount[] } | null>(null);
  const [pins, setPins] = useState(data.pins);
  const pinning = useRef(0);

  const total = list?.total ?? data.total;
  const loaded = list?.accounts ?? data.accounts;
  const allLoaded = loaded.length >= total;
  const recent = list?.recent ?? data.recent;
  const searchable = total > 1 || data.agencies.length > 1;

  const close = (focusTrigger = false) => {
    setOpen(false);
    if (focusTrigger) trigger.current?.focus();
  };

  // A fresh list each time it opens (new accounts, pins from another device); the last one shows meanwhile.
  useEffect(() => {
    if (!open) return;
    let live = true;
    switcherAccountsAction("").then((r) => {
      if (!live || !r.ok) return;
      setList(r.data);
      if (pinning.current === 0) setPins(r.data.pins);
    });
    return () => {
      live = false;
    };
  }, [open]);

  // More than the switcher loads at once: the search runs on the server as they type.
  useEffect(() => {
    const needle = oneLine(q);
    if (!open || !needle || allLoaded) return;
    let live = true;
    const timer = setTimeout(() => {
      switcherAccountsAction(needle).then((r) => {
        if (live && r.ok) setRemote({ q: needle, accounts: r.data.accounts });
      });
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, open, allLoaded]);

  // Closed by leaving the page, a click outside or focus moving away.
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    setQ("");
    setActive(-1);
    setShown(PAGE);
    const frame = requestAnimationFrame(() => (input.current ?? listbox.current)?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const needle = oneLine(q);
  const searchingServer = needle !== "" && !allLoaded && remote?.q !== needle;
  const accounts = useMemo(() => {
    if (needle && !allLoaded && remote?.q === needle) return matchAccounts(remote.accounts, "", pins);
    return matchAccounts(loaded, needle, pins);
  }, [needle, allLoaded, remote, loaded, pins]);
  const byId = useMemo(() => new Map([...data.accounts, ...loaded].map((a) => [a.id, a])), [data.accounts, loaded]);
  const recentRows = !needle && total > RECENT_SHOWN ? recent.flatMap((id) => byId.get(id) ?? []).slice(0, RECENT_SHOWN) : [];
  const oneAgency = data.agencies.length === 1 ? data.agencies[0]! : null;
  const agencyRows = data.agencies.length > 1 ? data.agencies.filter((a) => !needle || fold(a.name).includes(fold(needle))) : [];
  const accountRows = accounts.slice(0, shown);

  const items: Item[] = [
    ...(oneAgency ? [{ key: `agency-${oneAgency.id}`, href: `/agency/${oneAgency.id}` }] : []),
    ...agencyRows.map((a) => ({ key: `agency-${a.id}`, href: `/agency/${a.id}` })),
    ...recentRows.map((a) => ({ key: `recent-${a.id}`, href: accountHome(a.id) })),
    ...accountRows.map((a) => ({ key: `account-${a.id}`, href: accountHome(a.id) })),
  ];
  const indexOf = new Map(items.map((item, i) => [item.key, i]));
  const optionId = (key: string) => `${uid}-${key}`;
  const firstAccount = items.length - accountRows.length;

  // A search highlights its first match (the first account, else the first agency); without one, nothing is picked yet.
  useEffect(() => {
    setShown(PAGE);
    setActive(needle ? (accounts.length ? firstAccount : agencyRows.length ? (oneAgency ? 1 : 0) : -1) : -1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needle, remote]);

  useEffect(() => {
    const key = items[active]?.key;
    if (key) document.getElementById(optionId(key))?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // Draw more rows as the list scrolls to its end.
  const more = accounts.length > shown;
  useEffect(() => {
    if (!open || !more || !sentinel.current) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setShown((n) => n + PAGE), { root: scroller.current, rootMargin: "240px" });
    io.observe(sentinel.current);
    return () => io.disconnect();
  }, [open, more, shown]);

  const go = (href: string) => {
    close();
    router.push(href);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!items.length) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      const next = active < 0 ? (step > 0 ? 0 : items.length - 1) : (active + step + items.length) % items.length;
      if (step > 0 && next >= items.length - 5 && more) setShown((n) => n + PAGE);
      setActive(next);
    } else if (e.key === "Enter") {
      const item = items[active];
      if (!item || (e.target as HTMLElement).closest("button")) return;
      e.preventDefault();
      go(item.href);
    }
  };

  const togglePin = async (a: SwitcherAccount) => {
    const pinned = !pins.includes(a.id);
    const before = pins;
    setPins(pinned ? [...pins, a.id] : pins.filter((id) => id !== a.id));
    pinning.current++;
    const r = await pinAccountAction(a.id, pinned);
    pinning.current--;
    if (!r.ok) {
      setPins(before);
      toast.error(r.error);
      return;
    }
    if (pinning.current === 0) setPins(r.data);
  };

  const isCurrent = (href: string) => data.currentHref === href;
  const option = (key: string, href: string, children: ReactNode, className?: string) => {
    const index = indexOf.get(key) ?? -1;
    return (
      <Link
        id={optionId(key)}
        role="option"
        aria-selected={index === active}
        tabIndex={-1}
        href={href}
        onClick={() => close()}
        onMouseMove={(e) => {
          const at = `${e.screenX},${e.screenY}`;
          if (at === pointer.current) return;
          pointer.current = at;
          if (index !== active) setActive(index);
        }}
        className={cn("flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm text-ink outline-none aria-selected:bg-surface-muted", className)}
      >
        {children}
      </Link>
    );
  };

  const accountRow = (a: SwitcherAccount, section: "recent" | "account") => {
    const pinned = pins.includes(a.id);
    const here = isCurrent(`/s/${a.id}`);
    const line = oneLine(a.line) || (!data.accountOnly && data.agencies.length > 1 ? a.agencyName : "");
    return (
      <div key={`${section}-${a.id}`} role="none" className="group relative">
        {option(
          `${section}-${a.id}`,
          accountHome(a.id),
          <>
            <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-muted text-xs font-semibold text-muted">
              {a.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1 pr-7">
              <span className="block truncate font-medium">
                <Marked text={a.name} q={needle} />
              </span>
              {line ? (
                <span className="block truncate text-xs text-muted">
                  <Marked text={line} q={needle} />
                </span>
              ) : null}
            </span>
            {here ? (
              <span className="absolute right-9 flex items-center text-brand">
                <Check className="size-4" />
                <span className="sr-only">(current)</span>
              </span>
            ) : null}
          </>,
        )}
        {section === "account" && searchable ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={`${pinned ? "Unpin" : "Pin"} ${a.name}`}
            aria-pressed={pinned}
            title={pinned ? "Unpin" : "Pin to the top"}
            onClick={() => togglePin(a)}
            className={cn(
              "absolute top-1/2 right-1.5 flex size-7 -translate-y-1/2 items-center justify-center rounded-md hover:bg-surface hover:text-ink",
              pinned ? "text-brand" : "text-subtle opacity-0 group-hover:opacity-100 group-has-[[aria-selected=true]]:opacity-100 [@media(hover:none)]:opacity-100",
            )}
          >
            <Pin className={cn("size-3.5", pinned && "fill-current")} />
          </button>
        ) : null}
      </div>
    );
  };

  const heading = (id: string, text: string) => (
    <div id={`${uid}-${id}`} role="presentation" className="px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
      {text}
    </div>
  );

  const accountsLabel = data.accountOnly ? (total > 1 ? "Your accounts" : "Your account") : "All accounts";
  const nothing = needle && !accounts.length && !agencyRows.length && !searchingServer;

  return (
    <div ref={wrap} className="relative" onKeyDown={open ? onKeyDown : undefined} onBlur={(e) => open && !wrap.current?.contains(e.relatedTarget as Node | null) && e.relatedTarget && setOpen(false)}>
      <button
        ref={trigger}
        type="button"
        title={current.name}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left hover:bg-surface-muted"
      >
        {current.logoUrl ? (
          // The dark-mode logo when one is uploaded; else the logo on a white tile in dark mode (globals.css [data-logo]).
          <>
            <img src={current.logoUrl} alt="" data-logo={current.logoUrlDark ? "light" : "only"} className="size-8 shrink-0 rounded-md object-contain" />
            {current.logoUrlDark ? <img src={current.logoUrlDark} alt="" data-logo="dark" className="size-8 shrink-0 rounded-md object-contain" /> : null}
          </>
        ) : current.logoUrlDark ? (
          <img src={current.logoUrlDark} alt="" className="size-8 shrink-0 rounded-md object-contain" />
        ) : (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-brand text-sm font-semibold text-on-brand">{current.name.slice(0, 1).toUpperCase()}</span>
        )}
        <span className="min-w-0 flex-1">
          {/* Long account names wrap onto a second line in the sidebar instead of being cut off. */}
          <span className="block truncate text-sm leading-snug font-semibold text-ink lg:line-clamp-2 lg:break-words lg:whitespace-normal">{current.name}</span>
          <span className="block truncate text-xs text-muted">{current.subtitle}</span>
        </span>
        <ChevronsUpDown className="size-4 shrink-0 text-subtle" />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={data.accountOnly ? "Switch account" : "Switch workspace"}
          data-testid="account-switcher"
          className="absolute top-full left-0 z-50 mt-1.5 flex max-h-[min(36rem,calc(100dvh-5rem))] w-[min(22rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-lg animate-in"
        >
          {searchable ? (
            <div className="border-b border-line p-2">
              <label className="relative block">
                <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" />
                <input
                  ref={input}
                  type="text"
                  role="combobox"
                  aria-label={data.accountOnly ? "Search your accounts" : "Search for a sub-account"}
                  aria-expanded
                  aria-controls={`${uid}-list`}
                  aria-autocomplete="list"
                  aria-activedescendant={items[active] ? optionId(items[active]!.key) : undefined}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={data.accountOnly ? "Search your accounts" : "Search for a sub-account"}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  className="h-9 w-full rounded-lg border border-line bg-surface-muted pr-2 pl-8 text-sm text-ink placeholder:text-subtle focus:border-brand focus:bg-surface focus:outline-none"
                />
              </label>
            </div>
          ) : null}

          <div ref={listbox} id={`${uid}-list`} role="listbox" tabIndex={searchable ? undefined : -1} aria-label={accountsLabel} className="flex min-h-0 flex-1 flex-col outline-none">
            {oneAgency ? (
              <div role="none" className="border-b border-line p-2">
                {option(
                  `agency-${oneAgency.id}`,
                  `/agency/${oneAgency.id}`,
                  <>
                    <Building2 aria-hidden className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">Switch to Agency View</span>
                      <span className="block truncate text-xs opacity-80">
                        {oneAgency.role === "support" && oneAgency.visitEndsAt ? `${oneAgency.name} · support visit ends ${timeIn(oneAgency.visitEndsAt)}` : oneAgency.name}
                      </span>
                    </span>
                    {isCurrent(`/agency/${oneAgency.id}`) ? <Check aria-label="(current)" className="size-4 shrink-0" /> : null}
                  </>,
                  "justify-center border border-brand/30 bg-brand-soft text-brand aria-selected:bg-action aria-selected:text-on-action hover:bg-action hover:text-on-action",
                )}
              </div>
            ) : null}

            <div ref={scroller} role="none" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 [scrollbar-width:thin]">
              {agencyRows.length ? (
                <div role="group" aria-labelledby={`${uid}-agencies`}>
                  {heading("agencies", "Agencies")}
                  {agencyRows.map((a) => (
                    <div key={a.id} role="none">
                      {option(
                        `agency-${a.id}`,
                        `/agency/${a.id}`,
                        <>
                          <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md bg-brand-soft text-brand">
                            <Building2 className="size-4" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">
                              <Marked text={a.name} q={needle} />
                            </span>
                            <span className="block truncate text-xs text-muted">{a.role === "support" && a.visitEndsAt ? `Support visit · ends ${timeIn(a.visitEndsAt)}` : "Agency view"}</span>
                          </span>
                          {isCurrent(`/agency/${a.id}`) ? <Check aria-label="(current)" className="size-4 shrink-0 text-brand" /> : null}
                        </>,
                      )}
                    </div>
                  ))}
                </div>
              ) : null}

              {recentRows.length ? (
                <div role="group" aria-labelledby={`${uid}-recent`} data-testid="switcher-recent">
                  {heading("recent", "Recent")}
                  {recentRows.map((a) => accountRow(a, "recent"))}
                </div>
              ) : null}

              {accountRows.length ? (
                <div role="group" aria-labelledby={`${uid}-accounts`} data-testid="switcher-accounts">
                  {heading("accounts", needle ? `${accounts.length.toLocaleString("en-IN")} ${accounts.length === 1 ? "match" : "matches"}` : total > 1 ? `${accountsLabel} (${total.toLocaleString("en-IN")})` : accountsLabel)}
                  {accountRows.map((a) => accountRow(a, "account"))}
                  {more ? <div ref={sentinel} aria-hidden className="h-6" /> : null}
                </div>
              ) : null}

              {nothing ? <p className="px-3 py-6 text-center text-sm text-muted">No accounts match “{needle}”</p> : null}
              {searchingServer && !accounts.length ? <p className="px-3 py-6 text-center text-sm text-muted">Searching…</p> : null}
            </div>
          </div>

          {data.home ? (
            <div className="border-t border-line p-1.5">
              <Link href={data.home.href} onClick={() => close()} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-muted hover:bg-surface-muted hover:text-ink">
                <LayoutGrid aria-hidden className="size-4" /> {data.home.label}
              </Link>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
