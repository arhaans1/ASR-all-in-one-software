import { addDays, ymdInZone } from "./availability";

// Browser-safe (the automation builder imports the lists).

/** What a "Formatter" step does to its input (GHL's text / number / date formatters). */
export const FORMATTER_ACTIONS = {
  upper: "Text: UPPER CASE",
  lower: "Text: lower case",
  title: "Text: Capitalise Each Word",
  trim: "Text: remove extra spaces",
  first_word: "Text: first word",
  replace: "Text: find and replace",
  truncate: "Text: first N characters",
  number_format: "Number: with commas (1,23,456.78)",
  currency: "Number: as money (₹1,999.00)",
  round: "Number: round",
  date_format: "Date: format",
  date_add: "Date: add or take away days, weeks, months",
} as const;
export type FormatterAction = keyof typeof FORMATTER_ACTIONS;

/** How "Date: format" writes a date (4 Dec 2026 …). */
export const DATE_FORMATS = {
  "d MMM yyyy": "4 Dec 2026",
  "d MMMM yyyy": "4 December 2026",
  "dd/MM/yyyy": "04/12/2026",
  "MM/dd/yyyy": "12/04/2026",
  "yyyy-MM-dd": "2026-12-04",
  EEEE: "Friday",
  "EEEE, d MMMM": "Friday, 4 December",
} as const;
export type DateFormat = keyof typeof DATE_FORMATS;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const toNumber = (v: string) => Number(v.replace(/[,\s₹$]/g, ""));

/**
 * A date the way people and the app write it, as YYYY-MM-DD: "2026-12-04", "04/12/2026" or "4-12-2026" (day first, as
 * in India), "4 Dec 2026", or a date and time ("2026-12-04T10:30:00Z", taken in the account's time zone).
 */
export function parseDate(input: string, timeZone: string): string | null {
  const s = input.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return validYmd(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return validYmd(+m[3]!, +m[2]!, +m[1]!);
  m = /^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/.exec(s);
  if (m) {
    const month = MONTHS.findIndex((x) => x.toLowerCase().startsWith(m![2]!.toLowerCase().slice(0, 3)));
    return month < 0 ? null : validYmd(+m[3]!, month + 1, +m[1]!);
  }
  if (!/\d{4}/.test(s)) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  try {
    return ymdInZone(new Date(t), timeZone);
  } catch {
    return ymdInZone(new Date(t), "Asia/Kolkata"); // not a time zone the runtime knows
  }
}

function validYmd(y: number, mo: number, d: number): string | null {
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

export function formatYmd(ymd: string, format: string): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
  const dd = String(d).padStart(2, "0");
  const mm = String(m).padStart(2, "0");
  switch (format as DateFormat) {
    case "d MMMM yyyy":
      return `${d} ${MONTHS[m - 1]} ${y}`;
    case "dd/MM/yyyy":
      return `${dd}/${mm}/${y}`;
    case "MM/dd/yyyy":
      return `${mm}/${dd}/${y}`;
    case "yyyy-MM-dd":
      return ymd;
    case "EEEE":
      return weekday;
    case "EEEE, d MMMM":
      return `${weekday}, ${d} ${MONTHS[m - 1]}`;
    default:
      return `${d} ${MONTHS[m - 1]!.slice(0, 3)} ${y}`;
  }
}

function addMonths(ymd: string, months: number): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last)); // 31 Jan + 1 month = 28 / 29 Feb
  return first.toISOString().slice(0, 10);
}

const decimals = (option: string, fallback: number) => {
  const n = Number(option.trim());
  return option.trim() && Number.isInteger(n) && n >= 0 && n <= 6 ? n : fallback;
};

/**
 * The "Formatter" step: `input` (merge fields already filled) turned by `action`. `option` / `option2`: find / replace
 * with, the number of characters, decimals, the currency, the date format, or the amount and unit to add.
 */
export function formatValue(action: FormatterAction, input: string, option: string, option2: string, timeZone = "Asia/Kolkata"): { value: string } | { error: string } {
  const text = input;
  switch (action) {
    case "upper":
      return { value: text.toLocaleUpperCase("en-IN") };
    case "lower":
      return { value: text.toLocaleLowerCase("en-IN") };
    case "title":
      return { value: text.toLocaleLowerCase("en-IN").replace(/(^|[\s\-('"])(\p{L})/gu, (_, a: string, b: string) => a + b.toLocaleUpperCase("en-IN")) };
    case "trim":
      return { value: text.replace(/\s+/g, " ").trim() };
    case "first_word":
      return { value: text.trim().split(/\s+/)[0] ?? "" };
    case "replace":
      return option ? { value: text.split(option).join(option2) } : { error: "say what to find" };
    case "truncate": {
      const n = Number(option.trim());
      if (!Number.isInteger(n) || n < 1) return { error: "say how many characters to keep" };
      return { value: Array.from(text).slice(0, n).join("") };
    }
    case "number_format":
    case "currency":
    case "round": {
      const n = toNumber(text.trim());
      if (!text.trim() || !Number.isFinite(n)) return { error: `“${text.trim().slice(0, 40)}” isn't a number` };
      if (action === "round") {
        const d = decimals(option, 0);
        return { value: String(Math.round(n * 10 ** d) / 10 ** d) };
      }
      if (action === "currency") {
        const code = (option.trim() || "INR").toUpperCase();
        try {
          return { value: new Intl.NumberFormat("en-IN", { style: "currency", currency: code }).format(n) };
        } catch {
          return { error: `“${code}” isn't a currency code` };
        }
      }
      const d = decimals(option, 0);
      return { value: new Intl.NumberFormat("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d }).format(n) };
    }
    case "date_format":
    case "date_add": {
      const ymd = parseDate(text, timeZone);
      if (!ymd) return { error: `“${text.trim().slice(0, 40)}” isn't a date` };
      if (action === "date_format") return { value: formatYmd(ymd, option || "d MMM yyyy") };
      const amount = Number(option.trim());
      if (!option.trim() || !Number.isInteger(amount) || Math.abs(amount) > 3660) return { error: "say how many to add (a whole number; negative takes away)" };
      const out = option2 === "months" ? addMonths(ymd, amount) : addDays(ymd, option2 === "weeks" ? amount * 7 : amount);
      return { value: out };
    }
  }
}
