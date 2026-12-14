import { canManage, listTags, TAG_USE_LABELS, tagUses, type TagUse } from "@asr/core";
import { ArrowLeft, Pencil, Plus, Tag, Trash2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { FormDialog } from "@/components/form-dialog";
import { Badge, ButtonLink, Card, EmptyState, Field, PageHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireModule } from "@/lib/session";
import { createTagAction, deleteTagAction, renameTagAction } from "./actions";

export const metadata = { title: "Tags" };

function hrefFor(subAccountId: string, u: TagUse): string {
  const s = `/s/${subAccountId}`;
  switch (u.kind) {
    case "automation":
      return `${s}/automations/${u.id}`;
    case "smart_list":
      return `${s}/contacts?list=${u.id}`;
    case "broadcast":
      return `${s}/broadcasts/${u.id}`;
    case "form":
      return `${s}/forms/${u.id}`;
    case "calendar":
      return `${s}/calendars/${u.id}`;
    case "product":
      return `${s}/payments`;
    case "webinar":
      return `${s}/webinars/${u.id}`;
  }
}

/** docs/CONTACTS.md "Manage tags": every tag with its contacts; pick one to see what uses it, rename or delete it. */
export default async function TagsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ tag?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireModule(subAccountId, "contacts");
  if (!canManage(ctx.level)) notFound();
  const tags = await asUser((tx) => listTags(tx, subAccountId));
  const selected = sp.tag ? (tags.find((t) => t.tag === sp.tag) ?? tags.find((t) => t.tag.toLowerCase() === sp.tag!.toLowerCase()) ?? null) : null;
  const uses = selected ? await asUser((tx) => tagUses(tx, subAccountId, selected.tag)) : [];
  const base = `/s/${subAccountId}/contacts`;
  const people = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "contact" : "contacts"}`;

  return (
    <>
      <PageHeader
        title="Tags"
        description="Every tag in this account. Add a tag before anyone has it, rename one to fix a typo or merge two tags, or delete one you no longer use."
        actions={
          <>
            <ButtonLink href={base} variant="ghost">
              <ArrowLeft /> Contacts
            </ButtonLink>
            <FormDialog
              trigger={
                <>
                  <Plus /> New tag
                </>
              }
              title="New tag"
              description="Add a tag now so it can be picked in automations, forms and smart lists before any contact has it."
              action={createTagAction.bind(null, subAccountId)}
              submitLabel="Add tag"
            >
              <Field label="Name" name="name" maxLength={50} required autoFocus />
            </FormDialog>
          </>
        }
      />
      {tags.length === 0 ? (
        <EmptyState icon={Tag} title="No tags yet">
          Add one with New tag, or tag contacts: on a contact, in bulk from the list, or with an automation.
        </EmptyState>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
          <Card className="divide-y divide-line" data-tag-list="">
            {tags.map((t) => (
              <Link
                key={t.tag}
                href={`${base}/tags?tag=${encodeURIComponent(t.tag)}`}
                className={cn("flex items-center justify-between gap-3 px-4 py-2.5 text-sm hover:bg-surface-muted", selected?.tag === t.tag && "bg-surface-muted font-medium")}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Tag className="size-3.5 shrink-0 text-muted" />
                  <span className="truncate">{t.tag}</span>
                </span>
                <span className="shrink-0 text-muted tabular-nums">{t.count.toLocaleString("en-IN")}</span>
              </Link>
            ))}
          </Card>
          {selected ? (
            <Card className="space-y-4 p-4 lg:sticky lg:top-4 lg:self-start" data-tag-detail={selected.tag}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-ink">{selected.tag}</h2>
                  <Link href={`${base}?tag=${encodeURIComponent(selected.tag)}`} className="text-sm text-brand hover:underline">
                    {people(selected.count)}
                  </Link>
                </div>
                <div className="flex gap-2">
                  <FormDialog
                    trigger={
                      <>
                        <Pencil /> Rename
                      </>
                    }
                    triggerVariant="secondary"
                    title={`Rename “${selected.tag}”`}
                    description="Changes it on every contact and wherever it's used below. Use the name of another tag to merge the two."
                    action={renameTagAction.bind(null, subAccountId, selected.tag)}
                    submitLabel="Rename"
                  >
                    <Field label="New name" name="name" defaultValue={selected.tag} maxLength={50} required autoFocus />
                    <p className="text-sm text-muted">Automations don't treat this as a tag being added or removed, so nobody is enrolled by it.</p>
                  </FormDialog>
                  <FormDialog
                    trigger={
                      <>
                        <Trash2 /> Delete
                      </>
                    }
                    triggerVariant="danger"
                    title={`Delete “${selected.tag}”?`}
                    description={`It comes off ${people(selected.count)}. Contacts aren't deleted, and automations don't treat this as the tag being removed.${uses.length ? " What uses it below keeps the tag until you change it." : ""}`}
                    action={deleteTagAction.bind(null, subAccountId, selected.tag)}
                    submitLabel="Delete tag"
                    submitVariant="danger"
                  >
                    <span />
                  </FormDialog>
                </div>
              </div>
              <div>
                <h3 className="mb-2 text-sm font-medium text-ink">Used in</h3>
                {uses.length ? (
                  <ul className="space-y-1.5 text-sm" data-tag-uses="">
                    {uses.map((u) => (
                      <li key={`${u.kind}:${u.id}`} className="flex items-center gap-2">
                        <Badge>{TAG_USE_LABELS[u.kind]}</Badge>
                        <Link href={hrefFor(subAccountId, u)} className="truncate hover:underline">
                          {u.name}
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">No automation, smart list, unsent broadcast, form, calendar, product or webinar uses this tag.</p>
                )}
              </div>
            </Card>
          ) : (
            <Card className="p-6 text-sm text-muted">Pick a tag to see where it's used, or to rename or delete it.</Card>
          )}
        </div>
      )}
    </>
  );
}
