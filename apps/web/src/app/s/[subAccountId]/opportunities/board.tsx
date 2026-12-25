"use client";

import { useRouter } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import type { BoardDeal, BoardStage, CustomFieldDef, DealStatus } from "@asr/core";
import { DEAL_CARD_FIELDS } from "@asr/core/deal-card";
import type { DateRangeValue } from "@asr/core/date-range";
import { dealFilterCount, dealFilterOptions, filterStages, type DealFilter } from "@asr/core/deal-filter";
import { AlertTriangle, ArrowDown, ArrowUp, Filter, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useTransition, type HTMLAttributes, type ReactNode } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { confirmDiscard } from "@/components/unsaved-changes";
import { CustomFieldsSection } from "@/components/custom-field-input";
import { Avatar, Badge, Button, buttonClass, cn, Field, formatMoney, Input, Label, Select, Textarea } from "@/components/ui";
import { Dialog, Sheet } from "@/components/ui/overlay";
import { openConversationAction } from "../conversations/actions";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DealHistory } from "./deal-history";
import { DealDocuments } from "./deal-documents";
import { DealRecords } from "./deal-records";
import { useSetBoardTotals } from "./board-totals";
import { addDealNoteAction, createOpportunityAction, dealNotesAction, deleteOpportunityAction, moveOpportunityAction, saveCardFieldsAction, updateOpportunityAction, type DealNote } from "./actions";
import { CardIcon } from "./card-icons";
import { ContactDrawer } from "./contact-drawer";
import { DealFilters } from "./deal-filters";
import { DealTable } from "./deal-table";
import { LostReasonList } from "./lost-reasons";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";

export type ContactOption = { id: string; name: string };
/** A product a new deal can be for: picking it fills in the value (in rupees) and the currency. */
export type DealProductOption = { id: string; name: string; value: number; currency: string };

const STATUS_TONE = { open: "brand", won: "success", lost: "danger", abandoned: "neutral" } as const;

function ago(d: Date, timeZone: string | null | undefined) {
  const days = Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days}d ago`;
  return zoneTime(d, timeZone, DAY_MONTH);
}
// Dates in the account's time zone (zoneTime reuses one formatter per zone and format).
const DAY_MONTH: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
const DATE: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };

/** `contactHref` / `onContact`: the deal title, the avatar and the contact name are links that open the contact drawer
 *  (people with Contacts). */
type CardCtx = { fields: string[]; dealFields: CustomFieldDef[]; timeZone?: string | null; contactHref?: (d: BoardDeal) => string; onContact?: (d: BoardDeal) => void };

function customText(v: unknown) {
  if (v == null || v === "") return null;
  if (Array.isArray(v)) return v.join(", ") || null;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v);
}

/** `opener`: without contact links the title is the card's button (keyboard and screen readers); the whole card opens
 *  it by mouse. With contact links the title opens the contact, and the card's footer has the deal's button. */
function DealCardBody({ deal, dragging, card, opener }: { deal: BoardDeal; dragging?: boolean; card: CardCtx; opener?: { label: string; attributes: HTMLAttributes<HTMLElement> } }) {
  const has = (k: string) => card.fields.includes(k);
  const contactHref = card.onContact && card.contactHref && !dragging ? card.contactHref(deal) : null;
  // A link to the contact drawer. Cmd / Ctrl / Shift-click opens the contact page in a new tab or window, as any link.
  // draggable={false}: the browser's own link dragging would take over from dragging the card. On phones a card drags
  // after a 200 ms press, so a long press on the link opens no link menu (touch only; right-click still works).
  const toContact = (children: ReactNode, className: string, extra: Record<string, string>) => (
    <a
      href={contactHref!}
      draggable={false}
      title={`View ${deal.contactName}`}
      {...extra}
      onContextMenu={(e) => {
        if ((e.nativeEvent as PointerEvent).pointerType === "touch") e.preventDefault();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        card.onContact!(deal);
      }}
      className={cn("rounded select-none [-webkit-touch-callout:none] hover:text-brand hover:underline", className)}
    >
      {children}
    </a>
  );
  const line = (icon: ReactNode, text: string | null, title: string) =>
    text ? (
      <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted" title={title}>
        <span className="shrink-0 text-subtle">{icon}</span>
        <span className="truncate">{text}</span>
      </p>
    ) : null;
  return (
    <div className={cn("text-left", dragging && "rotate-1")}>
      <div className="flex items-start justify-between gap-2">
        {contactHref ? (
          toContact(deal.title, "min-w-0 text-sm leading-snug font-medium text-ink", { "data-contact-title": "", "aria-label": `${deal.title}. View ${deal.contactName}` })
        ) : opener ? (
          <button type="button" {...opener.attributes} aria-label={opener.label} className="min-w-0 rounded text-left text-sm leading-snug font-medium text-ink">
            {deal.title}
          </button>
        ) : (
          <p className="text-sm leading-snug font-medium text-ink">{deal.title}</p>
        )}
        {deal.status !== "open" ? (
          <Badge tone={STATUS_TONE[deal.status]} className="shrink-0 capitalize">
            {deal.status}
          </Badge>
        ) : null}
      </div>
      {has("contact") || has("value") ? (
        <div className="mt-3 flex items-center justify-between gap-2">
          {has("contact") ? (
            contactHref ? (
              toContact(
                <>
                  <Avatar name={deal.contactName} size="sm" />
                  <span className="truncate">{deal.contactName}</span>
                </>,
                "flex min-w-0 items-center gap-1.5 text-xs text-muted",
                { "data-contact-link": "" },
              )
            ) : (
              <div className="flex min-w-0 items-center gap-1.5">
                <Avatar name={deal.contactName} size="sm" />
                <span className="truncate text-xs text-muted">{deal.contactName}</span>
              </div>
            )
          ) : (
            <span />
          )}
          {has("value") ? <span className="shrink-0 text-xs font-semibold text-ink tabular-nums">{formatMoney(deal.value, deal.currency)}</span> : null}
        </div>
      ) : null}
      <div className="mt-2 space-y-1">
        {card.fields.map((k) => {
          switch (k) {
            case "company":
              return <div key={k}>{line(<CardIcon name="building-2" className="size-3.5" />, deal.companyName, "Company")}</div>;
            case "email":
              return <div key={k}>{line(<CardIcon name="mail" className="size-3.5" />, deal.contactEmail, "Email")}</div>;
            case "phone":
              return <div key={k}>{line(<CardIcon name="phone" className="size-3.5" />, deal.contactPhone, "Phone")}</div>;
            case "source":
              return <div key={k}>{line(<CardIcon name="tag" className="size-3.5" />, deal.source, "Source")}</div>;
            case "owner":
              return <div key={k}>{line(<CardIcon name="user" className="size-3.5" />, deal.ownerName, "Owner")}</div>;
            case "created":
              return <div key={k}>{line(<CardIcon name="calendar-plus" className="size-3.5" />, `Created ${zoneTime(deal.createdAt, card.timeZone, DATE)}`, "Created on")}</div>;
            case "updated":
              return <div key={k}>{line(<CardIcon name="clock" className="size-3.5" />, `Updated ${ago(deal.updatedAt, card.timeZone)}`, `Updated ${zoneTime(deal.updatedAt, card.timeZone, DATE)}`)}</div>;
            case "tags":
              return deal.tags.length ? (
                <div key={k} className="flex flex-wrap gap-1">
                  {deal.tags.slice(0, 4).map((t) => (
                    <span key={t} className="rounded-full bg-brand/10 px-1.5 py-0.5 text-[10px] text-brand">{t}</span>
                  ))}
                </div>
              ) : null;
            default: {
              if (!k.startsWith("custom:")) return null;
              const def = card.dealFields.find((f) => f.key === k.slice(7));
              const text = def ? customText(deal.customFields[def.key]) : null;
              return text ? (
                <p key={k} className="truncate text-xs text-muted" title={def!.label}>
                  <span className="text-subtle">{def!.label}:</span> {text}
                </p>
              ) : null;
            }
          }
        })}
      </div>
    </div>
  );
}

type Access = { conversations: boolean; contacts: boolean; payments: boolean };

/** Id prefix of a deal shown before the server has saved it. */
const PENDING = "pending:";

// Calls the action directly instead of a <form> per card: a server-action form renders three hidden inputs with the
// action and its arguments on every card, a fifth of the board's HTML. The action opens (or starts) the conversation
// and redirects to it, as the form did.
function OpenConversationButton({ subAccountId, contactId, contactName }: { subAccountId: string; contactId: string; contactName: string }) {
  const [, start] = useTransition();
  return (
    <button
      type="button"
      onClick={() => start(() => openConversationAction(subAccountId, contactId))}
      title="Open conversation"
      aria-label={`Open conversation with ${contactName}`}
      className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-brand"
    >
      <CardIcon name="message-square" className="size-3.5" />
    </button>
  );
}

function DraggableDeal({ deal, onOpen, onNotes, card, access, subAccountId }: { deal: BoardDeal; onOpen: () => void; onNotes: () => void; card: CardCtx; access: Access; subAccountId: string }) {
  // A deal just added shows straight away; it can be opened or moved once the server has saved it.
  const saving = deal.id.startsWith(PENDING);
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: deal.id, data: { stageId: deal.stageId }, disabled: saving });
  const contactLinks = Boolean(card.onContact && card.contactHref);
  const openLabel = `${deal.title}, ${formatMoney(deal.value, deal.currency)}. Open deal`;
  return (
    <div
      ref={setNodeRef}
      data-deal-card={deal.title}
      aria-busy={saving || undefined}
      className={cn("rounded-lg border border-line bg-surface shadow-xs transition hover:border-line-strong hover:shadow-sm", isDragging && "opacity-30", saving && "pointer-events-none opacity-60")}
    >
      {/* The whole card drags and, by mouse, opens the deal where it has no link. With contact links (the title, the
          avatar and the name open the contact drawer) the deal's button for the keyboard is in the footer; without them
          it is the title. No control sits inside another. */}
      <div onClick={onOpen} {...listeners} className="block w-full touch-manipulation cursor-grab p-3 pb-2 active:cursor-grabbing">
        <DealCardBody deal={deal} card={card} opener={contactLinks ? undefined : { label: openLabel, attributes }} />
      </div>
      {access.conversations || access.contacts ? (
        <div className="flex items-center gap-1 border-t border-line px-2 py-1">
          {access.conversations ? (
            <OpenConversationButton subAccountId={subAccountId} contactId={deal.contactId} contactName={deal.contactName} />
          ) : null}
          {access.contacts ? (
            <button type="button" onClick={onNotes} title="Notes" aria-label={`Notes for ${deal.contactName} (${deal.noteCount})`} className="inline-flex items-center gap-1 rounded-md p-1.5 text-xs text-muted hover:bg-surface-muted hover:text-brand">
              <CardIcon name="sticky-note" className="size-3.5" />
              {deal.noteCount ? <span className="tabular-nums">{deal.noteCount}</span> : null}
            </button>
          ) : null}
          {contactLinks ? (
            <button type="button" {...attributes} onClick={onOpen} title="Open deal" aria-label={openLabel} className="ml-auto rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-brand">
              <CardIcon name="panel-right-open" className="size-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function CardFieldsDialog({ open, onOpenChange, value, dealFields, onSave, pending }: { open: boolean; onOpenChange: (o: boolean) => void; value: string[]; dealFields: CustomFieldDef[]; onSave: (v: string[]) => void; pending: boolean }) {
  const all = [...DEAL_CARD_FIELDS.map((f) => ({ key: f.key as string, label: f.label })), ...dealFields.map((f) => ({ key: `custom:${f.key}`, label: f.label }))];
  const [chosen, setChosen] = useState<string[]>(value);
  useEffect(() => setChosen(value), [value, open]);
  const label = (k: string) => all.find((f) => f.key === k)?.label ?? k;
  const move = (i: number, d: -1 | 1) => {
    const next = [...chosen];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    setChosen(next);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Card fields" description="Choose what shows on your deal cards, and in which order. Only you see this choice.">
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-x-4 gap-y-2">
          {all.map((f) => (
            <label key={f.key} className="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" checked={chosen.includes(f.key)} onChange={(e) => setChosen(e.target.checked ? [...chosen, f.key] : chosen.filter((k) => k !== f.key))} />
              {f.label}
            </label>
          ))}
        </div>
        {chosen.length > 1 ? (
          <div>
            <p className="mb-1 text-xs text-muted">Order</p>
            <ol className="space-y-1">
              {chosen.map((k, i) => (
                <li key={k} className="flex items-center justify-between rounded-md bg-surface-muted px-2 py-1 text-sm">
                  {label(k)}
                  <span className="flex gap-1">
                    <button type="button" aria-label={`Move ${label(k)} up`} disabled={i === 0} onClick={() => move(i, -1)} className="rounded p-0.5 text-muted hover:text-ink disabled:opacity-30"><ArrowUp className="size-3.5" /></button>
                    <button type="button" aria-label={`Move ${label(k)} down`} disabled={i === chosen.length - 1} onClick={() => move(i, 1)} className="rounded p-0.5 text-muted hover:text-ink disabled:opacity-30"><ArrowDown className="size-3.5" /></button>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={pending} onClick={() => onSave(chosen)}>Save</Button>
        </div>
      </div>
    </Dialog>
  );
}

function NotesSheet({ subAccountId, deal, onClose, onAdded, timeZone }: { subAccountId: string; timeZone?: string | null; deal: BoardDeal | null; onClose: () => void; onAdded: (contactId: string) => void }) {
  const [notes, setNotes] = useState<DealNote[] | null>(null);
  const [draft, setDraft] = useState("");
  const [pending, start] = useTransition();
  useEffect(() => {
    if (!deal) return;
    setNotes(null);
    setDraft("");
    void dealNotesAction(subAccountId, deal.contactId).then((r) => (r.ok ? setNotes(r.data) : (toast.error(r.error), setNotes([]))));
  }, [deal, subAccountId]);
  const add = () =>
    start(async () => {
      if (!deal || !draft.trim()) return;
      const r = await addDealNoteAction(subAccountId, deal.contactId, draft);
      if (!r.ok) return void toast.error(r.error);
      setNotes([{ id: String(Date.now()), body: draft.trim(), createdAt: new Date().toISOString(), author: "You" }, ...(notes ?? [])]);
      setDraft("");
      onAdded(deal.contactId);
    });
  return (
    <Sheet open={deal !== null} onOpenChange={(o) => !o && onClose()} title={deal ? `Notes · ${deal.contactName}` : "Notes"} description="Notes on the contact, shared with your team.">
      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="deal-note">Add a note</Label>
          <Textarea id="deal-note" rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Called, wants a quote by Friday…" onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && add()} />
          <Button size="sm" disabled={pending || !draft.trim()} onClick={add}>Add note</Button>
        </div>
        {notes === null ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : notes.length === 0 ? (
          <p className="text-sm text-muted">No notes yet.</p>
        ) : (
          <ul className="space-y-3">
            {notes.map((n) => (
              <li key={n.id} className="rounded-lg bg-surface-muted p-3">
                <p className="text-sm whitespace-pre-wrap text-ink">{n.body}</p>
                <p className="mt-1 text-xs text-muted">{n.author} · {zoneTime(n.createdAt, timeZone, SHORT_TIME)}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}

function Column({
  stage,
  onOpen,
  onNotes,
  onAdd,
  canAdd,
  card,
  access,
  subAccountId,
}: {
  stage: BoardStage;
  onOpen: (d: BoardDeal) => void;
  onNotes: (d: BoardDeal) => void;
  onAdd: () => void;
  canAdd: boolean;
  card: CardCtx;
  access: Access;
  subAccountId: string;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });
  return (
    <section className="flex w-72 shrink-0 flex-col rounded-xl bg-surface-muted/70 ring-1 ring-line" aria-label={stage.name}>
      <header className="flex items-center justify-between gap-2 px-3 pt-3 pb-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 truncate text-sm font-semibold text-ink">
            {stage.name}
            <span className="rounded-full bg-surface px-1.5 text-xs font-medium text-muted ring-1 ring-line">{stage.opportunities.length}</span>
          </h2>
          <p className="mt-0.5 text-xs text-muted tabular-nums">{formatMoney(stage.total, "INR")}</p>
        </div>
        {canAdd ? (
          <button type="button" onClick={onAdd} className="rounded-md p-1 text-muted hover:bg-surface hover:text-ink" aria-label={`Add deal to ${stage.name}`}>
            <Plus className="size-4" />
          </button>
        ) : null}
      </header>
      <div
        ref={setNodeRef}
        className={cn("flex min-h-24 flex-1 flex-col gap-2 rounded-b-xl p-2 transition-colors", isOver && "bg-brand-soft")}
      >
        {stage.opportunities.map((d) => (
          <DraggableDeal key={d.id} deal={d} onOpen={() => onOpen(d)} onNotes={() => onNotes(d)} card={card} access={access} subAccountId={subAccountId} />
        ))}
        {stage.opportunities.length === 0 ? (
          <p className={cn("rounded-lg border border-dashed border-line-strong px-3 py-6 text-center text-xs text-subtle", isOver && "border-brand text-brand")}>
            Drop deals here
          </p>
        ) : null}
      </div>
    </section>
  );
}

function DealFields({
  contacts,
  stages,
  deal,
  defaultStageId,
  dealFields,
  lostReasons = [],
  products = [],
  onContactChange,
}: {
  contacts: ContactOption[];
  stages: BoardStage[];
  deal?: BoardDeal;
  defaultStageId?: string;
  dealFields: CustomFieldDef[];
  /** The account's past lost reasons, suggested when marking the deal lost. */
  lostReasons?: string[];
  /** New deals: products to pick from (the value and currency follow the product's price). */
  products?: DealProductOption[];
  onContactChange?: (contactId: string) => void;
}) {
  const [status, setStatus] = useState<DealStatus>(deal?.status ?? "open");
  const [currency, setCurrency] = useState("INR");
  const symbol = currency === "INR" ? "₹" : currency;
  // Picking a product fills in its price (and the deal name when it's still empty); both can still be changed.
  const pickProduct = (select: HTMLSelectElement) => {
    const p = products.find((x) => x.id === select.value);
    const form = select.form;
    setCurrency(p?.currency ?? "INR");
    if (!p || !form) return;
    const value = form.elements.namedItem("value");
    if (value instanceof HTMLInputElement) value.value = String(p.value);
    const title = form.elements.namedItem("title");
    if (title instanceof HTMLInputElement && !title.value.trim()) title.value = p.name;
  };
  return (
    <>
      <Field label="Deal name" name="title" defaultValue={deal?.title} required placeholder="Website + ads package" autoFocus={!deal} />
      {!deal && products.length ? (
        <div>
          <Label htmlFor="deal-product" hint="Optional. Fills in the value from its price.">
            Product
          </Label>
          <Select id="deal-product" name="productId" defaultValue="" onChange={(e) => pickProduct(e.currentTarget)}>
            <option value="">No product</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({formatMoney(p.value, p.currency)})
              </option>
            ))}
          </Select>
          <input type="hidden" name="currency" value={currency} />
        </div>
      ) : null}
      <div>
        <Label htmlFor="deal-contact">Contact</Label>
        <Select id="deal-contact" name="contactId" defaultValue={deal?.contactId} required onChange={onContactChange ? (e) => onContactChange(e.currentTarget.value) : undefined}>
          {contacts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="deal-stage">Stage</Label>
          <Select id="deal-stage" name="stageId" defaultValue={deal?.stageId ?? defaultStageId}>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </div>
        <Field label={`Value (${deal ? (deal.currency === "INR" ? "₹" : deal.currency) : symbol})`} name="value" type="number" min={0} step="1" defaultValue={deal?.value ?? 0} />
      </div>
      {deal ? (
        <>
          <div>
            <Label htmlFor="deal-status">Status</Label>
            <Select id="deal-status" name="status" value={status} onChange={(e) => setStatus(e.target.value as DealStatus)}>
              <option value="open">Open</option>
              <option value="won">Won</option>
              <option value="lost">Lost</option>
              <option value="abandoned">Abandoned</option>
            </Select>
          </div>
          {status === "lost" ? (
            <div>
              <Label htmlFor="deal-lost">Why was it lost?</Label>
              <Input id="deal-lost" name="lostReason" list="deal-lost-reasons" defaultValue={deal.lostReason ?? ""} maxLength={500} placeholder="Budget, timing, chose a competitor…" />
              <LostReasonList id="deal-lost-reasons" reasons={lostReasons} />
            </div>
          ) : null}
        </>
      ) : null}
      <CustomFieldsSection defs={dealFields} values={deal?.customFields} />
    </>
  );
}

export function Board({
  openDealId,
  subAccountId,
  pipelineId,
  stages,
  contacts,
  toolbar,
  dealFields = [],
  cardFields,
  access = { conversations: false, contacts: false, payments: false },
  timeZone,
  view = "board",
  status = "open",
  added = {},
  people,
  knownTags,
  workflows,
  lostReasons,
  products = [],
  allowDuplicates = false,
}: {
  /** A deal to open on arrival (`?deal=`). */
  openDealId?: string;
  subAccountId: string;
  pipelineId: string;
  stages: BoardStage[];
  contacts: ContactOption[];
  dealFields?: CustomFieldDef[];
  /** The person's chosen card fields. */
  cardFields: string[];
  access?: Access;
  /** Left side of the row above the board (filters, hints). */
  toolbar?: ReactNode;
  /** The account's time zone, for note times. */
  timeZone?: string | null;
  /** Kanban columns, or a table with search, sort and bulk actions. */
  view?: "board" | "list";
  /** The status on screen (the list view's bulk bar offers the others). */
  status?: DealStatus;
  /** The "Date added" filter in the address: `stages` hold only those deals. */
  added?: DateRangeValue;
  /** The list view's "Assign owner", "Tag contacts" and "Add to automation" options. */
  people?: { value: string; label: string }[];
  knownTags?: string[];
  workflows?: { value: string; label: string }[];
  /** The account's past lost reasons, suggested when marking deals lost. */
  lostReasons?: string[];
  /** Products a new deal can be for (empty without Payments). */
  products?: DealProductOption[];
  /** The pipeline's "Allow duplicate deals" setting: off, a contact has at most one open deal here. */
  allowDuplicates?: boolean;
}) {
  const [columns, setColumns] = useState(stages);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selected, setSelected] = useState<BoardDeal | null>(() => (openDealId ? stages.flatMap((st) => st.opportunities).find((d) => d.id === openDealId) ?? null : null));
  // Typed into the open deal's form since it opened (closing it then asks first).
  const dealEdited = useRef(false);
  useEffect(() => {
    dealEdited.current = false;
  }, [selected?.id]);
  const [addTo, setAddToState] = useState<string | null>(null);
  // The contact picked in New deal ("" = the first one, the select's default), and a deal the server said is a second
  // open one for the contact in this pipeline (asked again with "Add anyway" when the pipeline allows duplicates).
  const [addContact, setAddContact] = useState("");
  const [dupe, setDupe] = useState<{ form: FormData; message: string; link?: string; canAddAnyway: boolean } | null>(null);
  const setAddTo = (stageId: string | null) => {
    setAddContact("");
    setAddToState(stageId);
  };
  const [notesFor, setNotesFor] = useState<BoardDeal | null>(null);
  /** The contact drawer (the card's contact name). */
  const [peekFor, setPeekFor] = useState<BoardDeal | null>(null);
  const [fields, setFields] = useState(cardFields);
  const [editFields, setEditFields] = useState(false);
  const [savingFields, startSaving] = useTransition();
  const [, startTransition] = useTransition();
  useEffect(() => setColumns(stages), [stages]);
  // Filters narrow the deals on screen; the stage totals and the count in the header follow them.
  const [filter, setFilter] = useState<DealFilter>({});
  const [showFilters, setShowFilters] = useState(false);
  const filterCount = dealFilterCount(filter) + (added.range ? 1 : 0);
  const shown = useMemo(() => filterStages(columns, filter), [columns, filter]);
  const filterOptions = useMemo(() => dealFilterOptions(columns), [columns]);
  const router = useRouter();
  const clearFilters = () => {
    setFilter({});
    if (!added.range) return;
    const q = new URLSearchParams(window.location.search);
    for (const k of ["range", "from", "to", "days"]) q.delete(k);
    router.push(`?${q}`);
  };
  const setTotals = useSetBoardTotals();
  useEffect(() => {
    setTotals?.({ count: shown.reduce((n, c) => n + c.opportunities.length, 0), total: shown.reduce((sum, c) => sum + c.total, 0) });
  }, [shown, setTotals]);
  useEffect(() => setFields(cardFields), [cardFields]);
  const card: CardCtx = { fields, dealFields, timeZone, ...(access.contacts ? { contactHref: (d: BoardDeal) => `/s/${subAccountId}/contacts/${d.contactId}`, onContact: setPeekFor } : {}) };
  const saveFields = (next: string[]) =>
    startSaving(async () => {
      const before = fields;
      setFields(next);
      setEditFields(false);
      const r = await saveCardFieldsAction(subAccountId, next);
      if (!r.ok) {
        setFields(before);
        toast.error(r.error);
      }
    });
  const noteAdded = (contactId: string) =>
    setColumns((cols) => cols.map((c) => ({ ...c, opportunities: c.opportunities.map((d) => (d.contactId === contactId ? { ...d, noteCount: d.noteCount + 1 } : d)) })));

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
  );
  const activeDeal = useMemo(
    () => columns.flatMap((c) => c.opportunities).find((d) => d.id === activeId) ?? null,
    [columns, activeId],
  );

  function onDragStart(e: DragStartEvent) {
    setActiveId(String(e.active.id));
  }

  function onDragEnd(e: DragEndEvent) {
    setActiveId(null);
    const dealId = String(e.active.id);
    const from = e.active.data.current?.stageId as string | undefined;
    const to = e.over ? String(e.over.id) : null;
    if (!to || !from || to === from) return;

    const before = columns;
    const deal = before.flatMap((c) => c.opportunities).find((d) => d.id === dealId);
    if (!deal) return;
    const moved = { ...deal, stageId: to, updatedAt: new Date() };
    setColumns(
      before.map((c) => {
        if (c.id === from) {
          const opportunities = c.opportunities.filter((d) => d.id !== dealId);
          return { ...c, opportunities, total: c.total - deal.value };
        }
        if (c.id === to) return { ...c, opportunities: [moved, ...c.opportunities], total: c.total + deal.value };
        return c;
      }),
    );
    startTransition(async () => {
      const result = await moveOpportunityAction(subAccountId, dealId, to);
      if (result?.error) {
        setColumns(before);
        toast.error(result.error);
      }
    });
  }

  const canAdd = contacts.length > 0;
  // The picked contact's open deals on this board (cards still being saved count too), to warn before adding another.
  const pickedContact = addContact || contacts[0]?.id || "";
  const openOfContact =
    addTo !== null && status === "open" ? columns.flatMap((c) => c.opportunities).filter((d) => d.contactId === pickedContact && d.status === "open") : [];

  // Add deal: the card appears at once; the server's copy replaces it when the board reloads.
  function addDeal(form: FormData) {
    const stageId = String(form.get("stageId") || addTo || columns[0]?.id || "");
    const contactId = String(form.get("contactId") ?? "");
    const value = Number(form.get("value")) || 0;
    const now = new Date();
    const temp: BoardDeal = {
      id: `${PENDING}${now.getTime()}`,
      stageId,
      title: String(form.get("title") ?? "").trim(),
      value,
      currency: String(form.get("currency") || "INR"),
      status: "open",
      lostReason: null,
      customFields: {},
      contactId,
      contactName: contacts.find((c) => c.id === contactId)?.name ?? "",
      contactEmail: null,
      contactPhone: null,
      companyName: null,
      tags: [],
      source: null,
      ownerName: null,
      noteCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    const place = (cols: BoardStage[], add: boolean) =>
      cols.map((c) =>
        c.id !== stageId
          ? c
          : add
            ? { ...c, opportunities: [temp, ...c.opportunities], total: c.total + value }
            : { ...c, opportunities: c.opportunities.filter((d) => d.id !== temp.id), total: c.total - value },
      );
    setColumns((cols) => place(cols, true));
    setAddTo(null);
    startTransition(async () => {
      const result = await createOpportunityAction(subAccountId, undefined, form);
      if (result?.ok) toast.success(result.message ?? "Deal added.");
      else {
        setColumns((cols) => place(cols, false));
        // An open deal the board didn't show (e.g. added by someone else meanwhile): ask before adding another.
        if (result?.code === "duplicate_deal" || result?.code === "duplicate_deal_only") setDupe({ form, message: result.error ?? "", link: result.link, canAddAnyway: result.code === "duplicate_deal" });
        else toast.error(result?.error ?? "Couldn't add the deal.");
      }
    });
  }

  // What screen readers hear while dragging: names, not ids.
  const dealName = (id: string | number) => columns.flatMap((c) => c.opportunities).find((d) => d.id === id)?.title ?? "Deal";
  const stageName = (id: string | number | undefined) => columns.find((c) => c.id === id)?.name ?? "";
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${dealName(active.id)}.`,
    onDragOver: ({ active, over }) => (over ? `${dealName(active.id)} is over ${stageName(over.id)}.` : `${dealName(active.id)} is not over a stage.`),
    onDragEnd: ({ active, over }) => (over ? `${dealName(active.id)} moved to ${stageName(over.id)}.` : `${dealName(active.id)} was not moved.`),
    onDragCancel: ({ active }) => `Moving ${dealName(active.id)} was cancelled.`,
  };
  const accessibility = {
    announcements,
    screenReaderInstructions: { draggable: "To move a deal, press space, use the arrow keys to choose a stage, then press space again. Press escape to cancel." },
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">{toolbar}</div>
        <div className="flex flex-wrap gap-2">
          <Button variant={filterCount ? "primary" : "secondary"} onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters || filterCount > 0}>
            <Filter /> {filterCount ? `Filters (${filterCount})` : "Filters"}
          </Button>
          {view === "board" ? (
            <Button variant="secondary" onClick={() => setEditFields(true)}>
              <SlidersHorizontal /> Card fields
            </Button>
          ) : null}
          {canAdd && columns[0] ? (
            <Button onClick={() => setAddTo(columns[0]!.id)}>
              <Plus /> Add deal
            </Button>
          ) : null}
        </div>
      </div>
      {showFilters || filterCount > 0 ? (
        <div className="mb-4">
          <DealFilters value={filter} onChange={setFilter} options={filterOptions} added={added} onClear={clearFilters} />
        </div>
      ) : null}
      {view === "list" ? (
        <DealTable subAccountId={subAccountId} stages={shown} status={status} onOpen={setSelected} timeZone={timeZone} people={people} knownTags={knownTags} workflows={workflows} lostReasons={lostReasons} filtered={filterCount > 0} />
      ) : (
      <DndContext accessibility={accessibility} sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setActiveId(null)}>
        {/* data-wide lets the page use the full width (app-shell), so every stage fits on wide screens. */}
        <div data-wide className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
          {shown.map((stage) => (
            <Column key={stage.id} stage={stage} onOpen={setSelected} onNotes={setNotesFor} onAdd={() => setAddTo(stage.id)} canAdd={canAdd} card={card} access={access} subAccountId={subAccountId} />
          ))}
        </div>
        <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" }}>
          {activeDeal ? (
            <div className="w-68 rounded-lg border border-line bg-surface p-3 shadow-lg ring-2 ring-brand/30">
              <DealCardBody deal={activeDeal} card={card} dragging />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
      )}

      <Sheet
        open={selected !== null}
        onOpenChange={(open) => {
          // Closing with edits that weren't saved asks first (nothing is saved until "Save deal").
          if (!open && (!dealEdited.current || confirmDiscard("Discard your changes to this deal?"))) setSelected(null);
        }}
        title={selected?.title ?? "Deal"}
        description={selected ? `${selected.contactName} · ${formatMoney(selected.value, selected.currency)}` : undefined}
      >
        {selected ? (
          <div className="space-y-6">
            <div onInput={() => (dealEdited.current = true)} onChange={() => (dealEdited.current = true)}>
            <ActionForm
              key={selected.id}
              action={updateOpportunityAction.bind(null, subAccountId, selected.id)}
              className="space-y-4"
              onSuccess={() => {
                dealEdited.current = false;
                setSelected(null);
              }}
              guardUnsaved
            >
              <DealFields contacts={contacts.length ? contacts : [{ id: selected.contactId, name: selected.contactName }]} stages={columns} deal={selected} dealFields={dealFields} lostReasons={lostReasons} />
              <SubmitButton className="w-full">Save deal</SubmitButton>
            </ActionForm>
            </div>
            {access.payments ? <DealDocuments key={`documents-${selected.id}`} subAccountId={subAccountId} deal={selected} /> : null}
            {access.contacts ? <DealRecords key={`records-${selected.id}`} subAccountId={subAccountId} dealId={selected.id} /> : null}
            <DealHistory key={`history-${selected.id}`} subAccountId={subAccountId} dealId={selected.id} />
            <div className="border-t border-line pt-4">
              <ConfirmDialog
                trigger={
                  <>
                    <Trash2 /> Delete deal
                  </>
                }
                triggerClassName="text-danger hover:text-danger"
                title={`Delete “${selected.title}”?`}
                description="This deletes the deal and its card for good. It can't be undone. To keep it on record, set its status to Lost or Abandoned instead."
                action={deleteOpportunityAction.bind(null, subAccountId, selected.id)}
                confirmLabel="Delete deal"
                successMessage="Deal deleted."
                onSuccess={() => {
                  const gone = selected;
                  setSelected(null);
                  setColumns((cols) =>
                    cols.map((c) => (c.id === gone.stageId ? { ...c, opportunities: c.opportunities.filter((d) => d.id !== gone.id), total: c.total - gone.value } : c)),
                  );
                }}
              />
            </div>
          </div>
        ) : null}
      </Sheet>

      <CardFieldsDialog open={editFields} onOpenChange={setEditFields} value={fields} dealFields={dealFields} onSave={saveFields} pending={savingFields} />
      <NotesSheet subAccountId={subAccountId} deal={notesFor} onClose={() => setNotesFor(null)} onAdded={noteAdded} timeZone={timeZone} />
      <ContactDrawer subAccountId={subAccountId} contactId={peekFor?.contactId ?? null} contactName={peekFor?.contactName ?? ""} timeZone={timeZone} onClose={() => setPeekFor(null)} />

      <Dialog
        open={addTo !== null}
        onOpenChange={(open) => !open && setAddTo(null)}
        title="New deal"
        description="Every deal belongs to a contact."
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            addDeal(new FormData(event.currentTarget));
          }}
        >
          <input type="hidden" name="pipelineId" value={pipelineId} />
          <DealFields contacts={contacts} stages={columns} defaultStageId={addTo ?? undefined} dealFields={dealFields} products={products} onContactChange={setAddContact} />
          {openOfContact.length ? (
            <div role="alert" className="flex gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-ink">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              <p>
                {contacts.find((c) => c.id === pickedContact)?.name ?? "This contact"} already has{" "}
                {openOfContact.length === 1 ? "an open deal" : `${openOfContact.length} open deals`} in this pipeline:{" "}
                {openOfContact[0]!.id.startsWith(PENDING) ? (
                  <span className="font-medium">{openOfContact[0]!.title}</span>
                ) : (
                  <button
                    type="button"
                    className="font-medium text-brand hover:underline"
                    onClick={() => {
                      setSelected(openOfContact[0]!);
                      setAddTo(null);
                    }}
                  >
                    {openOfContact[0]!.title}
                  </button>
                )}{" "}
                ({columns.find((c) => c.id === openOfContact[0]!.stageId)?.name}).{" "}
                {allowDuplicates ? "Add another only if it's a separate sale." : "This pipeline allows one open deal per contact, so open that one instead."}
              </p>
            </div>
          ) : null}
          {openOfContact.length && allowDuplicates ? <input type="hidden" name="allowDuplicate" value="1" /> : null}
          <div className="flex justify-end gap-2 pt-2">
            {openOfContact.length && !allowDuplicates ? (
              <Button
                type="button"
                disabled={openOfContact[0]!.id.startsWith(PENDING)}
                onClick={() => {
                  setSelected(openOfContact[0]!);
                  setAddTo(null);
                }}
              >
                Open that deal
              </Button>
            ) : (
              <Button type="submit">{openOfContact.length ? "Add anyway" : "Add deal"}</Button>
            )}
          </div>
        </form>
      </Dialog>

      <Dialog open={dupe !== null} onOpenChange={(open) => !open && setDupe(null)} title="Already has an open deal" description={dupe?.message}>
        <div className="flex flex-wrap justify-end gap-2">
          {dupe?.link ? (
            // A full load: the page opens the deal from `?deal=` when it loads.
            <a href={dupe.link} className={buttonClass("secondary")}>
              Open that deal
            </a>
          ) : null}
          {allowDuplicates && dupe?.canAddAnyway ? (
            <Button
              onClick={() => {
                const form = dupe!.form;
                form.set("allowDuplicate", "1");
                setDupe(null);
                addDeal(form);
              }}
            >
              Add anyway
            </Button>
          ) : (
            <Button variant={dupe?.link ? "ghost" : "primary"} onClick={() => setDupe(null)}>
              Close
            </Button>
          )}
        </div>
      </Dialog>
    </>
  );
}
