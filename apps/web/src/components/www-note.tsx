import { wwwCompanion } from "@asr/core";

/** Under a root domain's DNS records: its www. address is set up along with it (packages/core/src/vercel-domains.ts). */
export function WwwNote({ hostname }: { hostname: string }) {
  const www = wwwCompanion(hostname);
  if (!www) return null;
  return (
    <p className="mt-2 text-xs text-muted">
      {www} is handled automatically: it opens {hostname} once www points to {hostname} or cname.vercel-dns.com. Most registrars already do this; if yours has no www record, add a CNAME named www with the value cname.vercel-dns.com.
    </p>
  );
}
