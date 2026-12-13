import "server-only";
import {
  APPOINTMENT_STATUS_LABELS,
  appointmentsCsvRows,
  canExportDeals,
  dealTable,
  exportContacts,
  exportContactsByIds,
  exportObjectRecords,
  exportOpportunities,
  exportSubmissions,
  getForm,
  getSmartList,
  listCustomFields,
  listRangeBounds,
  parseListParams,
  parseTransactionFilter,
  PROVIDER_KEYS,
  searchAppointments,
  submissionsCsvRows,
  toCsv,
  TRANSACTION_STATUSES,
  TRANSACTION_TYPES,
  transactionsCsvRows,
  UserFacingError,
  type AppointmentSearchRow,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { contactsCsvTable, objectRecordsCsvTable } from "@/lib/csv-tables";
import { requireModuleAccess } from "./access";
import type { McpCtx, ToolFn } from "./context";

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const KINDS = ["contacts", "deals", "form_submissions", "object_records", "transactions", "appointments"] as const;
type Kind = (typeof KINDS)[number];
type Cell = string | number | null | undefined;

/** The module each download needs, as on its page in the app. */
const MODULE: Record<Kind, string> = {
  contacts: "contacts",
  deals: "opportunities",
  form_submissions: "funnels",
  object_records: "contacts",
  transactions: "payments",
  appointments: "calendars",
};

const APPOINTMENTS_MAX = 20_000;
const slugOf = (s: string, fallback: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || fallback;

/**
 * "Export CSV" parity (docs/MCP-TOOLS.md "Exports"): the same files the app's Export buttons download, built by the same
 * code, read as the person (RLS). Big exports come back in slices of rows (`offset` / `limit`), each with the header.
 */
export function exportTools(tool: ToolFn, ctx: McpCtx) {
  tool(
    "export_csv",
    "The CSV file an \"Export CSV\" button in the app downloads, with the same columns: contacts (every custom field as a column; the filtered list, a tag, a smart list or ticked contact_ids), deals (pipeline_id, status), form_submissions (form_id, every answer as a column), object_records (object_id), transactions (q, from, to, type, status, product_id, gateway) or appointments (range, from, to, calendar_ids, status, q). " +
      "Returns csv text (header row first) and a filename; a big export comes in slices: call again with offset = next_offset until it is null (every slice repeats the header). " +
      "Contacts and deals need the \"Export contacts\" permission (each row carries email and phone). Days and times are in the account's time zone. Read-only.",
    {
      sub_account_id: z.uuid().optional().describe("Client account id (from list_workspaces)"),
      kind: z.enum(KINDS),
      // contacts
      query: z.string().max(200).optional().describe("contacts: search name, email, phone or company"),
      tag: z.string().trim().min(1).max(50).optional().describe("contacts: only contacts with this tag"),
      smart_list_id: z.uuid().optional().describe("contacts: the contacts in this smart list (list_smart_lists); with tag / query, all must match"),
      contact_ids: z.array(z.uuid()).min(1).max(5000).optional().describe("contacts: exactly these contacts (up to 5,000), instead of the filters"),
      // deals
      pipeline_id: z.uuid().optional().describe("deals: one pipeline (else all)"),
      deal_status: z.enum(["open", "won", "lost", "abandoned"]).optional().describe("deals: one status (else all)"),
      // form submissions / object records
      form_id: z.uuid().optional().describe("form_submissions: the form (list_forms)"),
      object_id: z.uuid().optional().describe("object_records: the custom object (list_custom_objects)"),
      // transactions / appointments
      q: z.string().max(200).optional().describe("transactions: buyer name, email or phone, product, payment / refund id; appointments: contact name, email or phone"),
      from: ymd.optional().describe("transactions / appointments: first day, in the account's time zone"),
      to: ymd.optional().describe("transactions / appointments: last day (included)"),
      type: z.enum(Object.keys(TRANSACTION_TYPES) as [string, ...string[]]).optional().describe("transactions: payment, refund, ..."),
      status: z.string().max(200).optional().describe("transactions: one status; appointments: statuses, comma-separated"),
      product_id: z.uuid().optional().describe("transactions: one product"),
      gateway: z.enum(PROVIDER_KEYS as unknown as [string, ...string[]]).optional().describe("transactions: one payment gateway"),
      range: z.enum(["upcoming", "past", "custom", "all"]).optional().describe("appointments: which ones (default upcoming; custom uses from / to)"),
      calendar_ids: z.array(z.uuid()).max(50).optional().describe("appointments: only these calendars"),
      // paging
      offset: z.number().int().min(0).default(0).describe("Rows to skip (from next_offset)"),
      limit: z.number().int().min(1).max(5000).default(500).describe("Rows in this slice (up to 5,000)"),
    },
    async (args) => {
      const a = await ctx.account(args.sub_account_id);
      const sub = a.scope.subAccountId;
      const kind = args.kind as Kind;
      requireModuleAccess(a, MODULE[kind]);
      const tz = a.subAccount.timezone || "Asia/Kolkata";
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
      const account = slugOf(a.subAccount.name, "account");

      const { table, filename } = await ctx.as(async (tx): Promise<{ table: Cell[][]; filename: string }> => {
        switch (kind) {
          case "contacts":
            return { table: await contactsTable(tx, sub, args, tz), filename: `${account}-contacts-${day}.csv` };
          case "deals": {
            await mustExport(tx, sub);
            const rows = await exportOpportunities(tx, sub, { pipelineId: args.pipeline_id ?? null, status: args.deal_status ?? null });
            return { table: dealTable(rows, await listCustomFields(tx, sub, "opportunity"), tz), filename: `${account}-deals-${day}.csv` };
          }
          case "form_submissions": {
            if (!args.form_id) throw new UserFacingError("Pass form_id (list_forms shows them).");
            const form = await getForm(tx, sub, args.form_id);
            if (!form) throw new UserFacingError("No form with that id.");
            const rows = submissionsCsvRows(await exportSubmissions(tx, sub, args.form_id), tz, (id) => `${ctx.origin}/s/${sub}/contacts/${id}`);
            return { table: rows, filename: `${slugOf(form.name, "form")}-submissions-${day}.csv` };
          }
          case "object_records": {
            if (!args.object_id) throw new UserFacingError("Pass object_id (list_custom_objects shows them).");
            const data = await exportObjectRecords(tx, sub, args.object_id).catch(() => null);
            if (!data) throw new UserFacingError("No custom object with that id.");
            return { table: objectRecordsCsvTable(data, tz), filename: `${slugOf(data.object.pluralName, "records")}-${day}.csv` };
          }
          case "transactions": {
            const filter = parseTransactionFilter({ q: args.q, from: args.from, to: args.to, type: args.type, status: args.status, product: args.product_id, gateway: args.gateway });
            if (args.status && !filter.status) throw new UserFacingError(`status is one of: ${Object.keys(TRANSACTION_STATUSES).join(", ")}.`);
            return { table: await transactionsCsvRows(tx, sub, filter, tz), filename: `transactions-${day}.csv` };
          }
          case "appointments":
            return { table: await appointmentsTable(tx, sub, args, tz), filename: `${account}-appointments-${day}.csv` };
        }
      });

      const [header, ...body] = table;
      const slice = body.slice(args.offset, args.offset + args.limit);
      const next = args.offset + slice.length;
      return {
        filename,
        total_rows: body.length,
        offset: args.offset,
        returned: slice.length,
        next_offset: next < body.length ? next : null,
        csv: toCsv([header ?? [], ...slice]),
      };
    },
    { readOnly: true },
  );
}

/** "Export contacts" (contacts.export): every contact or deal row carries the contact's email and phone. */
async function mustExport(tx: UserTx, sub: string) {
  if (!(await canExportDeals(tx, sub))) throw new UserFacingError("You don't have permission to export contacts and deals (\"Export contacts\").");
}

async function contactsTable(
  tx: UserTx,
  sub: string,
  args: { query?: string; tag?: string; smart_list_id?: string; contact_ids?: string[] },
  tz: string,
) {
  await mustExport(tx, sub);
  if (args.contact_ids && (args.query || args.tag || args.smart_list_id)) throw new UserFacingError("Pass either contact_ids or filters (query, tag, smart_list_id), not both.");
  let rows;
  if (args.contact_ids) rows = await exportContactsByIds(tx, sub, args.contact_ids);
  else {
    const list = args.smart_list_id ? await getSmartList(tx, sub, args.smart_list_id) : null;
    if (args.smart_list_id && !list) throw new UserFacingError("No smart list with that id (list_smart_lists shows them).");
    const q = args.query?.trim() || list?.filter.q;
    rows = await exportContacts(tx, sub, { ...(list?.filter ?? {}), ...(q ? { q } : {}), ...(args.tag ? { tag: args.tag } : {}) });
  }
  return contactsCsvTable(rows, await listCustomFields(tx, sub), tz);
}

async function appointmentsTable(
  tx: UserTx,
  sub: string,
  args: { range?: string; from?: string; to?: string; calendar_ids?: string[]; status?: string; q?: string },
  tz: string,
) {
  const statuses = (args.status ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const bad = statuses.filter((s) => !(s in APPOINTMENT_STATUS_LABELS));
  if (bad.length) throw new UserFacingError(`Unknown appointment status ${bad.join(", ")}; use: ${Object.keys(APPOINTMENT_STATUS_LABELS).join(", ")}.`);
  const range = args.range ?? (args.from || args.to ? "custom" : "upcoming");
  const p = parseListParams({ range, from: args.from ?? "", to: args.to ?? "", cal: (args.calendar_ids ?? []).join(","), status: statuses.join(","), q: args.q ?? "" });
  const all: AppointmentSearchRow[] = [];
  while (all.length < APPOINTMENTS_MAX) {
    const { rows } = await searchAppointments(tx, sub, { ...listRangeBounds(p, tz), calendarIds: p.calendarIds, user: p.user, statuses: p.statuses, q: p.q, sort: p.sort, dir: p.dir, limit: 2000, offset: all.length });
    all.push(...rows);
    if (rows.length < 2000) break;
  }
  return appointmentsCsvRows(all, tz);
}
