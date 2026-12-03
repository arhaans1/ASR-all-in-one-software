import { findDuplicateGroups, MAX_DUPLICATE_GROUPS } from "@asr/core";
import { ArrowLeft, CopyCheck, Phone, UserRound } from "lucide-react";
import { notFound } from "next/navigation";
import { ButtonLink, Card, EmptyState, formatDate, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { MergePicker } from "./merge-group";

export const metadata = { title: "Duplicate contacts" };

/** Possible duplicates (same phone number or same full name) with a merge for each group. */
export default async function DuplicatesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "contacts");
  const can = (key: string) => ctx.level === "platform_admin" || ctx.permissions.includes(key);
  if (!can("contacts.edit") || !can("contacts.delete")) notFound();
  const groups = await asUser((tx) => findDuplicateGroups(tx, subAccountId));
  const base = `/s/${subAccountId}/contacts`;

  return (
    <>
      <PageHeader
        title="Duplicate contacts"
        description="People who came in twice: the same phone number, or the same full name. Pick the one to keep and merge the rest into it."
        actions={
          <ButtonLink href={base} variant="ghost">
            <ArrowLeft /> Contacts
          </ButtonLink>
        }
      />
      {groups.length === 0 ? (
        <EmptyState icon={CopyCheck} title="No duplicates found">
          No two contacts share a phone number or a full name.
        </EmptyState>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {groups.map((g) => (
            <Card key={`${g.reason}:${g.key}`} className="p-4">
              <p className="mb-3 flex items-center gap-2 text-sm font-medium text-ink">
                {g.reason === "phone" ? <Phone className="size-4 text-muted" /> : <UserRound className="size-4 text-muted" />}
                {g.reason === "phone" ? `Same phone number (…${g.key.slice(-4)})` : `Same name: ${g.contacts[0]!.name}`}
              </p>
              <MergePicker
                subAccountId={subAccountId}
                submitLabel={`Merge ${g.contacts.length} into one`}
                candidates={g.contacts.map((c) => ({ id: c.id, name: c.name, email: c.email, phone: c.phone, source: c.source, tags: c.tags, added: formatDate(c.createdAt) }))}
              />
            </Card>
          ))}
        </div>
      )}
      {groups.length >= MAX_DUPLICATE_GROUPS ? <p className="mt-4 text-sm text-muted">Showing the first {MAX_DUPLICATE_GROUPS} groups. Merge these to see more.</p> : null}
    </>
  );
}
