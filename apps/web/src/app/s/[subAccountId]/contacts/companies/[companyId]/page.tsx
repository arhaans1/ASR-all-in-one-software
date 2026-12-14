import { companyContactChoices, getCompany, linkableObjectRecords, linkedObjectRecords, stateName, visibleModules } from "@asr/core";
import { ArrowLeft, Boxes, Building2, Globe, Mail, MapPin, Phone, Receipt, UserPlus } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { FormDialog } from "@/components/form-dialog";
import { Badge, ButtonLink, Card, CardHeader, formatMoney, PageHeader, SelectField } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { linkContactAction, updateCompanyAction } from "../actions";
import { linkRecordToAction } from "../../objects/actions";
import { UnlinkTargetButton } from "../../objects/object-buttons";
import { DeleteCompanyButton, UnlinkContactButton } from "../company-buttons";
import { CompanyFields } from "../company-fields";

export const metadata = { title: "Company" };

export default async function CompanyPage({ params }: { params: Promise<{ subAccountId: string; companyId: string }> }) {
  const { subAccountId, companyId } = await params;
  const ctx = await requireModule(subAccountId, "contacts");
  const can = (key: string) => ctx.level === "platform_admin" || ctx.permissions.includes(key);
  const canSeeDeals = visibleModules(ctx.level, ctx.modules).some((m) => m.key === "opportunities");
  const [company, choices, records, recordChoices] = await asUser((tx) =>
    Promise.all([
      getCompany(tx, subAccountId, companyId),
      can("contacts.edit") ? companyContactChoices(tx, subAccountId) : [],
      linkedObjectRecords(tx, subAccountId, "company", companyId),
      can("contacts.edit") ? linkableObjectRecords(tx, subAccountId, "company", companyId) : [],
    ]),
  );
  if (!company) notFound();
  const base = `/s/${subAccountId}/contacts`;
  const website = company.website ? (/^https?:\/\//i.test(company.website) ? company.website : `https://${company.website}`) : null;
  const names = new Map(company.contacts.map((c) => [c.id, c.name]));
  const open = company.deals.filter((d) => d.status === "open");
  const recordGroups = new Map<string, typeof recordChoices>();
  for (const r of recordChoices) recordGroups.set(r.pluralName, [...(recordGroups.get(r.pluralName) ?? []), r]);

  return (
    <>
      <PageHeader
        eyebrow={
          <Link href={`${base}/companies`} className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="size-3" /> Companies
          </Link>
        }
        title={
          <span className="inline-flex items-center gap-2">
            <Building2 className="size-6 text-muted" /> {company.name}
          </span>
        }
        description={company.industry ?? undefined}
        actions={
          <>
            {can("contacts.edit") ? (
              <FormDialog trigger="Edit" triggerVariant="secondary" title="Edit company" action={updateCompanyAction.bind(null, subAccountId, company.id)} submitLabel="Save" successMessage="Company saved." wide>
                <CompanyFields company={company} />
              </FormDialog>
            ) : null}
            {can("contacts.delete") ? <DeleteCompanyButton subAccountId={subAccountId} companyId={company.id} name={company.name} /> : null}
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="p-4 lg:col-span-1">
          <dl className="space-y-3 text-sm">
            {website ? (
              <div className="flex items-center gap-2">
                <Globe className="size-4 text-muted" />
                <a href={website} target="_blank" rel="noopener noreferrer" className="text-brand hover:underline">
                  {company.website!.replace(/^https?:\/\//i, "")}
                </a>
              </div>
            ) : null}
            {company.phone ? (
              <div className="flex items-center gap-2">
                <Phone className="size-4 text-muted" />
                <a href={`tel:${company.phone.replace(/\s/g, "")}`} className="hover:text-ink">{company.phone}</a>
              </div>
            ) : null}
            {company.email ? (
              <div className="flex items-center gap-2">
                <Mail className="size-4 text-muted" />
                <a href={`mailto:${company.email}`} className="hover:text-ink">{company.email}</a>
              </div>
            ) : null}
            {company.address ? (
              <div className="flex items-start gap-2">
                <MapPin className="mt-0.5 size-4 text-muted" />
                <span className="whitespace-pre-line">{company.address}</span>
              </div>
            ) : null}
            {company.gstin || company.pan || company.stateCode ? (
              <div className="flex items-start gap-2">
                <Receipt className="mt-0.5 size-4 text-muted" />
                <span>
                  {[company.gstin ? `GSTIN ${company.gstin}` : null, company.pan && !company.gstin ? `PAN ${company.pan}` : null, stateName(company.stateCode) || null].filter(Boolean).join(" · ")}
                </span>
              </div>
            ) : null}
            {company.description ? <p className="border-t border-line pt-3 whitespace-pre-line text-muted">{company.description}</p> : null}
            {!website && !company.phone && !company.email && !company.address && !company.description && !company.gstin && !company.pan && !company.stateCode ? <p className="text-muted">No details yet.</p> : null}
          </dl>
        </Card>

        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader
              title={`Contacts (${company.contacts.length})`}
              actions={
                can("contacts.edit") ? (
                  <FormDialog trigger={<><UserPlus /> Add contact</>} triggerVariant="secondary" title="Add a contact to this company" description="Contacts that have no company yet." action={linkContactAction.bind(null, subAccountId, company.id)} submitLabel="Add" successMessage="Contact added.">
                    {choices.length ? (
                      <SelectField label="Contact" name="contactId" required defaultValue="">
                        <option value="" disabled>Pick a contact</option>
                        {choices.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.detail && c.detail !== c.name ? `${c.name} (${c.detail})` : c.name}
                          </option>
                        ))}
                      </SelectField>
                    ) : (
                      <p className="text-sm text-muted">Every contact already has a company. Change a contact's company on its page.</p>
                    )}
                  </FormDialog>
                ) : null
              }
            />
            {company.contacts.length === 0 ? (
              <p className="px-4 pb-4 text-sm text-muted">No contacts yet. A contact whose company name is “{company.name}” is linked here.</p>
            ) : (
              <ul className="divide-y divide-line">
                {company.contacts.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <div className="min-w-0">
                      <Link href={`${base}/${c.id}`} className="font-medium text-ink hover:text-brand hover:underline">
                        {c.name}
                      </Link>
                      <p className="truncate text-xs text-muted">{[c.email, c.phone].filter(Boolean).join(" · ")}</p>
                    </div>
                    {can("contacts.edit") ? <UnlinkContactButton subAccountId={subAccountId} contactId={c.id} name={c.name} /> : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {canSeeDeals ? (
            <Card>
              <CardHeader title={`Deals (${company.deals.length})`} description={open.length ? `${open.length} open, worth ${formatMoney(open.reduce((s, d) => s + d.value, 0), open[0]!.currency)}` : undefined} />
              {company.deals.length === 0 ? (
                <p className="px-4 pb-4 text-sm text-muted">No deals for this company's contacts.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {company.deals.map((d) => (
                    <li key={d.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <div className="min-w-0">
                        <Link href={`/s/${subAccountId}/opportunities?deal=${d.id}`} className="font-medium text-ink hover:text-brand hover:underline">
                          {d.title}
                        </Link>
                        <p className="text-xs text-muted">{names.get(d.contactId ?? "") ?? ""}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="tabular-nums">{formatMoney(d.value, d.currency)}</span>
                        <Badge tone={d.status === "won" ? "success" : d.status === "lost" ? "danger" : "neutral"}>{d.status}</Badge>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ) : null}

          {records.length || recordChoices.length ? (
            <Card>
              <CardHeader
                title={`Records (${records.length})`}
                description={records.length ? undefined : "Custom object records linked to this company."}
                actions={
                  can("contacts.edit") && recordChoices.length ? (
                    <FormDialog trigger="Link" triggerVariant="secondary" title="Link a record" action={linkRecordToAction.bind(null, subAccountId, "company", null)} submitLabel="Link" successMessage="Record linked.">
                      <input type="hidden" name="targetId" value={company.id} />
                      <SelectField label="Record" name="recordId" required defaultValue="">
                        <option value="" disabled>Pick a record</option>
                        {[...recordGroups].map(([group, list]) => (
                          <optgroup key={group} label={group}>
                            {list.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </SelectField>
                    </FormDialog>
                  ) : null
                }
              />
              {records.length ? (
                <ul className="divide-y divide-line" data-company-records>
                  {records.map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-2 px-4 py-2.5 text-sm">
                      <div className="flex min-w-0 items-center gap-2">
                        <Boxes className="size-4 shrink-0 text-muted" />
                        <Link href={`${base}/objects/${r.objectId}/${r.id}`} className="truncate font-medium text-ink hover:text-brand hover:underline">
                          {r.name}
                        </Link>
                        <span className="shrink-0 text-xs text-muted">{r.objectName}</span>
                      </div>
                      {can("contacts.edit") ? <UnlinkTargetButton subAccountId={subAccountId} recordId={r.id} kind="company" targetId={company.id} label={`Unlink ${r.name}`} /> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
