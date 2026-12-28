/** How a client's connected domain is doing (domains.status), as shown wherever domains are listed. */
export const DOMAIN_STATUS: Record<string, { label: string; tone: "success" | "warning" | "danger" }> = {
  active: { label: "Connected", tone: "success" },
  issuing_ssl: { label: "Issuing SSL certificate", tone: "warning" },
  pending: { label: "Waiting for DNS", tone: "warning" },
  error: { label: "Problem", tone: "danger" },
};

export const domainStatus = (status: string) => DOMAIN_STATUS[status] ?? DOMAIN_STATUS.pending!;

/** When a certificate is tried again by itself (rounded, in words that need no time zone). */
export function retryText(next: Date | null, now = Date.now()): string {
  const minutes = next ? Math.ceil((next.getTime() - now) / 60_000) : 0;
  if (minutes <= 1) return "Tried again automatically in about a minute.";
  return minutes < 90 ? `Tried again automatically in about ${minutes} minutes.` : `Tried again automatically in about ${Math.round(minutes / 60)} hours.`;
}
