"use client";

import type { ContactQuery } from "@asr/core";
import { contactSortCookie, DEFAULT_CONTACT_COLUMNS, DEFAULT_CONTACT_SORT, isSortableContactColumn, nextContactSort, serializeContactSort, type ContactSort, type ContactSortKey } from "@asr/core/contact-columns";
import { ArrowDown, ArrowUp, BellOff, Download, Kanban, Megaphone, Merge, PenLine, Star, Tag, Trash2, UserRound, Workflow, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Avatar, Badge, Button, buttonClass, cn, Input, table } from "@/components/ui";
import { Select, Textarea } from "@/components/ui/form";
import { Dialog } from "@/components/ui/overlay";
import { bulkBroadcastAction, bulkDeleteAction, bulkDndAction, bulkEnrollAction, bulkFieldAction, bulkOwnerAction, bulkPipelineAction, bulkTagAction, type BulkTarget } from "../actions";
import { MergePicker } from "../duplicates/merge-group";
import { bulkReviewRequestAction } from "../../reputation/actions";

export type ContactRow = {
  id: string;
  name: string;
  subtitle: string;
  email: string | null;
  phone: string | null;
  tags: string[];
  added: string;
  /** The chosen columns' cells (contact-columns.ts contactCells): text, or a list for tags. */
  cells: Record<string, string | string[]>;
};

function TagDialog({
  mode,
  open,
  onOpenChange,
  knownTags,
  onSubmit,
  count,
}: {
  mode: "add" | "remove";
  open: boolean;
  onOpenChange: (o: boolean) => void;
  knownTags: string[];
  onSubmit: (tag: string) => void;
  count: number;
}) {
  const [tag, setTag] = useState("");
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setTag("");
      }}
      title={mode === "add" ? `Add a tag to ${count} ${count === 1 ? "contact" : "contacts"}` : `Remove a tag from ${count} ${count === 1 ? "contact" : "contacts"}`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (tag.trim()) onSubmit(tag.trim());
        }}
        className="space-y-4"
      >
        <Input autoFocus list="known-tags" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="e.g. webinar-dec" aria-label="Tag" maxLength={50} />
        <datalist id="known-tags">
          {knownTags.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        {knownTags.length ? (
          <div className="flex flex-wrap gap-1.5">
            {knownTags.slice(0, 12).map((t) => (
              <button key={t} type="button" onClick={() => setTag(t)} className={cn("rounded-md", tag === t && "ring-2 ring-brand")}>
                <Badge>{t}</Badge>
              </button>
            ))}
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={!tag.trim()}>
            {mode === "add" ? "Add tag" : "Remove tag"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

type Option = { value: string; label: string };

/** Picks a person (or an automation) for the selected contacts. */
function PickDialog({
  open,
  onOpenChange,
  title,
  description,
  options,
  empty,
  submitLabel,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: string;
  options: Option[];
  empty?: string;
  submitLabel: string;
  pending: boolean;
  onSubmit: (value: string) => void;
}) {
  const [value, setValue] = useState(options[0]?.value ?? "");
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} description={description}>
      {options.length ? (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(value);
          }}
        >
          <Select autoFocus aria-label={title} value={value} onChange={(e) => setValue(e.target.value)} className="w-full">
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {submitLabel}
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-sm text-muted">{empty}</p>
      )}
    </Dialog>
  );
}

/** A field "Update field" can change: Company, Source, or a contact custom field ("cf:<key>") with its type and choices. */
export type BulkField = { key: string; label: string; type: string; options: string[] };

/** The value box for a field's type; the server checks the value the same way as on a contact's page. */
function FieldValue({ field, value, onChange }: { field: BulkField; value: string; onChange: (v: string) => void }) {
  const label = `New ${field.label}`;
  switch (field.type) {
    case "select":
    case "radio":
      return (
        <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="w-full">
          <option value="">Pick one…</option>
          {field.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </Select>
      );
    case "multi_select": {
      const picked = value ? value.split("\n") : [];
      return (
        <fieldset aria-label={label} className="space-y-1.5">
          {field.options.map((o) => (
            <label key={o} className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={picked.includes(o)}
                onChange={(e) => onChange((e.target.checked ? [...picked, o] : picked.filter((p) => p !== o)).join("\n"))}
              />
              {o}
            </label>
          ))}
        </fieldset>
      );
    }
    case "checkbox":
      return (
        <Select aria-label={label} value={value || "yes"} onChange={(e) => onChange(e.target.value)} className="w-full">
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </Select>
      );
    case "textarea":
    case "list":
      return <Textarea aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} rows={3} placeholder={field.type === "list" ? "One entry per line" : undefined} />;
    case "date":
    case "time":
      return <Input aria-label={label} type={field.type} value={value} onChange={(e) => onChange(e.target.value)} />;
    case "datetime":
      return <Input aria-label={label} type="datetime-local" value={value} onChange={(e) => onChange(e.target.value)} />;
    case "number":
    case "monetary":
      return <Input aria-label={label} inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />;
    default:
      return <Input aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />;
  }
}

function FieldDialog({
  count,
  fields,
  pending,
  onClose,
  onSubmit,
}: {
  count: number;
  fields: BulkField[];
  pending: boolean;
  onClose: () => void;
  onSubmit: (field: string, value: string | null) => void;
}) {
  const [key, setKey] = useState(fields[0]?.key ?? "");
  const [value, setValue] = useState("");
  const [clear, setClear] = useState(false);
  const field = fields.find((f) => f.key === key);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Update a field on ${plural(count)}`}
      description="Sets the same value on every selected contact, or clears it. Contacts that already have it are left alone; “Contact changed” automations start for the rest."
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (field) onSubmit(field.key, clear ? null : field.type === "checkbox" ? value || "yes" : value);
        }}
      >
        <Select
          autoFocus
          aria-label="Field"
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
            setValue("");
          }}
          className="w-full"
        >
          {fields.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </Select>
        {field && !clear ? <FieldValue key={field.key} field={field} value={value} onChange={setValue} /> : null}
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} />
          Clear this field instead
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending || !field || (!clear && field.type !== "checkbox" && !value.trim())}>
            {clear ? "Clear field" : "Update"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Same as BULK_LIMIT in @asr/core (the server checks it). */
const BULK_MAX = 5000;
/** Same as REVIEW_BULK_LIMIT in @asr/core. */
const REVIEW_MAX = 200;
const REVIEW_CHANNEL_OPTIONS: Option[] = [
  { value: "whatsapp_qr", label: "WhatsApp (QR)" },
  { value: "email", label: "Email" },
  { value: "whatsapp", label: "WhatsApp API (only within 24 hours of their last message)" },
];
/** "Do not disturb": what to turn on or off ("on:email,whatsapp"). */
const DND_OPTIONS: Option[] = [
  { value: "on:email,whatsapp", label: "Turn on for email and WhatsApp" },
  { value: "on:email", label: "Turn on for email" },
  { value: "on:whatsapp", label: "Turn on for WhatsApp" },
  { value: "off:email,whatsapp", label: "Turn off for email and WhatsApp" },
  { value: "off:email", label: "Turn off for email" },
  { value: "off:whatsapp", label: "Turn off for WhatsApp" },
];
const plural = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "contact" : "contacts"}`;

/**
 * Contacts table with row selection and bulk actions (tag, untag, owner, update field, automation, pipeline, Do not disturb, delete). With every row on the
 * page ticked, "Select all matching" applies the action to every contact matching the filters (up to 5,000).
 */
export function ContactsTable({
  subAccountId,
  rows,
  knownTags,
  canDelete,
  canEdit,
  canMerge,
  total,
  query,
  people,
  workflows,
  stages = null,
  canAskReview = false,
  fields = [],
  exportHref,
  columns,
  sort = DEFAULT_CONTACT_SORT,
  canBroadcast = false,
}: {
  subAccountId: string;
  rows: ContactRow[];
  /** The columns after the name, in order ("Columns" picker). */
  columns: { key: string; label: string }[];
  knownTags: string[];
  canDelete: boolean;
  canEdit: boolean;
  /** Edit and Delete contacts: may merge 2–10 ticked contacts. */
  canMerge: boolean;
  /** Contacts matching the filters, on every page. */
  total: number;
  query: ContactQuery;
  people: Option[];
  /** Active automations people can add contacts to (empty without "Edit automations"). */
  workflows: Option[] | null;
  /** Pipeline stages to add contacts to as deals ("Pipeline · Stage"); null without "Add deals". */
  stages?: Option[] | null;
  /** Reputation is on and the person has "Send review requests". */
  canAskReview?: boolean;
  /** Fields "Update field" offers (shown to people who can edit contacts). */
  fields?: BulkField[];
  /** The filtered CSV export (used for "Export" with every matching contact selected). */
  exportHref?: string;
  /** The table's sort (a header click changes it; saved in a cookie). */
  sort?: ContactSort;
  /** May create broadcasts (admins, with Conversations on): "Send broadcast" to the ticked contacts. */
  canBroadcast?: boolean;
}) {
  const router = useRouter();
  // With the usual columns, a narrow table (an iPad held upright, with the menu open) leaves out "Added" and gives
  // the rest set widths, so it fits whatever is in it: long emails and tags are shortened. Columns someone picked
  // themselves all stay; the table scrolls.
  const usual = columns.length === DEFAULT_CONTACT_COLUMNS.length && columns.every((c, i) => c.key === DEFAULT_CONTACT_COLUMNS[i]);
  const NARROW: Record<string, string> = {
    added: "sm:@max-[54rem]:hidden",
    email: "sm:@max-[54rem]:w-[24%] sm:@max-[54rem]:px-3",
    phone: "sm:@max-[54rem]:w-36 sm:@max-[54rem]:px-3",
    tags: "sm:@max-[54rem]:w-[24%] sm:@max-[54rem]:px-3",
  };
  const narrow = (key: string) => (usual ? NARROW[key] : "");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [dialog, setDialog] = useState<"add" | "remove" | "delete" | "owner" | "enroll" | "merge" | "review" | "pipeline" | "dnd" | "field" | "broadcast" | null>(null);
  const [pending, startTransition] = useTransition();
  const ids = useMemo(() => rows.map((r) => r.id), [rows]);
  const allSelected = selected.size > 0 && ids.every((id) => selected.has(id));
  const count = allMatching ? total : selected.size;
  const target = (): BulkTarget => (allMatching ? { query } : { ids: [...selected] });
  const tooMany = total > BULK_MAX;

  const toggle = (id: string) => {
    setAllMatching(false);
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** A header click: saves the new sort for this account (a year, like Columns) and reloads from the first page. */
  function sortBy(key: ContactSortKey) {
    const next = nextContactSort(sort, key);
    document.cookie = `${contactSortCookie(subAccountId)}=${serializeContactSort(next)}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
    const url = new URL(window.location.href);
    startTransition(() => {
      if (url.searchParams.has("page")) {
        url.searchParams.delete("page");
        router.replace(`${url.pathname}${url.search}`);
      }
      router.refresh();
    });
  }

  const header = (key: string, label: string) => {
    if (!isSortableContactColumn(key)) return label;
    const on = sort.key === key;
    return (
      <button
        type="button"
        onClick={() => sortBy(key)}
        className={cn("inline-flex items-center gap-1 hover:text-ink", on && "text-ink")}
        title={on ? (sort.desc ? "Sorted high to low / newest first. Click to reverse." : "Sorted A to Z / oldest first. Click to reverse.") : `Sort by ${label}`}
      >
        {label}
        {on ? sort.desc ? <ArrowDown className="size-3.5" /> : <ArrowUp className="size-3.5" /> : null}
      </button>
    );
  };
  const ariaSort = (key: string) => (sort.key === key ? (sort.desc ? "descending" : "ascending") : undefined);

  function run(action: () => Promise<{ error?: string; message?: string } | undefined>) {
    startTransition(async () => {
      const r = await action();
      if (r?.error) {
        toast.error(r.error);
        return;
      }
      if (r?.message) toast.success(r.message);
      setDialog(null);
      setSelected(new Set());
      setAllMatching(false);
      router.refresh();
    });
  }

  return (
    <>
      {count > 0 ? (
        <div className="sticky top-14 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-brand/30 bg-surface px-3 py-2 shadow-sm lg:top-2">
          <span className="mr-2 text-sm font-medium text-ink">{count.toLocaleString("en-IN")} selected</span>
          <Button size="sm" variant="secondary" onClick={() => setDialog("add")} disabled={pending}>
            <Tag /> Add tag
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setDialog("remove")} disabled={pending}>
            <Tag /> Remove tag
          </Button>
          {canEdit ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog("owner")} disabled={pending}>
              <UserRound /> Assign owner
            </Button>
          ) : null}
          {canEdit && fields.length ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog("field")} disabled={pending}>
              <PenLine /> Update field
            </Button>
          ) : null}
          {workflows ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog("enroll")} disabled={pending}>
              <Workflow /> Add to automation
            </Button>
          ) : null}
          {stages ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog("pipeline")} disabled={pending}>
              <Kanban /> Add to pipeline
            </Button>
          ) : null}
          {canEdit ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog("dnd")} disabled={pending}>
              <BellOff /> Do not disturb
            </Button>
          ) : null}
          {canBroadcast ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog("broadcast")} disabled={pending}>
              <Megaphone /> Send broadcast
            </Button>
          ) : null}
          {canAskReview ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog("review")} disabled={pending}>
              <Star /> Ask for a review
            </Button>
          ) : null}
          {canMerge && !allMatching && count >= 2 && count <= 10 ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog("merge")} disabled={pending}>
              <Merge /> Merge
            </Button>
          ) : null}
          {allMatching && exportHref ? (
            <a href={exportHref} download className={buttonClass("secondary", "sm")}>
              <Download /> Export
            </a>
          ) : (
            // A form POST so thousands of ticked ids fit; the CSV downloads and the page stays put.
            <form method="post" action={`/s/${subAccountId}/contacts/export`}>
              <input type="hidden" name="ids" value={[...selected].join(",")} />
              <Button size="sm" variant="secondary" type="submit" disabled={pending}>
                <Download /> Export
              </Button>
            </form>
          )}
          {canDelete ? (
            <Button size="sm" variant="danger" onClick={() => setDialog("delete")} disabled={pending}>
              <Trash2 /> Delete
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setSelected(new Set());
              setAllMatching(false);
            }}
            className="ml-auto"
          >
            <X /> Clear
          </Button>
          {allSelected && total > rows.length ? (
            <p className="w-full text-xs text-muted">
              {allMatching ? (
                <>
                  All {plural(total)} matching the filters are selected.{" "}
                  <button type="button" className="font-medium text-brand hover:underline" onClick={() => setAllMatching(false)}>
                    Only this page
                  </button>
                </>
              ) : tooMany ? (
                <>All {rows.length} on this page are selected. Narrow the filters to act on all {total.toLocaleString("en-IN")} at once (up to 5,000).</>
              ) : (
                <>
                  All {rows.length} on this page are selected.{" "}
                  <button type="button" className="font-medium text-brand hover:underline" onClick={() => setAllMatching(true)}>
                    Select all {plural(total)} matching
                  </button>
                </>
              )}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className={cn(table.wrap, "@container scroll-cue")}>
        <table className={cn(table.table, table.stack, usual && "sm:@max-[54rem]:table-fixed")}>
          <thead className={table.head}>
            <tr>
              <th className="w-10 pl-4">
                <input
                  type="checkbox"
                  aria-label="Select all on this page"
                  checked={allSelected}
                  onChange={() => {
                    setAllMatching(false);
                    setSelected(allSelected ? new Set() : new Set(ids));
                  }}
                  className="size-4 accent-[var(--brand)]"
                />
              </th>
              <th className={table.th} aria-sort={ariaSort("name")}>
                {header("name", "Name")}
              </th>
              {columns.map((col) => (
                <th key={col.key} className={cn(table.th, "whitespace-nowrap", narrow(col.key))} aria-sort={ariaSort(col.key)}>
                  {header(col.key, col.label)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id} className={cn(table.row, selected.has(c.id) && "bg-brand-soft/60")}>
                <td className="w-10 pl-4" data-pick="">
                  <input
                    type="checkbox"
                    aria-label={`Select ${c.name}`}
                    checked={selected.has(c.id)}
                    onChange={() => toggle(c.id)}
                    className="size-4 accent-[var(--brand)]"
                  />
                </td>
                <td className={cn(table.td, usual && "sm:@max-[54rem]:pr-2 sm:@max-[54rem]:wrap-anywhere")} data-main="">
                  <div className="flex items-center gap-3">
                    <Avatar name={c.name} />
                    <div className="min-w-0">
                      <Link href={`/s/${subAccountId}/contacts/${c.id}`} className="font-medium text-ink hover:underline">
                        {c.name}
                      </Link>
                      <p className="truncate text-xs text-muted">{c.subtitle}</p>
                    </div>
                  </div>
                </td>
                {columns.map((col) => {
                  const v = c.cells[col.key];
                  return Array.isArray(v) ? (
                    <td key={col.key} className={cn(table.td, "max-w-52", narrow(col.key))} data-label={col.label}>
                      {v.length ? (
                        <div className="inline-flex max-w-full flex-wrap gap-1">
                          {v.slice(0, 3).map((tag) => (
                            <Badge key={tag} className="max-w-full">
                              <span className="truncate" title={tag}>{tag}</span>
                            </Badge>
                          ))}
                          {v.length > 3 ? <Badge>+{v.length - 3}</Badge> : null}
                        </div>
                      ) : null}
                    </td>
                  ) : (
                    <td key={col.key} className={cn(table.td, "max-w-64 truncate text-muted", narrow(col.key))} title={v && v.length > 18 ? v : undefined} data-label={col.label}>
                      {v}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {dialog === "add" || dialog === "remove" ? (
        <TagDialog
          mode={dialog}
          open
          count={count}
          onOpenChange={(o) => !o && setDialog(null)}
          knownTags={knownTags}
          onSubmit={(tag) => run(() => bulkTagAction(subAccountId, target(), tag, dialog))}
        />
      ) : null}
      <Dialog
        open={dialog === "delete"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={`Delete ${plural(count)}?`}
        description="Their notes and deals are deleted too. This can't be undone."
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setDialog(null)}>
            Cancel
          </Button>
          <Button variant="danger" disabled={pending} onClick={() => run(() => bulkDeleteAction(subAccountId, target()))}>
            <Trash2 /> Delete
          </Button>
        </div>
      </Dialog>
      <Dialog
        open={dialog === "broadcast"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={`Send a broadcast to ${plural(count)}?`}
        description="This makes a draft broadcast that goes only to these contacts. Next, write the email (or pick a WhatsApp template) and send it now or schedule it. Contacts who unsubscribed or turned on Do not disturb are left out."
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setDialog(null)}>
            Cancel
          </Button>
          <Button disabled={pending} onClick={() => run(() => bulkBroadcastAction(subAccountId, target()))}>
            <Megaphone /> Write the message
          </Button>
        </div>
      </Dialog>
      {dialog === "owner" ? (
        <PickDialog
          open
          onOpenChange={(o) => !o && setDialog(null)}
          title={`Assign an owner to ${plural(count)}`}
          options={[...people, { value: "", label: "No owner (clear it)" }]}
          submitLabel="Assign"
          pending={pending}
          onSubmit={(userId) => run(() => bulkOwnerAction(subAccountId, target(), userId || null))}
        />
      ) : null}
      <Dialog open={dialog === "merge"} onOpenChange={(o) => !o && setDialog(null)} title={`Merge ${count} contacts`} description="Pick the contact to keep. The others are merged into it." wide>
        {dialog === "merge" ? (
          <MergePicker
            subAccountId={subAccountId}
            candidates={rows.filter((r) => selected.has(r.id)).map((r) => ({ id: r.id, name: r.name, email: r.email, phone: r.phone, source: null, tags: r.tags, added: r.added }))}
            onDone={() => {
              setDialog(null);
              setSelected(new Set());
            }}
          />
        ) : null}
      </Dialog>
      {dialog === "review" ? (
        <PickDialog
          open
          onOpenChange={(o) => !o && setDialog(null)}
          title={`Ask ${plural(count)} for a review`}
          description={`Sends your Reputation message with each contact's private rating link, straight away (up to ${REVIEW_MAX} at a time). Contacts asked in the last week, or with no address on that channel, are skipped.`}
          options={REVIEW_CHANNEL_OPTIONS}
          submitLabel="Send requests"
          pending={pending}
          onSubmit={(channel) => run(() => bulkReviewRequestAction(subAccountId, target(), channel as "email"))}
        />
      ) : null}
      {dialog === "pipeline" && stages ? (
        <PickDialog
          open
          onOpenChange={(o) => !o && setDialog(null)}
          title={`Add ${plural(count)} to a pipeline`}
          description="Each contact gets a new open deal in the stage, named after them, with their owner. Contacts that already have an open deal in that pipeline are skipped."
          options={stages}
          empty="There are no pipelines yet. Add one under Opportunities first."
          submitLabel="Add deals"
          pending={pending}
          onSubmit={(stageId) => run(() => bulkPipelineAction(subAccountId, target(), stageId))}
        />
      ) : null}
      {dialog === "field" ? (
        <FieldDialog
          count={count}
          fields={fields}
          pending={pending}
          onClose={() => setDialog(null)}
          onSubmit={(field, value) => run(() => bulkFieldAction(subAccountId, target(), field, value))}
        />
      ) : null}
      {dialog === "dnd" ? (
        <PickDialog
          open
          onOpenChange={(o) => !o && setDialog(null)}
          title={`Do not disturb for ${plural(count)}`}
          description="While it's on, nothing is sent to them on that channel: messages, automations and broadcasts alike. Each change is noted on the contact."
          options={DND_OPTIONS}
          submitLabel="Save"
          pending={pending}
          onSubmit={(v) => {
            const [mode, list] = v.split(":");
            run(() => bulkDndAction(subAccountId, target(), (list ?? "").split(",") as ("email" | "whatsapp")[], mode === "on"));
          }}
        />
      ) : null}
      {dialog === "enroll" && workflows ? (
        <PickDialog
          open
          onOpenChange={(o) => !o && setDialog(null)}
          title={`Add ${plural(count)} to an automation`}
          description="Each contact starts at the automation's first step. Contacts already in it are skipped."
          options={workflows}
          empty="No automations are on. Turn one on under Automations first."
          submitLabel="Add to automation"
          pending={pending}
          onSubmit={(workflowId) => run(() => bulkEnrollAction(subAccountId, target(), workflowId))}
        />
      ) : null}
    </>
  );
}
