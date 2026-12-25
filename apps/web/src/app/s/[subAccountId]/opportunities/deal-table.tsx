"use client";

import type { BoardDeal, BoardStage, DealStatus } from "@asr/core";
import { ArrowDown, ArrowUp, ChevronsUpDown, Search, Tag, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, cn, formatMoney, Input, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { zoneTime } from "@/lib/zone-time";
import { LostReasonList } from "./lost-reasons";
import { bulkDealEnrollAction, bulkDealOwnerAction, bulkDealTagAction, bulkDeleteDealsAction, bulkUpdateDealsAction } from "./actions";

type SortKey = "title" | "contact" | "stage" | "value" | "owner" | "updated" | "created";
type Row = BoardDeal & { stageName: string; stagePos: number };

const STATUS_TONE = { open: "brand", won: "success", lost: "danger", abandoned: "neutral" } as const;
const STATUS_LABEL: Record<DealStatus, string> = { open: "Open", won: "Won", lost: "Lost", abandoned: "Abandoned" };
const DATE: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };
const PAGE = 100;

/** Left out of a narrow table on screens wider than a phone's (phones scroll to them). */
const WIDE_ONLY = "sm:@max-[56rem]:hidden";
const COLUMNS: { key: SortKey; label: string; className?: string }[] = [
  { key: "title", label: "Deal" },
  { key: "contact", label: "Contact" },
  { key: "stage", label: "Stage" },
  { key: "value", label: "Value", className: "text-right" },
  { key: "owner", label: "Owner" },
  { key: "updated", label: "Updated", className: WIDE_ONLY },
  { key: "created", label: "Created", className: WIDE_ONLY },
];

function compare(a: Row, b: Row, key: SortKey): number {
  switch (key) {
    case "title":
      return a.title.localeCompare(b.title);
    case "contact":
      return a.contactName.localeCompare(b.contactName);
    case "stage":
      return a.stagePos - b.stagePos;
    case "value":
      return a.value - b.value;
    case "owner":
      return (a.ownerName ?? "").localeCompare(b.ownerName ?? "");
    case "updated":
      return new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
    case "created":
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  }
}

/**
 * The list view of a pipeline: the same deals as the board (the status on screen) as a table you can search and sort,
 * with a bulk bar to move the selected deals to a stage, change their status or owner, tag their contacts or add them to
 * an automation, or delete them.
 * A row opens the deal.
 */
export function DealTable({
  subAccountId,
  stages,
  status,
  onOpen,
  timeZone,
  people = [],
  knownTags = [],
  workflows = [],
  lostReasons = [],
  filtered = false,
}: {
  subAccountId: string;
  stages: BoardStage[];
  status: DealStatus;
  onOpen: (deal: BoardDeal) => void;
  timeZone?: string | null;
  /** The account's team, for "Assign owner". */
  people?: { value: string; label: string }[];
  /** The account's contact tags, suggested in "Tag contacts". */
  knownTags?: string[];
  /** Active automations the person can add contacts to (empty without "Edit automations"). */
  workflows?: { value: string; label: string }[];
  /** The account's past lost reasons, suggested in "Mark lost". */
  lostReasons?: string[];
  /** Filters are narrowing the deals (for the empty message). */
  filtered?: boolean;
}) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "updated", desc: true });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [tagging, setTagging] = useState(false);
  const [markingLost, setMarkingLost] = useState(false);
  const [pending, startTransition] = useTransition();

  const all = useMemo<Row[]>(
    () => stages.flatMap((s, i) => s.opportunities.map((d) => ({ ...d, stageName: s.name, stagePos: i }))),
    [stages],
  );
  // Selections of deals that left the list (moved to another status, deleted) are dropped.
  useEffect(() => {
    setSelected((sel) => {
      const ids = new Set(all.map((d) => d.id));
      const next = new Set([...sel].filter((id) => ids.has(id)));
      return next.size === sel.size ? sel : next;
    });
  }, [all]);

  const rows = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const found = words.length
      ? all.filter((d) => {
          const text = [d.title, d.contactName, d.contactEmail, d.contactPhone, d.companyName, d.ownerName].filter(Boolean).join(" ").toLowerCase();
          return words.every((w) => text.includes(w));
        })
      : all;
    return [...found].sort((a, b) => (sort.desc ? -1 : 1) * compare(a, b, sort.key) || a.title.localeCompare(b.title));
  }, [all, q, sort]);

  const visible = rows.slice(0, shown);
  const allChecked = rows.length > 0 && rows.every((d) => selected.has(d.id));
  const ids = [...selected];
  const toggle = (id: string) =>
    setSelected((sel) => {
      const next = new Set(sel);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key === "value" || key === "updated" || key === "created" }));

  const run = (work: () => Promise<{ ok?: boolean; error?: string; message?: string } | undefined>) =>
    startTransition(async () => {
      const r = await work();
      if (r?.error) toast.error(r.error);
      else {
        toast.success(r?.message ?? "Done.");
        setSelected(new Set());
      }
    });

  return (
    <div className="space-y-3" data-wide>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
          <Input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setShown(PAGE);
            }}
            placeholder="Search deals, contacts, companies"
            aria-label="Search deals"
            className="pl-9"
          />
        </div>
        <p className="text-sm text-muted" data-deal-count>
          {rows.length.toLocaleString("en-IN")} {rows.length === 1 ? "deal" : "deals"}
          {q.trim() ? ` · ${formatMoney(rows.reduce((s, d) => s + d.value, 0), "INR")}` : ""}
        </p>
      </div>

      {selected.size > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-brand/30 bg-brand-soft/50 px-3 py-2 text-sm" data-deal-bulk>
          <span className="font-medium text-ink">{selected.size} selected</span>
          <button type="button" onClick={() => setSelected(new Set())} className="rounded p-0.5 text-muted hover:text-ink" aria-label="Clear selection">
            <X className="size-4" />
          </button>
          <span className="mx-1 h-5 w-px bg-line" />
          <Select
            aria-label="Move to stage"
            value=""
            disabled={pending}
            onChange={(e) => {
              const stageId = e.target.value;
              if (stageId) run(() => bulkUpdateDealsAction(subAccountId, ids, { stageId }));
            }}
            className="h-8 w-auto py-0 text-sm"
          >
            <option value="">Move to stage…</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Set status"
            value=""
            disabled={pending}
            onChange={(e) => {
              const next = e.target.value as DealStatus;
              if (next === "lost") setMarkingLost(true);
              else if (next) run(() => bulkUpdateDealsAction(subAccountId, ids, { status: next }));
            }}
            className="h-8 w-auto py-0 text-sm"
          >
            <option value="">Set status…</option>
            {(["open", "won", "lost", "abandoned"] as const)
              .filter((s) => s !== status)
              .map((s) => (
                <option key={s} value={s}>
                  Mark {STATUS_LABEL[s].toLowerCase()}
                </option>
              ))}
          </Select>
          {people.length ? (
            <Select
              aria-label="Assign owner"
              value=""
              disabled={pending}
              onChange={(e) => {
                const v = e.target.value;
                if (v) run(() => bulkDealOwnerAction(subAccountId, ids, v === "none" ? null : v));
              }}
              className="h-8 w-auto py-0 text-sm"
            >
              <option value="">Assign owner…</option>
              {people.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
              <option value="none">No owner (clear it)</option>
            </Select>
          ) : null}
          {workflows.length ? (
            <Select
              aria-label="Add to automation"
              value=""
              disabled={pending}
              onChange={(e) => {
                const v = e.target.value;
                if (v) run(() => bulkDealEnrollAction(subAccountId, ids, v));
              }}
              className="h-8 w-auto py-0 text-sm"
            >
              <option value="">Add to automation…</option>
              {workflows.map((w) => (
                <option key={w.value} value={w.value}>
                  {w.label}
                </option>
              ))}
            </Select>
          ) : null}
          <Button variant="ghost" size="sm" disabled={pending} onClick={() => setTagging(true)}>
            <Tag /> Tag contacts
          </Button>
          <Button variant="ghost" size="sm" className="text-danger hover:text-danger" disabled={pending} onClick={() => setConfirmDelete(true)}>
            <Trash2 /> Delete
          </Button>
        </div>
      ) : null}

      {/* A narrow table (an iPad held upright) leaves out the dates so the rest fits; phones scroll to them. */}
      <div className="scroll-cue @container overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full min-w-[760px] text-sm sm:@max-[56rem]:min-w-0" data-deal-table>
          <thead className="border-b border-line bg-surface-muted/60 text-left text-xs text-muted">
            <tr>
              <th className="w-10 px-3 py-2">
                <input
                  type="checkbox"
                  aria-label="Select all deals"
                  checked={allChecked}
                  onChange={() => setSelected(allChecked ? new Set() : new Set(rows.map((d) => d.id)))}
                  className="accent-[var(--brand)]"
                />
              </th>
              {COLUMNS.map((c) => {
                const active = sort.key === c.key;
                return (
                  <th key={c.key} className={cn("px-3 py-2 font-medium", c.className)} aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}>
                    <button type="button" onClick={() => sortBy(c.key)} className={cn("inline-flex items-center gap-1 hover:text-ink", active && "text-ink")}>
                      {c.label}
                      {active ? sort.desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" /> : <ChevronsUpDown className="size-3 opacity-40" />}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {visible.map((d) => (
              <tr key={d.id} className={cn("hover:bg-surface-muted/50", selected.has(d.id) && "bg-brand-soft/30")} data-deal-row={d.title}>
                <td className="px-3 py-2">
                  <input type="checkbox" aria-label={`Select ${d.title}`} checked={selected.has(d.id)} onChange={() => toggle(d.id)} className="accent-[var(--brand)]" />
                </td>
                <td className="max-w-64 px-3 py-2 sm:@max-[56rem]:max-w-44">
                  <button type="button" onClick={() => onOpen(d)} className="block max-w-full truncate text-left font-medium text-ink hover:text-brand hover:underline">
                    {d.title}
                  </button>
                  {d.status !== "open" ? (
                    <Badge tone={STATUS_TONE[d.status]} className="mt-0.5">
                      {STATUS_LABEL[d.status]}
                    </Badge>
                  ) : null}
                </td>
                <td className="max-w-56 px-3 py-2 sm:@max-[56rem]:max-w-44">
                  <p className="truncate text-ink">{d.contactName}</p>
                  {d.contactEmail || d.contactPhone ? <p className="truncate text-xs text-muted">{d.contactEmail ?? d.contactPhone}</p> : null}
                </td>
                <td className="px-3 py-2 whitespace-nowrap text-ink">{d.stageName}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap text-ink tabular-nums">{formatMoney(d.value, d.currency)}</td>
                <td className="max-w-40 truncate px-3 sm:@max-[56rem]:max-w-28 py-2 text-muted">{d.ownerName ?? "—"}</td>
                <td className={cn("px-3 py-2 whitespace-nowrap text-muted", WIDE_ONLY)}>{zoneTime(d.updatedAt, timeZone, DATE)}</td>
                <td className={cn("px-3 py-2 whitespace-nowrap text-muted", WIDE_ONLY)}>{zoneTime(d.createdAt, timeZone, DATE)}</td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={COLUMNS.length + 1} className="px-3 py-10 text-center text-muted">
                  {q.trim() ? "No deals match your search." : filtered ? "No deals match your filters." : `No ${STATUS_LABEL[status].toLowerCase()} deals in this pipeline.`}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {rows.length > shown ? (
        <div className="flex justify-center">
          <Button variant="secondary" size="sm" onClick={() => setShown((n) => n + PAGE)}>
            Show more ({(rows.length - shown).toLocaleString("en-IN")} left)
          </Button>
        </div>
      ) : null}

      <Dialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${selected.size} ${selected.size === 1 ? "deal" : "deals"}?`}
        description="This deletes the deals for good. It can't be undone. To keep them on record, mark them lost or abandoned instead."
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={() => {
              setConfirmDelete(false);
              run(() => bulkDeleteDealsAction(subAccountId, ids));
            }}
          >
            Delete deals
          </Button>
        </div>
      </Dialog>
      <MarkLostDialog
        open={markingLost}
        onOpenChange={setMarkingLost}
        count={selected.size}
        reasons={lostReasons}
        pending={pending}
        onSubmit={(lostReason) => {
          setMarkingLost(false);
          run(() => bulkUpdateDealsAction(subAccountId, ids, { status: "lost", ...(lostReason ? { lostReason } : {}) }));
        }}
      />
      <TagContactsDialog
        open={tagging}
        onOpenChange={setTagging}
        count={selected.size}
        knownTags={knownTags}
        pending={pending}
        onSubmit={(tag, mode) => {
          setTagging(false);
          run(() => bulkDealTagAction(subAccountId, ids, tag, mode));
        }}
      />
    </div>
  );
}

/** "Tag contacts": adds or removes one tag on the contacts of the selected deals. */
function TagContactsDialog({
  open,
  onOpenChange,
  count,
  knownTags,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  count: number;
  knownTags: string[];
  pending: boolean;
  onSubmit: (tag: string, mode: "add" | "remove") => void;
}) {
  const [tag, setTag] = useState("");
  const t = tag.trim();
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setTag("");
      }}
      title={`Tag the contacts of ${count} ${count === 1 ? "deal" : "deals"}`}
      description="Adds the tag to (or removes it from) each deal's contact. A contact with several of these deals counts once."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (t) onSubmit(t, "add");
        }}
        className="space-y-4"
      >
        <Input autoFocus list="deal-known-tags" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="e.g. hot-lead" aria-label="Tag" maxLength={50} />
        <datalist id="deal-known-tags">
          {knownTags.map((k) => (
            <option key={k} value={k} />
          ))}
        </datalist>
        {knownTags.length ? (
          <div className="flex flex-wrap gap-1.5">
            {knownTags.slice(0, 12).map((k) => (
              <button key={k} type="button" onClick={() => setTag(k)} className={cn("rounded-md", tag === k && "ring-2 ring-brand")}>
                <Badge>{k}</Badge>
              </button>
            ))}
          </div>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="secondary" disabled={!t || pending} onClick={() => onSubmit(t, "remove")}>
            Remove tag
          </Button>
          <Button type="submit" disabled={!t || pending}>
            Add tag
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** "Mark lost" from the bulk bar: an optional reason for every selected deal, with the account's past reasons offered. */
function MarkLostDialog({
  open,
  onOpenChange,
  count,
  reasons,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  count: number;
  reasons: string[];
  pending: boolean;
  onSubmit: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setReason("");
      }}
      title={`Mark ${count} ${count === 1 ? "deal" : "deals"} lost`}
      description="The reason is saved on each deal and counted in the Deals closed report. Leave it empty to skip."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(reason.trim());
        }}
        className="space-y-4"
      >
        <Input autoFocus list="bulk-lost-reasons" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Budget, timing, chose a competitor…" aria-label="Why were they lost?" maxLength={500} />
        <LostReasonList id="bulk-lost-reasons" reasons={reasons} />
        {reasons.length ? (
          <div className="flex flex-wrap gap-1.5">
            {reasons.slice(0, 8).map((r) => (
              <button key={r} type="button" onClick={() => setReason(r)} className={cn("rounded-md", reason === r && "ring-2 ring-brand")}>
                <Badge>{r}</Badge>
              </button>
            ))}
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            Mark lost
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
