"use client";

import {
  DndContext,
  DragOverlay,
  PointerSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import type { BoardDeal, BoardStage, CustomFieldDef, DealStatus } from "@asr/core";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CustomFieldsSection } from "@/components/custom-field-input";
import { Avatar, Badge, Button, cn, Field, formatMoney, Label, Select, Textarea } from "@/components/ui";
import { Dialog, Sheet } from "@/components/ui/overlay";
import { createOpportunityAction, deleteOpportunityAction, moveOpportunityAction, updateOpportunityAction } from "./actions";

export type ContactOption = { id: string; name: string };

const STATUS_TONE = { open: "brand", won: "success", lost: "danger", abandoned: "neutral" } as const;

function ago(d: Date) {
  const days = Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days}d ago`;
  return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function DealCardBody({ deal, dragging }: { deal: BoardDeal; dragging?: boolean }) {
  return (
    <div
      className={cn(
        "rounded-lg border border-line bg-surface p-3 text-left shadow-xs transition",
        dragging ? "rotate-1 shadow-lg ring-2 ring-brand/30" : "hover:border-line-strong hover:shadow-sm",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm leading-snug font-medium text-ink">{deal.title}</p>
        {deal.status !== "open" ? (
          <Badge tone={STATUS_TONE[deal.status]} className="shrink-0 capitalize">
            {deal.status}
          </Badge>
        ) : null}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Avatar name={deal.contactName} size="sm" />
          <span className="truncate text-xs text-muted">{deal.contactName}</span>
        </div>
        <span className="shrink-0 text-xs font-semibold text-ink tabular-nums">{formatMoney(deal.value, deal.currency)}</span>
      </div>
      <p className="mt-2 text-[11px] text-subtle">Updated {ago(deal.updatedAt)}</p>
    </div>
  );
}

function DraggableDeal({ deal, onOpen }: { deal: BoardDeal; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: deal.id, data: { stageId: deal.stageId } });
  return (
    <button
      ref={setNodeRef}
      type="button"
      onClick={onOpen}
      {...listeners}
      {...attributes}
      aria-label={`${deal.title}, ${formatMoney(deal.value, deal.currency)}. Open deal`}
      className={cn("block w-full touch-manipulation cursor-grab active:cursor-grabbing", isDragging && "opacity-30")}
    >
      <DealCardBody deal={deal} />
    </button>
  );
}

function Column({
  stage,
  onOpen,
  onAdd,
  canAdd,
}: {
  stage: BoardStage;
  onOpen: (d: BoardDeal) => void;
  onAdd: () => void;
  canAdd: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });
  return (
    <section className="flex w-72 shrink-0 flex-col rounded-xl bg-surface-muted/70 ring-1 ring-line" aria-label={stage.name}>
      <header className="flex items-center justify-between gap-2 px-3 pt-3 pb-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 truncate text-sm font-semibold text-ink">
            {stage.name}
            <span className="rounded-full bg-surface px-1.5 text-xs font-medium text-muted ring-1 ring-line">{stage.opportunities.length}</span>
          </h2>
          <p className="mt-0.5 text-xs text-muted tabular-nums">{formatMoney(stage.total, "INR")}</p>
        </div>
        {canAdd ? (
          <button type="button" onClick={onAdd} className="rounded-md p-1 text-muted hover:bg-surface hover:text-ink" aria-label={`Add deal to ${stage.name}`}>
            <Plus className="size-4" />
          </button>
        ) : null}
      </header>
      <div
        ref={setNodeRef}
        className={cn("flex min-h-24 flex-1 flex-col gap-2 rounded-b-xl p-2 transition-colors", isOver && "bg-brand-soft")}
      >
        {stage.opportunities.map((d) => (
          <DraggableDeal key={d.id} deal={d} onOpen={() => onOpen(d)} />
        ))}
        {stage.opportunities.length === 0 ? (
          <p className={cn("rounded-lg border border-dashed border-line-strong px-3 py-6 text-center text-xs text-subtle", isOver && "border-brand text-brand")}>
            Drop deals here
          </p>
        ) : null}
      </div>
    </section>
  );
}

function DealFields({
  contacts,
  stages,
  deal,
  defaultStageId,
  dealFields,
}: {
  contacts: ContactOption[];
  stages: BoardStage[];
  deal?: BoardDeal;
  defaultStageId?: string;
  dealFields: CustomFieldDef[];
}) {
  const [status, setStatus] = useState<DealStatus>(deal?.status ?? "open");
  return (
    <>
      <Field label="Deal name" name="title" defaultValue={deal?.title} required placeholder="Website + ads package" autoFocus={!deal} />
      <div>
        <Label htmlFor="deal-contact">Contact</Label>
        <Select id="deal-contact" name="contactId" defaultValue={deal?.contactId} required>
          {contacts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="deal-stage">Stage</Label>
          <Select id="deal-stage" name="stageId" defaultValue={deal?.stageId ?? defaultStageId}>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </div>
        <Field label="Value (₹)" name="value" type="number" min={0} step="1" defaultValue={deal?.value ?? 0} />
      </div>
      {deal ? (
        <>
          <div>
            <Label htmlFor="deal-status">Status</Label>
            <Select id="deal-status" name="status" value={status} onChange={(e) => setStatus(e.target.value as DealStatus)}>
              <option value="open">Open</option>
              <option value="won">Won</option>
              <option value="lost">Lost</option>
              <option value="abandoned">Abandoned</option>
            </Select>
          </div>
          {status === "lost" ? (
            <div>
              <Label htmlFor="deal-lost">Why was it lost?</Label>
              <Textarea id="deal-lost" name="lostReason" defaultValue={deal.lostReason ?? ""} rows={2} placeholder="Budget, timing, chose a competitor…" />
            </div>
          ) : null}
        </>
      ) : null}
      <CustomFieldsSection defs={dealFields} values={deal?.customFields} />
    </>
  );
}

export function Board({
  subAccountId,
  pipelineId,
  stages,
  contacts,
  toolbar,
  dealFields = [],
}: {
  subAccountId: string;
  pipelineId: string;
  stages: BoardStage[];
  contacts: ContactOption[];
  dealFields?: CustomFieldDef[];
  /** Left side of the row above the board (filters, hints). */
  toolbar?: ReactNode;
}) {
  const [columns, setColumns] = useState(stages);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selected, setSelected] = useState<BoardDeal | null>(null);
  const [addTo, setAddTo] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  useEffect(() => setColumns(stages), [stages]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
  );
  const activeDeal = useMemo(
    () => columns.flatMap((c) => c.opportunities).find((d) => d.id === activeId) ?? null,
    [columns, activeId],
  );

  function onDragStart(e: DragStartEvent) {
    setActiveId(String(e.active.id));
  }

  function onDragEnd(e: DragEndEvent) {
    setActiveId(null);
    const dealId = String(e.active.id);
    const from = e.active.data.current?.stageId as string | undefined;
    const to = e.over ? String(e.over.id) : null;
    if (!to || !from || to === from) return;

    const before = columns;
    const deal = before.flatMap((c) => c.opportunities).find((d) => d.id === dealId);
    if (!deal) return;
    const moved = { ...deal, stageId: to, updatedAt: new Date() };
    setColumns(
      before.map((c) => {
        if (c.id === from) {
          const opportunities = c.opportunities.filter((d) => d.id !== dealId);
          return { ...c, opportunities, total: c.total - deal.value };
        }
        if (c.id === to) return { ...c, opportunities: [moved, ...c.opportunities], total: c.total + deal.value };
        return c;
      }),
    );
    startTransition(async () => {
      const result = await moveOpportunityAction(subAccountId, dealId, to);
      if (result?.error) {
        setColumns(before);
        toast.error(result.error);
      }
    });
  }

  const canAdd = contacts.length > 0;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">{toolbar}</div>
        {canAdd && columns[0] ? (
          <Button onClick={() => setAddTo(columns[0]!.id)}>
            <Plus /> Add deal
          </Button>
        ) : null}
      </div>
      <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setActiveId(null)}>
        <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
          {columns.map((stage) => (
            <Column key={stage.id} stage={stage} onOpen={setSelected} onAdd={() => setAddTo(stage.id)} canAdd={canAdd} />
          ))}
        </div>
        <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" }}>
          {activeDeal ? (
            <div className="w-68">
              <DealCardBody deal={activeDeal} dragging />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <Sheet
        open={selected !== null}
        onOpenChange={(open) => !open && setSelected(null)}
        title={selected?.title ?? "Deal"}
        description={selected ? `${selected.contactName} · ${formatMoney(selected.value, selected.currency)}` : undefined}
      >
        {selected ? (
          <div className="space-y-6">
            <ActionForm
              key={selected.id}
              action={updateOpportunityAction.bind(null, subAccountId, selected.id)}
              className="space-y-4"
              onSuccess={() => setSelected(null)}
            >
              <DealFields contacts={contacts.length ? contacts : [{ id: selected.contactId, name: selected.contactName }]} stages={columns} deal={selected} dealFields={dealFields} />
              <SubmitButton className="w-full">Save deal</SubmitButton>
            </ActionForm>
            <div className="border-t border-line pt-4">
              <ActionForm action={deleteOpportunityAction.bind(null, subAccountId, selected.id)} onSuccess={() => setSelected(null)}>
                <SubmitButton variant="ghost" size="sm" className="text-danger hover:text-danger">
                  <Trash2 /> Delete deal
                </SubmitButton>
              </ActionForm>
            </div>
          </div>
        ) : null}
      </Sheet>

      <Dialog
        open={addTo !== null}
        onOpenChange={(open) => !open && setAddTo(null)}
        title="New deal"
        description="Every deal belongs to a contact."
      >
        <ActionForm action={createOpportunityAction.bind(null, subAccountId)} className="space-y-4" onSuccess={() => setAddTo(null)}>
          <input type="hidden" name="pipelineId" value={pipelineId} />
          <DealFields contacts={contacts} stages={columns} defaultStageId={addTo ?? undefined} dealFields={dealFields} />
          <div className="flex justify-end gap-2 pt-2">
            <SubmitButton>Add deal</SubmitButton>
          </div>
        </ActionForm>
      </Dialog>
    </>
  );
}
