import {
  canManage,
  CUSTOM_FIELD_OBJECTS,
  fieldSections,
  fieldTypeLabel,
  listCustomFieldGroups,
  listCustomFields,
  OPTION_FIELD_TYPES,
  type CustomFieldGroup,
  type CustomFieldObject,
} from "@asr/core";
import { ArrowLeft, Folder, SlidersHorizontal } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, cn, EmptyState, Field, Label, PageHeader, Select, Textarea } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import {
  createCustomFieldAction,
  createCustomFieldGroupAction,
  deleteCustomFieldAction,
  deleteCustomFieldGroupAction,
  renameCustomFieldGroupAction,
  updateCustomFieldAction,
} from "../actions";
import { FieldsManager, GroupMoveButtons, type ManagedSection } from "./fields-manager";
import { FieldTypeInputs } from "./field-type-inputs";

export const metadata = { title: "Custom fields" };

function GroupSelect({ groups, defaultValue = "", id }: { groups: CustomFieldGroup[]; defaultValue?: string; id: string }) {
  return (
    <div>
      <Label htmlFor={id}>Group</Label>
      <Select id={id} name="groupId" defaultValue={defaultValue}>
        <option value="">Ungrouped</option>
        {groups.map((g) => (
          <option key={g.id} value={g.id}>
            {g.name}
          </option>
        ))}
      </Select>
    </div>
  );
}

export default async function CustomFieldsPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ object?: string; tab?: string }>;
}) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const object: CustomFieldObject = sp.object === "opportunity" ? "opportunity" : "contact";
  const tab = sp.tab === "groups" ? "groups" : "fields";
  const ctx = await requireModule(subAccountId, "contacts");
  if (!canManage(ctx.level)) notFound();
  const [fields, groups] = await asUser((tx) => Promise.all([listCustomFields(tx, subAccountId, object), listCustomFieldGroups(tx, subAccountId, object)]));
  const recordName = object === "contact" ? "contact" : "deal";
  const href = (o: CustomFieldObject, t: string) => `?object=${o}${t === "groups" ? "&tab=groups" : ""}`;
  const counts = new Map<string, number>();
  for (const f of fields) if (f.groupId) counts.set(f.groupId, (counts.get(f.groupId) ?? 0) + 1);

  const addButton = (
    <FormDialog
      trigger="Add field"
      title={`Add a ${recordName} field`}
      description={object === "contact" ? "It appears on every contact in this account and can be filled in by import." : "It appears on every deal in this account's pipelines."}
      action={createCustomFieldAction.bind(null, subAccountId)}
      submitLabel="Add field"
    >
      <input type="hidden" name="object" value={object} />
      <Field label="Field name" name="label" required maxLength={60} placeholder="Budget, Lead stage, Next call…" autoFocus />
      <FieldTypeInputs />
      <div className="grid grid-cols-2 gap-3">
        <GroupSelect id="new-field-group" groups={groups} />
        <Field label="Placeholder" hint="optional" name="placeholder" maxLength={100} placeholder="Hint shown when empty" />
      </div>
    </FormDialog>
  );
  const addGroupButton = (
    <FormDialog trigger="Add group" title="Add a group" description={`A heading on the ${recordName} that related fields show under.`} action={createCustomFieldGroupAction.bind(null, subAccountId)} submitLabel="Add group">
      <input type="hidden" name="object" value={object} />
      <Field label="Group name" name="name" required maxLength={40} placeholder="Clinic details" autoFocus />
    </FormDialog>
  );

  const sections: ManagedSection[] = fieldSections(fields, groups).map((s) => ({
    groupId: s.group?.id ?? null,
    name: s.group?.name ?? "Ungrouped",
    system: s.group?.kind === "system",
    fields: s.fields.map((f) => ({
      id: f.id,
      label: f.label,
      typeLabel: fieldTypeLabel(f.type),
      system: f.isSystem,
      readOnly: f.readOnly,
      meta: `Merge tag: {{${object === "contact" ? "contact" : "opportunity"}.${f.key}}}${OPTION_FIELD_TYPES.includes(f.type) ? ` · ${f.options.join(", ")}` : ""}`,
      actions: (
        <>
          <FormDialog
            trigger="Edit"
            triggerVariant="secondary"
            title={`Edit "${f.label}"`}
            description="The type can't be changed once the field has values."
            action={updateCustomFieldAction.bind(null, subAccountId, f.id)}
            submitLabel="Save"
          >
            <Field label="Field name" name="label" defaultValue={f.label} required maxLength={60} />
            {OPTION_FIELD_TYPES.includes(f.type) ? (
              <div>
                <Label htmlFor={`opts-${f.id}`} hint="one per line">
                  Choices
                </Label>
                <Textarea id={`opts-${f.id}`} name="options" rows={5} defaultValue={f.options.join("\n")} required />
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <GroupSelect id={`group-${f.id}`} groups={groups} defaultValue={f.groupId ?? ""} />
              <Field label="Placeholder" name="placeholder" defaultValue={f.placeholder ?? ""} maxLength={100} />
            </div>
          </FormDialog>
          {f.isSystem ? null : (
            <FormDialog
              trigger="Delete"
              triggerVariant="danger"
              title={`Delete "${f.label}"?`}
              description={`Its values are removed from every ${recordName}. This can't be undone.`}
              action={deleteCustomFieldAction.bind(null, subAccountId, f.id)}
              submitLabel="Delete field"
              submitVariant="danger"
            >
              <span />
            </FormDialog>
          )}
        </>
      ),
    })),
  }));

  return (
    <div className="max-w-3xl">
      <Link href={`/s/${subAccountId}/contacts`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Contacts
      </Link>
      <PageHeader title="Custom fields" description={`Extra details you track at ${ctx.subAccount.name}.`} actions={tab === "groups" ? addGroupButton : addButton} />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <nav className="inline-flex rounded-lg bg-surface-muted p-1 text-sm font-medium" aria-label="Record type">
          {CUSTOM_FIELD_OBJECTS.map((o) => (
            <Link
              key={o.object}
              href={href(o.object, tab)}
              aria-current={o.object === object ? "page" : undefined}
              className={cn("rounded-md px-3 py-1 transition", o.object === object ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}
            >
              {o.label}
            </Link>
          ))}
        </nav>
        <nav className="inline-flex rounded-lg bg-surface-muted p-1 text-sm font-medium" aria-label="Fields or groups">
          {(["fields", "groups"] as const).map((t) => (
            <Link
              key={t}
              href={href(object, t)}
              aria-current={t === tab ? "page" : undefined}
              className={cn("rounded-md px-3 py-1 transition", t === tab ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}
            >
              {t === "fields" ? "Fields" : "Groups"}
            </Link>
          ))}
        </nav>
      </div>

      {tab === "groups" ? (
        groups.length === 0 ? (
          <EmptyState icon={Folder} title="No groups yet" action={addGroupButton}>
            Groups are the headings fields show under on a {recordName}, like &ldquo;Clinic details&rdquo; or &ldquo;Budget and timeline&rdquo;.
          </EmptyState>
        ) : (
          <Card>
            <ul className="divide-y divide-line">
              {groups.map((g, i) => (
                <li key={g.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 font-medium text-ink">
                      <Folder className="size-4 text-muted" /> {g.name}
                      {g.kind === "system" ? <Badge>System</Badge> : null}
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      {counts.get(g.id) ?? 0} field{counts.get(g.id) === 1 ? "" : "s"}
                      {g.systemKey === "qualifying" ? " · answers from forms can be saved here" : ""}
                      {g.systemKey === "tracking" ? " · filled by tracking (read-only)" : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <GroupMoveButtons subAccountId={subAccountId} object={object} groupId={g.id} first={i === 0} last={i === groups.length - 1} />
                    {g.kind === "system" ? null : (
                      <>
                        <FormDialog trigger="Rename" triggerVariant="secondary" plusIcon={false} title={`Rename "${g.name}"`} action={renameCustomFieldGroupAction.bind(null, subAccountId, g.id)} submitLabel="Save">
                          <Field label="Group name" name="name" defaultValue={g.name} required maxLength={40} />
                        </FormDialog>
                        <FormDialog
                          trigger="Delete"
                          triggerVariant="danger"
                          title={`Delete "${g.name}"?`}
                          description="Its fields move to Ungrouped. No values are lost."
                          action={deleteCustomFieldGroupAction.bind(null, subAccountId, g.id)}
                          submitLabel="Delete group"
                          submitVariant="danger"
                        >
                          <span />
                        </FormDialog>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )
      ) : fields.length === 0 ? (
        <EmptyState icon={SlidersHorizontal} title={`No ${recordName} fields yet`} action={addButton}>
          {object === "contact"
            ? "Track anything that matters to this business: budget, lead stage, next follow-up date, treatment interest…"
            : "Track deal details: budget, expected close date, products of interest, decision maker…"}
        </EmptyState>
      ) : (
        <FieldsManager subAccountId={subAccountId} object={object} sections={sections} groups={groups.map((g) => ({ id: g.id, name: g.name }))} />
      )}
    </div>
  );
}
