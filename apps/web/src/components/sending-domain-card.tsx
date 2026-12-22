import type { SesDnsRecord } from "@asr/core";
import type { ReactNode } from "react";
import { CopyText } from "@/components/copy-text";
import { Badge } from "@/components/ui";

const STATUS = { verified: ["success", "Verified"], pending: ["warning", "Waiting for DNS"], failed: ["danger", "Failed"] } as const;

type Reply = { domain: string; status: string; error: string | null; dnsRecords: SesDnsRecord[] };
type Domain = { domain: string; status: string; mailFromStatus: string | null; lastError: string | null; records: SesDnsRecord[]; reply?: Reply | null };

function RecordsTable({ records }: { records: SesDnsRecord[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-muted">
          <tr>
            <th className="py-1 pr-3 font-medium">For</th>
            <th className="py-1 pr-3 font-medium">Type</th>
            <th className="py-1 pr-3 font-medium">Name / host</th>
            <th className="py-1 pr-3 font-medium">Priority</th>
            <th className="py-1 font-medium">Value</th>
          </tr>
        </thead>
        <tbody>
          {records.map((r, i) => (
            <tr key={i} className="border-t border-line align-top">
              <td className="py-2 pr-3 whitespace-nowrap">
                {r.purpose}
                {r.required ? null : <span className="block text-xs text-muted">recommended</span>}
              </td>
              <td className="py-2 pr-3">{r.type}</td>
              <td className="py-2 pr-3">
                <CopyText text={r.name} />
              </td>
              <td className="py-2 pr-3 whitespace-nowrap">{r.priority != null ? <CopyText text={String(r.priority)} /> : <span className="text-muted">—</span>}</td>
              <td className="py-2">
                <CopyText text={r.value} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * One sending domain: its status, actions and (until it's fully set up) the DNS records to add, plus replies at
 * reply.<domain> (replyAction turns them on or off; shown when replies can be set up or already are).
 */
export function SendingDomainCard({ d, actions, badges, replyAction }: { d: Domain; actions: ReactNode; badges?: ReactNode; replyAction?: ReactNode }) {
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
        <div className="mt-3">
          <RecordsTable records={d.records} />
          <p className="mt-2 text-xs text-muted">
            Only the DKIM records are needed to verify; MAIL FROM and DMARC improve delivery. SPF goes on bounce.{d.domain}, so your domain&apos;s own SPF record doesn&apos;t change. Some DNS providers add your domain to the name automatically: then enter only the part before .{d.domain}. If you already have a DMARC record, keep it and don&apos;t add a second one.
          </p>
        </div>
      ) : null}
      {replyAction || d.reply ? (
        <div className="mt-4 border-t border-line pt-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium text-ink">Replies</span>
              {d.reply ? (
                <>
                  <span>{d.reply.domain}</span>
                  <Badge tone={(STATUS[d.reply.status as keyof typeof STATUS] ?? STATUS.pending)[0]}>{(STATUS[d.reply.status as keyof typeof STATUS] ?? STATUS.pending)[1]}</Badge>
                </>
              ) : (
                <span className="text-muted">Replies come back to the platform&apos;s reply address. Turn this on to receive them at reply.{d.domain}.</span>
              )}
            </div>
            {replyAction ? <div className="flex flex-wrap gap-2">{replyAction}</div> : null}
          </div>
          {d.reply?.error ? <p className="mt-2 text-sm text-danger">{d.reply.error}</p> : null}
          {d.reply && d.reply.status !== "verified" ? (
            <div className="mt-3">
              <RecordsTable records={d.reply.dnsRecords} />
              <p className="mt-2 text-xs text-muted">
                These go on reply.{d.domain} only, so your domain&apos;s own email (its MX records) doesn&apos;t change. Once they&apos;re verified, replies to emails sent from {d.domain} come back to an address on reply.{d.domain} and into Conversations.
              </p>
            </div>
          ) : d.reply?.status === "verified" ? (
            <p className="mt-1 text-xs text-muted">Replies to emails sent from {d.domain} come back to reply.{d.domain} and into Conversations.</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
