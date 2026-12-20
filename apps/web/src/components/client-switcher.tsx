"use client";

import { ChevronsUpDown, LayoutList, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useDeferredValue, useMemo, useState } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { cn } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";

/** One client account in the switcher. `tags` are the filter keys it matches (besides "all"). */
export type SwitcherClient = {
  id: string;
  name: string;
  /** Under the name: the ad account, its status note, … */
  subtitle?: string | null;
  /** Read out before the subtitle, and searchable ("Linked", "Not linked"). */
  status: string;
  /** Tailwind background class of the status dot. */
  dot: string;
  href: string;
  tags?: string[];
};

export type SwitcherFilter = { key: string; label: string };

type Props = {
  /** The list's name for screen readers, e.g. "Client accounts". */
  label: string;
  clients: SwitcherClient[];
  /** The picked client's id, "all" for All clients, or null. */
  selected: string | null;
  /** Shows "All clients" first when set. */
  allHref?: string;
  /** Quick filters after "All", e.g. [{ key: "linked", label: "Linked" }]. */
  filters?: SwitcherFilter[];
  /** Tells the rail's sticky top and height on computers, e.g. "lg:top-4 lg:max-h-[calc(100vh-2rem)]". */
  className?: string;
};

/**
 * Pick one client account among many (docs/META_ADS.md "Agency view"; made for 50–200+ clients). On computers (lg up)
 * a rail on the left: search and quick filters at its top, the list scrolling on its own. Below lg one compact bar
 * with the current client opens a searchable sheet; picking closes it, so the page's own content starts right after
 * the bar. Each client is a link (the page keeps `?client=` in the address), so it works with or without JavaScript
 * once rendered, and the page itself still decides who may see what.
 */
export function ClientSwitcher({ label, clients, selected, allHref, filters = [], className }: Props) {
  const current = selected && selected !== "all" ? clients.find((c) => c.id === selected) ?? null : null;
  const all = selected === "all";
  const [open, setOpen] = useState(false);
  return (
    <>
      {/* Phones and tablets: the current client, tap to change. */}
      <div className="lg:hidden">
        <Dialog
          open={open}
          onOpenChange={setOpen}
          title="Choose a client"
          description={`${clients.length} client account${clients.length === 1 ? "" : "s"}`}
          trigger={
            <button
              type="button"
              data-testid="client-switcher-bar"
              aria-label={`${label}: ${current ? current.name : all ? "All clients" : "choose a client"}. Change`}
              className="flex w-full min-w-0 items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-left text-sm shadow-xs hover:bg-surface-muted"
            >
              {current ? (
                <span className={cn("size-2.5 shrink-0 rounded-full", current.dot)} aria-hidden />
              ) : (
                <LayoutList className="size-4 shrink-0 text-muted" aria-hidden />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-ink">{current ? current.name : all ? "All clients" : "Choose a client"}</span>
                <span className="block truncate text-xs text-muted">
                  {current ? (current.subtitle ? `${current.status} · ${current.subtitle}` : current.status) : `${clients.length} client account${clients.length === 1 ? "" : "s"}`}
                </span>
              </span>
              <ChevronsUpDown className="size-4 shrink-0 text-muted" aria-hidden />
            </button>
          }
        >
          <ClientList label={label} clients={clients} selected={selected} allHref={allHref} filters={filters} onPick={() => setOpen(false)} autoFocus listClassName="max-h-[min(60dvh,28rem)]" />
        </Dialog>
      </div>

      {/* Computers: the rail. */}
      <div className={cn("hidden h-fit flex-col rounded-xl border border-line bg-surface p-1.5 lg:sticky lg:top-4 lg:flex lg:max-h-[calc(100vh-2rem)]", className)}>
        <ClientList label={label} clients={clients} selected={selected} allHref={allHref} filters={filters} listClassName="min-h-0 flex-1" />
      </div>
    </>
  );
}

function ClientList({
  label,
  clients,
  selected,
  allHref,
  filters,
  onPick,
  autoFocus,
  listClassName,
}: Omit<Props, "className"> & { filters: SwitcherFilter[]; onPick?: () => void; autoFocus?: boolean; listClassName?: string }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const q = useDeferredValue(query).trim().toLowerCase();
  const shown = useMemo(
    () =>
      clients.filter(
        (c) => (filter === "all" || c.tags?.includes(filter)) && (!q || `${c.name}\n${c.subtitle ?? ""}\n${c.status}`.toLowerCase().includes(q)),
      ),
    [clients, filter, q],
  );
  // "All clients" stays at the top unless a search or filter narrows the list to clients.
  const showAll = !!allHref && !q && filter === "all";
  const count = (key: string) => (key === "all" ? clients.length : clients.filter((c) => c.tags?.includes(key)).length);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2 p-1 pb-2">
        <label className="relative block">
          <span className="sr-only">Search clients</span>
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              // Enter opens the first match.
              if (e.key === "Enter" && shown[0]) {
                e.preventDefault();
                onPick?.();
                router.push(shown[0].href);
              }
            }}
            // The sheet exists to search (focus goes straight to it); the rail doesn't take focus.
            autoFocus={autoFocus}
            placeholder="Search clients"
            autoComplete="off"
            data-testid="client-switcher-search"
            className="h-9 w-full rounded-lg border border-line bg-surface pr-2 pl-8 text-sm text-ink placeholder:text-muted focus:border-brand focus:outline-none"
          />
        </label>
        {filters.length ? (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show">
            {[{ key: "all", label: "All" }, ...filters].map((f) => (
              <button
                key={f.key}
                type="button"
                aria-pressed={filter === f.key}
                onClick={() => setFilter(f.key)}
                className={cn("rounded-full border px-2.5 py-0.5 text-xs font-medium", filter === f.key ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink")}
              >
                {f.label} <span className="tabular-nums opacity-70">{count(f.key)}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {/* relative: the rows' screen-reader text (absolute) stays inside the scrolling list instead of stretching the page. */}
      <nav aria-label={label} className={cn("relative overflow-y-auto overscroll-contain", listClassName)}>
        <ul className="space-y-0.5">
          {showAll ? (
            <li className="mb-1 border-b border-line pb-1">
              <Link
                href={allHref!}
                onClick={onPick}
                aria-current={selected === "all" ? "page" : undefined}
                className={cn("flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium", selected === "all" ? "bg-brand-soft text-ink" : "text-ink hover:bg-surface-muted")}
              >
                <LayoutList className="size-4 shrink-0 text-muted" aria-hidden />
                All clients
              </Link>
            </li>
          ) : null}
          {shown.map((c) => (
            <li key={c.id}>
              <Link
                href={c.href}
                onClick={onPick}
                aria-current={selected === c.id ? "page" : undefined}
                className={cn("flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-sm", selected === c.id ? "bg-brand-soft text-ink" : "text-ink hover:bg-surface-muted")}
              >
                <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", c.dot)} aria-hidden />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{c.name}</span>
                  <span className="block truncate text-xs text-muted">
                    <span className="sr-only">{c.status}: </span>
                    {c.subtitle ?? c.status}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {!shown.length ? <p className="px-2.5 py-6 text-center text-sm text-muted" role="status">No clients match.</p> : null}
      </nav>
    </div>
  );
}
