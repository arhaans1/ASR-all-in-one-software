"use client";

import { templateKey, type LibraryTemplateFolder } from "@asr/core/library-client";
import { MEDIA_FOLDER_LABELS, MEDIA_FOLDERS, type MediaFolder } from "@asr/core/media-client";
import { ArrowDown, ArrowUp, ClipboardList, Folder, FolderPlus, Plus, Rocket, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Card, CardBody, Input } from "@/components/ui";
import { applyLibraryTemplateAction, saveLibraryTemplateAction, startDeliveryAction } from "./actions";
import { useUnsavedChanges } from "@/components/unsaved-changes";

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
const failed = <T,>(r: Result<T>): r is { error: string } => "error" in r;

/** No setup yet: copy a built-in starter or start blank. */
export function StartDelivery({ agencyId, starters }: { agencyId: string; starters: { key: string; label: string }[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const go = (starter: string | null) =>
    start(async () => {
      const res = await startDeliveryAction(agencyId, starter as "coaching_funnels" | null);
      if (failed(res)) return void toast.error(res.error);
      toast.success(starter ? "Starter copied. Change anything you like." : "Blank setup started");
      router.refresh();
    });
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {starters.map((s) => (
        <Card key={s.key}>
          <CardBody className="space-y-3">
            <Rocket className="size-6 text-brand" aria-hidden />
            <h2 className="font-semibold text-ink">{s.label}</h2>
            <p className="text-sm text-muted">A ready-made setup for coaching funnels: Library folders for ads, client assets, funnels, community assets, strategy, courses, nurture and onboarding. It becomes your own copy.</p>
            <Button type="button" disabled={pending} onClick={() => go(s.key)}>
              Copy this starter
            </Button>
          </CardBody>
        </Card>
      ))}
      <Card>
        <CardBody className="space-y-3">
          <Folder className="size-6 text-muted" aria-hidden />
          <h2 className="font-semibold text-ink">Start blank</h2>
          <p className="text-sm text-muted">No folders yet. Add your own.</p>
          <Button type="button" variant="secondary" disabled={pending} onClick={() => go(null)}>
            Start blank
          </Button>
        </CardBody>
      </Card>
    </div>
  );
}

const move = <T,>(list: T[], i: number, by: number) => {
  const next = [...list];
  const j = i + by;
  if (j < 0 || j >= next.length) return next;
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
};

/** Which file categories a folder collects automatically (a small checkbox list). */
function FilesPicker({ value, onChange, label }: { value: string[]; onChange: (v: string[]) => void; label: string }) {
  return (
    <details className="relative">
      <summary className="cursor-pointer list-none rounded-md border border-line px-2 py-1 text-xs text-muted hover:text-ink" aria-label={`Files filed into ${label}`}>
        {value.length ? `Files: ${value.map((v) => MEDIA_FOLDER_LABELS[v as MediaFolder] ?? v).join(", ")}` : "No auto-filing"}
      </summary>
      <fieldset className="absolute z-20 mt-1 w-52 space-y-1 rounded-xl border border-line bg-surface p-2 shadow-lg">
        <legend className="sr-only">Files filed into {label}</legend>
        {MEDIA_FOLDERS.map((c) => (
          <label key={c} className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={value.includes(c)} onChange={(e) => onChange(e.target.checked ? [...value, c] : value.filter((x) => x !== c))} /> {MEDIA_FOLDER_LABELS[c]}
          </label>
        ))}
      </fieldset>
    </details>
  );
}

/**
 * The Library folder template: tabs and the folders inside them, in order, with the file categories each collects,
 * the funnels' tab and the tab that shows the onboarding answers. Keys stay stable when a folder is renamed, so
 * accounts that already have the folder keep it.
 */
export function LibraryTemplateEditor({ agencyId, initial }: { agencyId: string; initial: LibraryTemplateFolder[] }) {
  const router = useRouter();
  const [folders, setFolders] = useState<LibraryTemplateFolder[]>(initial);
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  const [pending, start] = useTransition();
  const allKeys = () => folders.flatMap((t) => [t.key, ...(t.children ?? []).map((c) => c.key)]);
  const update = (next: LibraryTemplateFolder[]) => {
    setFolders(next);
    setDirty(true);
  };
  const setTab = (i: number, patch: Partial<LibraryTemplateFolder>) => update(folders.map((t, n) => (n === i ? { ...t, ...patch } : t)));
  const setChild = (i: number, j: number, patch: Partial<LibraryTemplateFolder>) => setTab(i, { children: (folders[i]!.children ?? []).map((c, n) => (n === j ? { ...c, ...patch } : c)) });
  const flagOnly = (i: number, flag: "funnels" | "responses", on: boolean) => update(folders.map((t, n) => ({ ...t, [flag]: n === i ? on : false })));

  const save = () =>
    start(async () => {
      const res = await saveLibraryTemplateAction(agencyId, folders);
      if (failed(res)) return void toast.error(res.error);
      setFolders(res.data);
      setDirty(false);
      toast.success("Library folders saved. New managed clients get them.");
      router.refresh();
    });
  const apply = () =>
    start(async () => {
      const res = await applyLibraryTemplateAction(agencyId);
      if (failed(res)) return void toast.error(res.error);
      toast.success(`Missing folders added to ${res.data} client ${res.data === 1 ? "account" : "accounts"}. Nothing was removed or renamed.`);
    });

  return (
    <div className="space-y-4">
      {!folders.length ? <p className="text-sm text-muted">No folders yet. New managed clients start with an empty Library.</p> : null}
      <ol className="space-y-3">
        {folders.map((t, i) => (
          <li key={t.key} className="rounded-xl border border-line p-3" data-testid={`template-tab-${t.key}`}>
            <div className="flex flex-wrap items-center gap-2">
              <Folder className="size-5 shrink-0 fill-brand-soft text-brand" aria-hidden />
              <Input aria-label="Tab name" value={t.name} onChange={(e) => setTab(i, { name: e.target.value })} className="h-8 min-w-0 grow basis-0 max-sm:basis-[calc(100%-1.75rem)] sm:max-w-xs" maxLength={80} />
              <FilesPicker label={t.name} value={t.files ?? []} onChange={(v) => setTab(i, { files: v })} />
              <label className="flex items-center gap-1 text-xs text-muted">
                <input type="checkbox" checked={!!t.funnels} onChange={(e) => flagOnly(i, "funnels", e.target.checked)} /> <Rocket className="size-3.5" /> Funnels go here
              </label>
              <label className="flex items-center gap-1 text-xs text-muted">
                <input type="checkbox" checked={!!t.responses} onChange={(e) => flagOnly(i, "responses", e.target.checked)} /> <ClipboardList className="size-3.5" /> Shows onboarding answers
              </label>
              <span className="ml-auto flex items-center gap-1">
                <Button type="button" variant="ghost" size="sm" aria-label={`Move ${t.name} up`} disabled={i === 0} onClick={() => update(move(folders, i, -1))}>
                  <ArrowUp />
                </Button>
                <Button type="button" variant="ghost" size="sm" aria-label={`Move ${t.name} down`} disabled={i === folders.length - 1} onClick={() => update(move(folders, i, 1))}>
                  <ArrowDown />
                </Button>
                <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${t.name}`} onClick={() => update(folders.filter((_, n) => n !== i))}>
                  <Trash2 />
                </Button>
              </span>
            </div>
            <ul className="mt-2 space-y-1.5 pl-3 sm:pl-7">
              {(t.children ?? []).map((c, j) => (
                <li key={c.key} className="flex flex-wrap items-center gap-2">
                  <Folder className="size-4 shrink-0 text-muted" aria-hidden />
                  <Input aria-label={`Folder name in ${t.name}`} value={c.name} onChange={(e) => setChild(i, j, { name: e.target.value })} className="h-8 min-w-0 grow basis-0 max-sm:basis-[calc(100%-1.5rem)] sm:max-w-xs" maxLength={80} />
                  <FilesPicker label={c.name} value={c.files ?? []} onChange={(v) => setChild(i, j, { files: v })} />
                  <span className="ml-auto flex items-center gap-1">
                    <Button type="button" variant="ghost" size="sm" aria-label={`Move ${c.name} up`} disabled={j === 0} onClick={() => setTab(i, { children: move(t.children ?? [], j, -1) })}>
                      <ArrowUp />
                    </Button>
                    <Button type="button" variant="ghost" size="sm" aria-label={`Move ${c.name} down`} disabled={j === (t.children ?? []).length - 1} onClick={() => setTab(i, { children: move(t.children ?? [], j, 1) })}>
                      <ArrowDown />
                    </Button>
                    <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${c.name}`} onClick={() => setTab(i, { children: (t.children ?? []).filter((_, n) => n !== j) })}>
                      <Trash2 />
                    </Button>
                  </span>
                </li>
              ))}
              <li>
                <Button type="button" variant="ghost" size="sm" onClick={() => setTab(i, { children: [...(t.children ?? []), { key: templateKey("New folder", allKeys()), name: "New folder" }] })}>
                  <FolderPlus /> Add a folder inside
                </Button>
              </li>
            </ul>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => update([...folders, { key: templateKey("New tab", allKeys()), name: `New tab ${folders.length + 1}` }])}>
          <Plus /> Add a tab
        </Button>
        <span className="ml-auto flex items-center gap-2">
          <Button type="button" variant="secondary" size="sm" disabled={pending || dirty} onClick={apply} title={dirty ? "Save first" : undefined}>
            Apply to existing accounts
          </Button>
          <Button type="button" size="sm" disabled={pending || !dirty} onClick={save}>
            Save folders
          </Button>
        </span>
      </div>
      <p className="text-xs text-muted">
        &quot;Apply to existing accounts&quot; adds folders an account is missing. It never removes, renames or moves anything, so files stay where they are.
      </p>
    </div>
  );
}
