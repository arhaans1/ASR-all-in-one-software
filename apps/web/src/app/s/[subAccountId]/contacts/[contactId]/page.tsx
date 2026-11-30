import { canManage, contactDisplayName, getContact, listContactOpportunities, listNotes, visibleModules } from "@asr/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, Field, formatMoney, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { addNoteAction, deleteContactAction, updateContactAction } from "../actions";

export default async function ContactPage({ params }: { params: Promise<{ subAccountId: string; contactId: string }> }) {
  const { subAccountId, contactId } = await params;
  const ctx = await requireModule(subAccountId, "contacts");
  if (!/^[0-9a-f-]{36}$/i.test(contactId)) notFound();
  const canSeeDeals = visibleModules(ctx.level, ctx.modules).some((m) => m.key === "opportunities");

  const data = await asUser(async (tx) => {
    const contact = await getContact(tx, subAccountId, contactId);
    if (!contact) return null;
    const notes = await listNotes(tx, subAccountId, contactId);
    const deals = canSeeDeals ? await listContactOpportunities(tx, subAccountId, contactId) : [];
    return { contact, notes, deals };
  });
  if (!data) notFound();
  const { contact: c, notes, deals } = data;

  return (
    <>
      <Link href={`/s/${subAccountId}/contacts`} className="text-sm text-muted hover:text-ink">
        ← Contacts
      </Link>
      <PageHeader title={contactDisplayName(c)} subtitle={c.companyName ?? undefined} />
      <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
        <div className="space-y-6">
          <Card>
            <h2 className="mb-4 font-semibold">Details</h2>
            <ActionForm
              action={updateContactAction.bind(null, subAccountId, contactId)}
              className="space-y-3"
              successMessage="Saved."
            >
              <div className="grid grid-cols-2 gap-3">
                <Field label="First name" name="firstName" defaultValue={c.firstName ?? ""} />
                <Field label="Last name" name="lastName" defaultValue={c.lastName ?? ""} />
              </div>
              <Field label="Email" name="email" type="email" defaultValue={c.email ?? ""} />
              <Field label="Phone" name="phone" type="tel" defaultValue={c.phone ?? ""} />
              <Field label="Company" name="companyName" defaultValue={c.companyName ?? ""} />
              <Field label="Tags (comma separated)" name="tags" defaultValue={c.tags.join(", ")} />
              <Field label="Source" name="source" defaultValue={c.source ?? ""} />
              <SubmitButton className="w-full">Save</SubmitButton>
            </ActionForm>
          </Card>
          {canManage(ctx.level) ? (
            <form action={deleteContactAction.bind(null, subAccountId, contactId)}>
              <button className="text-sm text-red-600 hover:underline">Delete contact</button>
            </form>
          ) : null}
        </div>

        <div className="space-y-6">
          {canSeeDeals ? (
            <Card>
              <h2 className="mb-3 font-semibold">Opportunities</h2>
              {deals.length === 0 ? (
                <p className="text-sm text-muted">No deals yet.</p>
              ) : (
                <ul className="divide-y divide-line text-sm">
                  {deals.map((d) => (
                    <li key={d.id} className="flex items-center justify-between py-2">
                      <span>
                        <span className="font-medium">{d.title}</span>
                        <span className="text-muted">
                          {" "}
                          · {d.pipelineName} / {d.stageName}
                        </span>
                      </span>
                      <span className="text-muted">
                        {formatMoney(Number(d.value), d.currency)} · <span className="capitalize">{d.status}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ) : null}
          <Card>
            <h2 className="mb-3 font-semibold">Notes</h2>
            <ActionForm action={addNoteAction.bind(null, subAccountId, contactId)} className="mb-4" resetOnSuccess>
              <textarea
                name="body"
                required
                rows={3}
                placeholder="Add a note…"
                className="mb-2 w-full rounded-md border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand"
              />
              <SubmitButton>Add note</SubmitButton>
            </ActionForm>
            <ul className="space-y-3">
              {notes.map((n) => (
                <li key={n.id} className="rounded-md bg-canvas p-3 text-sm">
                  <p className="whitespace-pre-wrap">{n.body}</p>
                  <p className="mt-1 text-xs text-muted">
                    {n.authorName ?? n.authorEmail ?? "Someone"} ·{" "}
                    {n.createdAt.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                  </p>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
