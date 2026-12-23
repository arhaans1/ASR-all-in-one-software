"use client";

import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Check, ChevronDown, GripVertical, Plus, Settings2, Trash2, Workflow } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Button, buttonClass, Checkbox, cn, Field, Input, Label, Select, Textarea } from "@/components/ui";
import { Dialog, DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import {
  addStageAction,
  createPipelineAction,
  deletePipelineAction,
  deleteStageAction,
  renamePipelineAction,
  renameStageAction,
  reorderStagesAction,
  setPipelineDuplicatesAction,
} from "./actions";

type Stage = { id: string; name: string; deals: number };
type Pipeline = { id: string; name: string; openDeals: number; allowDuplicateDeals?: boolean };

const DEFAULT_STAGES = "New lead\nContacted\nQualified\nProposal sent\nNegotiation";

/** Pipeline picker; managers also get "New pipeline". */
export function PipelineSwitcher({
  subAccountId,
  pipelines,
  currentId,
  status,
  view = "board",
  dates,
  canManage,
  rememberAs,
}: {
  subAccountId: string;
  pipelines: Pipeline[];
  currentId: string;
  status: string;
  view?: "board" | "list";
  /** "Date added" in the address, kept when switching. */
  dates?: Record<string, string>;
  canManage: boolean;
  /** Cookie that remembers the open pipeline, so Opportunities (with no pipeline in the address) opens it next time. */
  rememberAs?: string;
}) {
  const [creating, setCreating] = useState(false);
  // Only a pipeline picked here is remembered: just opening the page (e.g. on an empty pipeline) doesn't pin it.
  const remember = (id: string) => {
    if (rememberAs) document.cookie = `${rememberAs}=${id}; path=/; max-age=31536000; samesite=lax`;
  };
  const current = pipelines.find((p) => p.id === currentId);
  const href = (id: string) => `?${new URLSearchParams({ pipeline: id, ...(status !== "open" ? { status } : {}), ...(view === "list" ? { view } : {}), ...dates })}`;
  return (
    <>
      <DropdownMenu
        align="start"
        className="w-64"
        trigger={
          <button className={buttonClass("secondary")}>
            <Workflow /> <span className="max-w-44 truncate">{current?.name ?? "Pipeline"}</span> <ChevronDown className="!size-3.5 text-muted" />
          </button>
        }
      >
        <DropdownLabel>Pipelines</DropdownLabel>
        {pipelines.map((p) => (
          <DropdownItem key={p.id} asChild onSelect={() => remember(p.id)}>
            <Link href={href(p.id)}>
              <span className="flex-1 truncate">{p.name}</span>
              <span className="text-xs text-muted">{p.openDeals}</span>
              {p.id === currentId ? <Check className="!text-brand" /> : null}
            </Link>
          </DropdownItem>
        ))}
        {canManage ? (
          <>
            <DropdownSeparator />
            <DropdownItem onSelect={() => setCreating(true)}>
              <Plus /> New pipeline
            </DropdownItem>
          </>
        ) : null}
      </DropdownMenu>
      <Dialog open={creating} onOpenChange={setCreating} title="New pipeline" description="For a different sales process, like webinars or renewals.">
        <ActionForm action={createPipelineAction.bind(null, subAccountId)} className="space-y-4" onSuccess={() => setCreating(false)}>
          <Field label="Name" name="name" required placeholder="Webinar funnel" autoFocus />
          <div>
            <Label htmlFor="new-stages" hint="one per line">
              Stages
            </Label>
            <Textarea id="new-stages" name="stages" rows={6} defaultValue={DEFAULT_STAGES} />
          </div>
          <div className="flex justify-end">
            <SubmitButton>Create pipeline</SubmitButton>
          </div>
        </ActionForm>
      </Dialog>
    </>
  );
}

function StageRow({ subAccountId, stage, others }: { subAccountId: string; stage: Stage; others: Stage[] }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: stage.id });
  const [confirming, setConfirming] = useState(false);
  const [name, setName] = useState(stage.name);
  useEffect(() => setName(stage.name), [stage.name]);

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn("rounded-lg border border-line bg-surface", isDragging && "relative z-10 shadow-lg")}
    >
      <div className="flex items-center gap-2 p-2">
        <button
          type="button"
          {...attributes}
          {...listeners}
          className="cursor-grab rounded p-1 text-subtle hover:bg-surface-muted hover:text-ink active:cursor-grabbing"
          aria-label={`Reorder ${stage.name}`}
        >
          <GripVertical className="size-4" />
        </button>
        <ActionForm action={renameStageAction.bind(null, subAccountId, stage.id)} className="flex flex-1 items-center gap-2">
          <Input
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label="Stage name"
            className="h-8 border-transparent bg-transparent shadow-none hover:border-line focus:bg-surface"
            required
            maxLength={60}
          />
          {name.trim() !== stage.name ? (
            <SubmitButton size="sm" variant="secondary">
              Save
            </SubmitButton>
          ) : null}
        </ActionForm>
        <span className="shrink-0 text-xs text-muted tabular-nums">{stage.deals} open</span>
        <button
          type="button"
          onClick={() => setConfirming((v) => !v)}
          className="rounded p-1.5 text-subtle hover:bg-danger/10 hover:text-danger"
          aria-label={`Delete ${stage.name}`}
          disabled={others.length === 0}
        >
          <Trash2 className="size-4" />
        </button>
      </div>
      {confirming ? (
        <ActionForm
          action={deleteStageAction.bind(null, subAccountId, stage.id)}
          className="flex flex-wrap items-end gap-2 border-t border-line bg-danger/5 p-3"
        >
          <div className="min-w-48 flex-1">
            <Label htmlFor={`move-${stage.id}`}>Move its deals to</Label>
            <Select id={`move-${stage.id}`} name="moveTo" defaultValue={others[0]?.id}>
              {others.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </div>
          <SubmitButton variant="danger" size="md">
            Delete stage
          </SubmitButton>
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </ActionForm>
      ) : null}
    </li>
  );
}

/** Dialog for editing the current pipeline: name, stages (drag to reorder), delete. */
export function PipelineEditor({
  subAccountId,
  pipeline,
  stages,
  canDelete,
  duplicateContacts = 0,
}: {
  subAccountId: string;
  pipeline: Pipeline;
  stages: Stage[];
  canDelete: boolean;
  /** Contacts with more than one open deal in this pipeline (from before the setting, or while it was on). */
  duplicateContacts?: number;
}) {
  const [items, setItems] = useState(stages);
  const [allowDupes, setAllowDupes] = useState(pipeline.allowDuplicateDeals ?? false);
  useEffect(() => setAllowDupes(pipeline.allowDuplicateDeals ?? false), [pipeline.allowDuplicateDeals]);
  const [savingDupes, startDupes] = useTransition();
  const [, startTransition] = useTransition();
  useEffect(() => setItems(stages), [stages]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function onDragEnd(e: DragEndEvent) {
    if (!e.over || e.active.id === e.over.id) return;
    const before = items;
    const next = arrayMove(items, items.findIndex((s) => s.id === e.active.id), items.findIndex((s) => s.id === e.over!.id));
    setItems(next);
    startTransition(async () => {
      const r = await reorderStagesAction(subAccountId, pipeline.id, next.map((s) => s.id));
      if (r?.error) {
        setItems(before);
        toast.error(r.error);
      } else {
        toast.success("Stage order saved.");
      }
    });
  }

  return (
    <Dialog
      wide
      title="Edit pipeline"
      description="Rename it, add, rename, reorder or remove stages, and choose whether a contact can have more than one open deal."
      trigger={
        <button className={buttonClass("secondary")}>
          <Settings2 /> Edit pipeline
        </button>
      }
    >
      <div className="space-y-6">
        <ActionForm action={renamePipelineAction.bind(null, subAccountId, pipeline.id)} className="flex items-end gap-2">
          <Field label="Pipeline name" name="name" defaultValue={pipeline.name} required maxLength={60} className="flex-1" />
          <SubmitButton variant="secondary">Rename</SubmitButton>
        </ActionForm>

        <div>
          <p className="mb-2 text-sm font-medium text-ink">Stages</p>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={items.map((s) => s.id)} strategy={verticalListSortingStrategy}>
              <ol className="space-y-2">
                {items.map((s) => (
                  <StageRow key={s.id} subAccountId={subAccountId} stage={s} others={items.filter((o) => o.id !== s.id)} />
                ))}
              </ol>
            </SortableContext>
          </DndContext>
          <ActionForm action={addStageAction.bind(null, subAccountId, pipeline.id)} className="mt-3 flex items-center gap-2" resetOnSuccess>
            <Input name="name" placeholder="New stage name" aria-label="New stage name" required maxLength={60} className="flex-1" />
            <SubmitButton variant="secondary">
              <Plus /> Add stage
            </SubmitButton>
          </ActionForm>
        </div>

        <div className="space-y-1">
          <Checkbox
            label="Allow duplicate deals"
            checked={allowDupes}
            disabled={savingDupes}
            onChange={(e) => {
              const allow = e.currentTarget.checked;
              setAllowDupes(allow);
              startDupes(async () => {
                const r = await setPipelineDuplicatesAction(subAccountId, pipeline.id, allow);
                if (r?.error) {
                  setAllowDupes(!allow);
                  toast.error(r.error);
                } else toast.success(r?.message ?? "Saved.");
              });
            }}
          />
          <p className="text-xs text-muted">
            {allowDupes
              ? "A contact can have more than one open deal here. Adding a deal for a contact who already has one asks first."
              : "Off: a contact has one open deal here. Forms, bookings, funnels and automations update that deal instead of adding another. Won or lost deals don't count."}
          </p>
          {duplicateContacts > 0 ? (
            <p className="text-xs text-warning" data-duplicate-contacts>
              {duplicateContacts === 1 ? "1 contact has" : `${duplicateContacts} contacts have`} more than one open deal in this pipeline. They stay as
              they are: mark the extra ones won, lost or abandoned, or delete them.
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger/20 bg-danger/5 p-4">
          <div>
            <p className="text-sm font-medium text-ink">Delete this pipeline</p>
            <p className="text-xs text-muted">
              {canDelete ? "Only possible when it has no deals." : "You need at least one pipeline."}
            </p>
          </div>
          {canDelete ? (
            <ActionForm action={deletePipelineAction.bind(null, subAccountId, pipeline.id)}>
              <SubmitButton variant="danger" size="sm" confirm={`Delete the ${pipeline.name} pipeline for good, with its stages? It can't be undone.`}>
                Delete pipeline
              </SubmitButton>
            </ActionForm>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
