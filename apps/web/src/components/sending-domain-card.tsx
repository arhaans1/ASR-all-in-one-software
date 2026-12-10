import type { SesDnsRecord } from "@asr/core";
import type { ReactNode } from "react";
import { CopyText } from "@/components/copy-text";
import { Badge } from "@/components/ui";

const STATUS = { verified: ["success", "Verified"], pending: ["warning", "Waiting for DNS"], failed: ["danger", "Failed"] } as const;

type Domain = { domain: string; status: string; mailFromStatus: string | null; lastError: string | null; records: SesDnsRecord[] };

/** One sending domain: its status, actions and (until it's fully set up) the DNS records to add. */
export function SendingDomainCard({ d, actions, badges }: { d: Domain; actions: ReactNode; badges?: ReactNode }) {
  const [tone, label] = STATUS[d.status as keyof typeof STATUS] ?? STATUS.pending;
  return (
    <div className="rounded-lg border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-ink">{d.domain}</span>
          <Badge tone={tone}>{label}</Badge>
          {d.mailFromStatus === "SUCCESS" ? <Badge tone="success">MAIL FROM ready</Badge> : null}
          {badges}
        </div>
        <div className="flex flex-wrap gap-2">{actions}</div>
      </div>
      {d.lastError ? <p className="mt-2 text-sm text-danger">{d.lastError}</p> : null}
      {d.status !== "verified" || d.mailFromStatus !== "SUCCESS" ? (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted">
              <tr>
                <th className="py-1 pr-3 font-medium">For</th>
                <th className="py-1 pr-3 font-medium">Type</th>
                <th className="py-1 pr-3 font-medium">Name / host</th>
                <th className="py-1 font-medium">Value</th>
              </tr>
            </thead>
            <tbody>
              {d.records.map((r, i) => (
                <tr key={i} className="border-t border-line align-top">
                  <td className="py-2 pr-3 whitespace-nowrap">
                    {r.purpose}
                    {r.required ? null : <span className="block text-xs text-muted">recommended</span>}
                  </td>
                  <td className="py-2 pr-3">{r.type}</td>
                  <td className="py-2 pr-3">
                    <CopyText text={r.name} />
                  </td>
                  <td className="py-2">
                    <CopyText text={r.value} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-muted">
            Only the DKIM records are needed to verify; MAIL FROM and DMARC improve delivery. SPF goes on bounce.{d.domain}, so your domain&apos;s own SPF record doesn&apos;t change. Some DNS providers add your domain to the name automatically: then enter only the part before .{d.domain}. If you already have a DMARC record, keep it and don&apos;t add a second one.
          </p>
        </div>
      ) : null}
    </div>
  );
}
