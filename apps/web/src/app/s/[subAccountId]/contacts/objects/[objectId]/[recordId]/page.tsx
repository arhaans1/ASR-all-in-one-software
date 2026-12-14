import { formatCustomValue, getObjectRecord, objectFieldDefs, recordContactChoices, recordLinkChoices, visibleModules } from "@asr/core";
import { ArrowLeft, Boxes, Building, KanbanSquare, Link2, UserPlus } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { CustomFieldInput } from "@/components/custom-field-input";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, CardHeader, Field, formatDate, formatMoney, PageHeader, SelectField } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { linkContactToRecordAction, linkRecordToAction, updateRecordAction } from "../../actions";
import { DeleteRecordButton, UnlinkButton, UnlinkTargetButton } from "../../object-buttons";

export const metadata = { title: "Record" };

export default async function RecordPage({ params }: { params: Promise<{ subAccountId: string; objectId: string; recordId: string }> }) {
  const { subAccountId, objectId, recordId } = await params;
  const ctx = await requireModule(subAccountId, "contacts");
  const can = (key: string) => ctx.level === "platform_admin" || ctx.permissions.includes(key);
  const canSeeDeals = visibleModules(ctx.level, ctx.modules).some((m) => m.key === "opportunities");
  const data = await asUser(async (tx) => {
    const record = await getObjectRecord(tx, subAccountId, recordId);
    if (!record || record.objectId !== objectId) return null;
    const edit = can("contacts.edit");
    return {
      record,
      choices: edit ? await recordContactChoices(tx, subAccountId, record.id) : [],
      dealChoices: edit && canSeeDeals ? await recordLinkChoices(tx, subAccountId, record.id, "deal") : [],
      companyChoices: edit ? await recordLinkChoices(tx, subAccountId, record.id, "company") : [],
    };
  });
  if (!data) notFound();
  const { record: r, choices, dealChoices, companyChoices } = data;
  const o = r.object;
  const defs = objectFieldDefs(o.fields);
  const base = `/s/${subAccountId}/contacts`;
  const filled = defs.filter((d) => formatCustomValue(d, r.values[d.key]));

  return (
    <>
      <PageHeader
        eyebrow={
          <Link href={`${base}/objects/${o.id}`} className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="size-3" /> {o.pluralName}
          </Link>
        }
        title={
          <span className="inline-flex items-center gap-2">
            <Boxes className="size-6 text-muted" /> {r.name}
          </span>
        }
        description={`${o.name} · added ${formatDate(r.createdAt)}`}
        actions={
          <>
            {can("contacts.edit") ? (
              <FormDialog trigger="Edit" triggerVariant="secondary" plusIcon={false} title={`Edit ${o.name.toLowerCase()}`} action={updateRecordAction.bind(null, subAccountId, r.id)} submitLabel="Save" successMessage="Saved." wide>
                <Field label={o.primaryLabel} name="name" required maxLength={200} defaultValue={r.name} />
                {defs.length ? (
                  <div className="grid gap-4 sm:grid-cols-2">
                    {defs.map((d) => (
                      <CustomFieldInput key={d.key} def={d} value={r.values[d.key]} />
                    ))}
                  </div>
                ) : null}
              </FormDialog>
            ) : null}
            {can("contacts.delete") ? <DeleteRecordButton subAccountId={subAccountId} objectId={o.id} recordId={r.id} name={r.name} /> : null}
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="p-4 lg:col-span-1">
          {filled.length ? (
            <dl className="space-y-3 text-sm">
              {filled.map((d) => (
                <div key={d.key}>
                  <dt className="text-xs text-muted">{d.label}</dt>
                  <dd className="whitespace-pre-line text-ink">{formatCustomValue(d, r.values[d.key])}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-sm text-muted">{defs.length ? "No details yet." : "This object has no fields besides its name."}</p>
          )}
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title={`Contacts (${r.contacts.length})`}
            actions={
              can("contacts.edit") ? (
                <FormDialog trigger={<><UserPlus /> Link contact</>} triggerVariant="secondary" plusIcon={false} title={`Link a contact to ${r.name}`} action={linkContactToRecordAction.bind(null, subAccountId, r.id)} submitLabel="Link" successMessage="Contact linked.">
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
                    <p className="text-sm text-muted">Every contact is already linked.</p>
                  )}
                </FormDialog>
              ) : null
            }
          />
          {r.contacts.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-muted">Not linked to anyone yet.</p>
          ) : (
            <ul className="divide-y divide-line">
              {r.contacts.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <div className="min-w-0">
                    <Link href={`${base}/${c.id}`} className="font-medium text-ink hover:text-brand hover:underline">
                      {c.name}
                    </Link>
                    <p className="truncate text-xs text-muted">{[c.email, c.phone].filter(Boolean).join(" · ")}</p>
                  </div>
                  {can("contacts.edit") ? <UnlinkButton subAccountId={subAccountId} recordId={r.id} contactId={c.id} label={`Unlink ${c.name}`} /> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>

        {canSeeDeals ? (
          <Card className="lg:col-span-2 lg:col-start-2">
            <CardHeader
              title={`Deals (${r.deals.length})`}
              actions={
                can("contacts.edit") && dealChoices.length ? (
                  <FormDialog trigger={<><Link2 /> Link deal</>} triggerVariant="secondary" plusIcon={false} title={`Link a deal to ${r.name}`} action={linkRecordToAction.bind(null, subAccountId, "deal", r.id)} submitLabel="Link" successMessage="Deal linked.">
                    <SelectField label="Deal" name="targetId" required defaultValue="">
                      <option value="" disabled>Pick a deal</option>
                      {dealChoices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.detail ? `${d.name} (${d.detail})` : d.name}
                        </option>
                      ))}
                    </SelectField>
                  </FormDialog>
                ) : null
              }
            />
            {r.deals.length === 0 ? (
              <p className="px-4 pb-4 text-sm text-muted">No deals linked.</p>
            ) : (
              <ul className="divide-y divide-line" data-record-deals>
                {r.deals.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <KanbanSquare className="size-4 shrink-0 text-muted" />
                      <Link href={`/s/${subAccountId}/opportunities?deal=${d.id}`} className="truncate font-medium text-ink hover:text-brand hover:underline">
                        {d.title}
                      </Link>
                      <span className="shrink-0 text-xs text-muted">{formatMoney(d.value, d.currency)}</span>
                      {d.status !== "open" ? <Badge tone={d.status === "won" ? "success" : "neutral"}>{d.status === "won" ? "Won" : d.status === "lost" ? "Lost" : "Abandoned"}</Badge> : null}
                    </div>
                    {can("contacts.edit") ? <UnlinkTargetButton subAccountId={subAccountId} recordId={r.id} kind="deal" targetId={d.id} label={`Unlink ${d.title}`} /> : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ) : null}

        <Card className="lg:col-span-2 lg:col-start-2">
          <CardHeader
            title={`Companies (${r.companies.length})`}
            actions={
              can("contacts.edit") && companyChoices.length ? (
                <FormDialog trigger={<><Building /> Link company</>} triggerVariant="secondary" plusIcon={false} title={`Link a company to ${r.name}`} action={linkRecordToAction.bind(null, subAccountId, "company", r.id)} submitLabel="Link" successMessage="Company linked.">
                  <SelectField label="Company" name="targetId" required defaultValue="">
                    <option value="" disabled>Pick a company</option>
                    {companyChoices.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </SelectField>
                </FormDialog>
              ) : null
            }
          />
          {r.companies.length === 0 ? (
            <p className="px-4 pb-4 text-sm text-muted">No companies linked.</p>
          ) : (
            <ul className="divide-y divide-line" data-record-companies>
              {r.companies.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <Link href={`${base}/companies/${c.id}`} className="inline-flex min-w-0 items-center gap-2 font-medium text-ink hover:text-brand hover:underline">
                    <Building className="size-4 shrink-0 text-muted" /> <span className="truncate">{c.name}</span>
                  </Link>
                  {can("contacts.edit") ? <UnlinkTargetButton subAccountId={subAccountId} recordId={r.id} kind="company" targetId={c.id} label={`Unlink ${c.name}`} /> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
