/** How a client's connected domain is doing (domains.status), as shown wherever domains are listed. */
export const DOMAIN_STATUS: Record<string, { label: string; tone: "success" | "warning" | "danger" }> = {
  active: { label: "Connected", tone: "success" },
  issuing_ssl: { label: "Issuing SSL certificate", tone: "warning" },
  pending: { label: "Waiting for DNS", tone: "warning" },
  error: { label: "Problem", tone: "danger" },
};

export const domainStatus = (status: string) => DOMAIN_STATUS[status] ?? DOMAIN_STATUS.pending!;
