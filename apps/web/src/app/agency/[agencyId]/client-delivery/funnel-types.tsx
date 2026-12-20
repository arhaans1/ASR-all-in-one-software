"use client";

import { missingBuiltinFunnelTypes, type FunnelTypeChoice } from "@asr/core/project-templates";
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, ListChecks, Plus } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button } from "@/components/ui";
import { addBuiltinFunnelTypeAction, archiveFunnelTypeAction, reorderFunnelTypesAction } from "./actions";

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
const failed = <T,>(r: Result<T>): r is { error: string } => "error" in r;

/**
 * The agency's funnel types (docs/ONBOARDING-REVAMP.md §9): order, archive / restore, and a link to each type's task
 * template. Until the agency changes something it's the built-in list; the first change copies it. Built-in types the
 * agency's own copy doesn't have (added to the built-in list later) can be added back.
 */
export function FunnelTypesList({ agencyId, types, customised }: { agencyId: string; types: FunnelTypeChoice[]; customised: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [list, setList] = useState(types);
  const live = list.filter((t) => !t.archived);
  const archived = list.filter((t) => t.archived);
  const missing = customised ? missingBuiltinFunnelTypes(list) : [];

  const run = (fn: () => Promise<Result<null>>, done: string) =>
    start(async () => {
      const res = await fn();
      if (failed(res)) {
        setList(types);
        return void toast.error(res.error);
      }
      toast.success(done);
      router.refresh();
    });
  const moveTo = (i: number, by: number) => {
    const next = [...live];
    const j = i + by;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j]!, next[i]!];
    setList([...next, ...archived]);
    run(() => reorderFunnelTypesAction(agencyId, next.map((t) => t.key)), "Order saved.");
  };
  const archive = (t: FunnelTypeChoice, on: boolean) => run(() => archiveFunnelTypeAction(agencyId, t.key, on), on ? `${t.name} archived. Accounts already on it keep it.` : `${t.name} is back.`);

  const row = (t: FunnelTypeChoice, i: number) => (
    <li key={t.key} className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-3" data-testid={`funnel-type-${t.key}`}>
      <div className="min-w-0 flex-1 basis-56">
        <p className="font-medium text-ink">{t.name}</p>
        <p className="text-xs text-muted">
          Launches “{t.projectName}” · {t.taskCount} tasks after onboarding
        </p>
      </div>
      <span className="flex items-center gap-1">
        {!t.archived ? (
          <>
            <Button type="button" variant="ghost" size="sm" aria-label={`Move ${t.name} up`} disabled={pending || i === 0} onClick={() => moveTo(i, -1)}>
              <ArrowUp />
            </Button>
            <Button type="button" variant="ghost" size="sm" aria-label={`Move ${t.name} down`} disabled={pending || i === live.length - 1} onClick={() => moveTo(i, 1)}>
              <ArrowDown />
            </Button>
          </>
        ) : null}
        <Link href={`/agency/${agencyId}/client-delivery/funnel-types/${t.key}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium text-ink hover:bg-surface-muted">
          <ListChecks className="size-4" /> Edit tasks
        </Link>
        {t.archived ? (
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => archive(t, false)}>
            <ArchiveRestore /> Restore
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="sm" aria-label={`Archive ${t.name}`} disabled={pending || live.length === 1} onClick={() => archive(t, true)}>
            <Archive />
          </Button>
        )}
      </span>
    </li>
  );

  return (
    <div className="space-y-3">
      {!customised ? <Badge>Built-in list: your first change makes it your own copy</Badge> : null}
      <ol className="space-y-2">{live.map(row)}</ol>
      {missing.length ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted" data-testid="missing-builtin-funnel-types">
          <span>Built-in types not in your list:</span>
          {missing.map((t) => (
            <Button key={t.key} type="button" variant="secondary" size="sm" disabled={pending} onClick={() => run(() => addBuiltinFunnelTypeAction(agencyId, t.key), `${t.name} added.`)}>
              <Plus /> Add {t.name}
            </Button>
          ))}
        </div>
      ) : null}
      {archived.length ? (
        <details>
          <summary className="cursor-pointer text-sm text-muted">Archived ({archived.length})</summary>
          <ul className="mt-2 space-y-2">{archived.map(row)}</ul>
        </details>
      ) : null}
    </div>
  );
}
