"use client";

import type { ContactPeek } from "@asr/core";
import { shortPage, type TouchSummary } from "@asr/core/tracking-fields";
import { ExternalLink, Loader2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, buttonClass, formatMoney } from "@/components/ui";
import { Sheet } from "@/components/ui/overlay";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";
import { contactPeekAction } from "./actions";

const DATE: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">{title}</h3>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-2 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </div>
  );
}

function Touch({ label, t }: { label: string; t: TouchSummary }) {
  return (
    <div className="rounded-lg bg-surface-muted p-3">
      <p className="text-xs font-medium text-muted">{label}</p>
      <dl className="mt-1 space-y-1">
        <Row label="Source">{t.channel}</Row>
        {t.campaign ? <Row label="Campaign">{t.campaign}</Row> : null}
        {t.adset ? <Row label="Ad set">{t.adset}</Row> : null}
        {t.adName ? <Row label="Ad">{t.adName}</Row> : null}
        {t.placement ? <Row label="Placement">{t.placement}</Row> : null}
        {t.page ? <Row label={label.startsWith("First") ? "Landing page" : "Last page"}>{shortPage(t.page)}</Row> : null}
        {t.referrer ? <Row label="Referrer">{shortPage(t.referrer)}</Row> : null}
      </dl>
    </div>
  );
}

/**
 * The contact drawer on the deal board (docs/CONTACTS.md "Contact drawer"): clicking a card's contact name shows who
 * they are without leaving the board. Read only; "Open full contact page" goes to the record. Closed with the X, Esc or
 * a click outside.
 */
export function ContactDrawer({ subAccountId, contactId, contactName, timeZone, onClose }: { subAccountId: string; contactId: string | null; contactName: string; timeZone?: string | null; onClose: () => void }) {
  const [peek, setPeek] = useState<ContactPeek | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!contactId) return;
    let live = true;
    setPeek(null);
    setError(null);
    void contactPeekAction(subAccountId, contactId).then((r) => {
      if (!live) return;
      if (r.ok) setPeek(r.data);
      else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [contactId, subAccountId]);
  const href = contactId ? `/s/${subAccountId}/contacts/${contactId}` : "#";
  const when = (iso: string) => zoneTime(iso, timeZone, SHORT_TIME);
  return (
    <Sheet open={contactId !== null} onOpenChange={(o) => !o && onClose()} title={peek?.name ?? contactName} description="Contact details" wide>
      <div data-contact-drawer className="space-y-6">
        <Link href={href} className={buttonClass("secondary", "sm")}>
          <ExternalLink className="size-3.5" aria-hidden /> Open full contact page
        </Link>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : !peek ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Loading…
          </p>
        ) : (
          <>
            <Section title="Contact">
              <dl className="space-y-1.5">
                {peek.email ? (
                  <Row label="Email">
                    <a className="hover:underline" href={`mailto:${peek.email}`}>
                      {peek.email}
                    </a>
                  </Row>
                ) : null}
                {peek.phone ? (
                  <Row label="Phone">
                    <a className="hover:underline" href={`tel:${peek.phone}`}>
                      {peek.phone}
                    </a>
                  </Row>
                ) : null}
                {peek.source ? <Row label="Source">{peek.source}</Row> : null}
                <Row label="Added">{zoneTime(peek.createdAt, timeZone, DATE)}</Row>
                {peek.tags.length ? (
                  <Row label="Tags">
                    <span className="flex flex-wrap gap-1">
                      {peek.tags.map((t) => (
                        <span key={t} className="rounded-full bg-brand/10 px-2 py-0.5 text-xs text-brand">
                          {t}
                        </span>
                      ))}
                    </span>
                  </Row>
                ) : null}
                {peek.fields.map((f) => (
                  <Row key={f.label} label={f.label}>
                    <span className="whitespace-pre-wrap">{f.value}</span>
                  </Row>
                ))}
              </dl>
            </Section>

            <Section title="Tracking">
              {peek.tracking.first || peek.tracking.latest ? (
                <div className="space-y-2">
                  {peek.tracking.first ? <Touch label="First touch" t={peek.tracking.first} /> : null}
                  {peek.tracking.latest ? <Touch label="Latest touch" t={peek.tracking.latest} /> : null}
                </div>
              ) : (
                <p className="text-sm text-muted">No tracking yet.</p>
              )}
            </Section>

            <Section title="Form answers">
              {peek.forms.length ? (
                <ul className="space-y-3">
                  {peek.forms.map((f) => (
                    <li key={f.id} className="rounded-lg border border-line p-3">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                        {f.title}
                        {f.disqualified ? <Badge tone="danger">Disqualified</Badge> : null}
                      </p>
                      <p className="text-xs text-muted">{when(f.at)}</p>
                      {f.answers.length ? (
                        <dl className="mt-2 space-y-1">
                          {f.answers.map((a, i) => (
                            <Row key={`${a.label}-${i}`} label={a.label}>
                              <span className="whitespace-pre-wrap">{a.value || "—"}</span>
                            </Row>
                          ))}
                        </dl>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted">No form submissions.</p>
              )}
            </Section>

            {peek.appointments ? (
              <Section title="Appointments">
                {peek.appointments.length ? (
                  <ul className="space-y-1.5 text-sm">
                    {peek.appointments.map((a) => (
                      <li key={a.id} className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-ink">
                          {zoneTime(a.startsAt, timeZone, SHORT_TIME)}
                          {a.calendarName ? <span className="text-muted"> · {a.calendarName}</span> : null}
                        </span>
                        <Badge tone={a.status === "cancelled" || a.status === "no_show" ? "danger" : a.status === "completed" ? "success" : "neutral"} className="shrink-0 capitalize">
                          {a.status.replace(/_/g, " ")}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">No appointments.</p>
                )}
              </Section>
            ) : null}

            {peek.payments ? (
              <Section title="Payments">
                {peek.payments.length ? (
                  <ul className="space-y-1.5 text-sm">
                    {peek.payments.map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-ink">
                          {p.productName}
                          <span className="text-muted"> · {zoneTime(p.at, timeZone, DATE)}</span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          <span className="font-medium tabular-nums">{formatMoney(p.amount, p.currency)}</span>
                          <Badge tone={p.status === "paid" ? "success" : p.status === "failed" ? "danger" : "neutral"} className="capitalize">
                            {p.status}
                          </Badge>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">No payments.</p>
                )}
              </Section>
            ) : null}

            {peek.deals && peek.deals.length > 1 ? (
              <Section title="Deals">
                <ul className="space-y-1.5 text-sm">
                  {peek.deals.map((d) => (
                    <li key={d.id} className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-ink">
                        {d.title}
                        <span className="text-muted">
                          {" "}
                          · {d.pipelineName}: {d.stageName}
                        </span>
                      </span>
                      <span className="shrink-0 font-medium tabular-nums">{formatMoney(d.value, d.currency)}</span>
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}

            <Section title="Notes">
              {peek.notes.length ? (
                <ul className="space-y-2">
                  {peek.notes.map((n) => (
                    <li key={n.id} className="rounded-lg bg-surface-muted p-3">
                      <p className="text-sm whitespace-pre-wrap text-ink">{n.body}</p>
                      <p className="mt-1 text-xs text-muted">
                        {n.pinned ? "Pinned · " : ""}
                        {n.author} · {when(n.at)}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted">No notes yet.</p>
              )}
            </Section>
          </>
        )}
      </div>
    </Sheet>
  );
}
