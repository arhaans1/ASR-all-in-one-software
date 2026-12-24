/** The badge on the agency's own tasks: "ASR Media Pro" → "ASR Team", "Northwind" → "Northwind Team", a long name → "Team". */
export function teamLabel(agencyName: string | null | undefined): string {
  const name = (agencyName ?? "").trim();
  const first = name.split(/\s+/)[0] ?? "";
  if (/^[A-Z0-9&]{2,6}$/.test(first)) return `${first} Team`;
  if (!name || name.length > 12) return "Team";
  return /\bteam$/i.test(name) ? name : `${name} Team`;
}
