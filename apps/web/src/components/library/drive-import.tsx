"use client";

import { bytesLabel } from "@asr/core/file-types";
import { ChevronRight, CloudDownload, File, Folder, Loader2, Search, TriangleAlert } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { driveBrowseAction, driveCancelAction, driveDisconnectAction, driveFilesAction, driveStartAction, driveStatusAction, type DriveFileRow, type DriveStatus } from "@/app/drive-actions";
import { Button, Input } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { Dialog } from "@/components/ui/overlay";

type Entry = Extract<Awaited<ReturnType<typeof driveBrowseAction>>, { ok: true }>["data"]["entries"][number];
type Import = DriveStatus["imports"][number];
type Place = { id: string; name: string };
type Tab = "mine" | "shared" | "drives";
const TABS: [Tab, string][] = [
  ["mine", "My Drive"],
  ["shared", "Shared with me"],
  ["drives", "Shared drives"],
];
const LIVE = new Set(["queued", "scanning", "copying"]);

/**
 * "Import from Google Drive" (docs/DRIVE-IMPORT.md): connect one of the team's Google accounts, pick files or folders, and
 * follow the copy. The copying happens on the server, so the page (or the computer) can be closed.
 */
export function DriveImportButton({ subAccountId, folderId, folderName }: { subAccountId: string; folderId: string | null; folderName: string | null }) {
  const router = useRouter();
  const params = useSearchParams();
  // Back from Google's screen: open again where they left off.
  const back = params.get("drive");
  const [open, setOpen] = useState(back === "connected");
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const copied = useRef(new Map<string, number>());

  const load = useCallback(async () => {
    const res = await driveStatusAction(subAccountId).catch(() => null);
    if (!res) return;
    if (!res.ok) return setError(res.error);
    setError(null);
    setStatus(res.data);
    // New files in the Library: show them (nothing on the first look).
    let fresh = false;
    for (const i of res.data.imports) {
      const before = copied.current.get(i.id);
      if (before !== undefined && i.files.copied > before) fresh = true;
      copied.current.set(i.id, i.files.copied);
    }
    if (fresh) router.refresh();
  }, [router, subAccountId]);

  useEffect(() => {
    if (!back) return;
    const msg = params.get("msg");
    if (back === "connected") toast.success("Google Drive connected.");
    else if (back === "error") toast.error(msg ?? "Google Drive couldn't be connected. Please try again.");
    const url = new URL(window.location.href);
    url.searchParams.delete("drive");
    url.searchParams.delete("msg");
    window.history.replaceState(null, "", url);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on the way back from Google
  }, []);
  const live = !!status?.imports.some((i) => LIVE.has(i.status));
  useEffect(() => {
    if (!open && !live) return;
    const first = window.setTimeout(() => void load(), 0);
    const timer = live ? window.setInterval(() => void load(), open ? 3000 : 15_000) : null;
    return () => {
      window.clearTimeout(first);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [open, live, load]);

  const connection = status?.connection ?? null;
  const connect = `/api/google-drive/start?sub=${subAccountId}${folderId ? `&folder=${folderId}` : ""}`;
  const choose = picking || (!!status && status.imports.length === 0);

  return (
    <>
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)}>
        {live ? <Loader2 className="animate-spin" /> : <CloudDownload />} <span className="sm:hidden">Drive</span>
        <span className="hidden sm:inline">Import from Google Drive</span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen} wide title="Import from Google Drive" description="Copies files and whole folders into this Library, folders inside folders included. It runs on the server: you can close this window or your computer.">
        {error ? (
          <p className="text-sm text-danger">{error}</p>
        ) : !status ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </p>
        ) : (
          <div className="space-y-5">
            {!connection || connection.error ? (
              <div className="space-y-3 rounded-lg border border-line p-4">
                <p className="text-sm text-ink">{connection?.error ?? "Connect one of the team's Google accounts. This app can only read its files, never change or delete them."}</p>
                {/* A full page load: Google's consent screen. */}
                <a href={connect} className={buttonClass("primary", "sm")}>
                  Connect Google Drive
                </a>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
                <span>
                  Connected as <span className="text-ink">{connection.email}</span>
                </span>
                <button
                  type="button"
                  className="text-xs hover:text-danger"
                  onClick={async () => {
                    if (!confirm("Disconnect this Google account? Imports that are still running stop; files already copied stay.")) return;
                    const res = await driveDisconnectAction(subAccountId);
                    if (!res.ok) return void toast.error(res.error);
                    void load();
                  }}
                >
                  Disconnect
                </button>
              </div>
            )}
            {connection && !connection.error && choose ? (
              <Picker
                subAccountId={subAccountId}
                folderId={folderId}
                folderName={folderName}
                onCancel={status.imports.length ? () => setPicking(false) : undefined}
                onStarted={() => {
                  setPicking(false);
                  void load();
                }}
              />
            ) : null}
            {!choose || !connection || connection.error ? (
              <>
                {connection && !connection.error ? (
                  <Button type="button" size="sm" onClick={() => setPicking(true)}>
                    <CloudDownload /> New import
                  </Button>
                ) : null}
                <ul className="space-y-3">
                  {status.imports.map((i) => (
                    <ImportRow key={i.id} subAccountId={subAccountId} item={i} onChange={load} />
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        )}
      </Dialog>
    </>
  );
}

function Picker({ subAccountId, folderId, folderName, onStarted, onCancel }: { subAccountId: string; folderId: string | null; folderName: string | null; onStarted: () => void; onCancel?: () => void }) {
  const [tab, setTab] = useState<Tab>("mine");
  const [trail, setTrail] = useState<Place[]>([]);
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState<{ key: string; entries: Entry[]; next: string | null; error?: string } | null>(null);
  const [more, setMore] = useState(false);
  const [starting, setStarting] = useState(false);
  const [picked, setPicked] = useState<Map<string, Entry>>(new Map());

  const here = trail.at(-1);
  const key = here ? `f:${here.id}` : search ? `s:${search}` : tab;
  const viewOf = useCallback(
    (k: string) => (k.startsWith("f:") ? { folderId: k.slice(2) } : k.startsWith("s:") ? { search: k.slice(2) } : k === "mine" ? { folderId: "root" } : { view: k as "shared" | "drives" }),
    [],
  );
  useEffect(() => {
    let off = false;
    void driveBrowseAction(subAccountId, viewOf(key))
      .catch(() => ({ ok: false as const, error: "Couldn't open Google Drive. Check your connection and try again." }))
      .then((res) => {
        if (!off) setPage(res.ok ? { key, ...res.data } : { key, entries: [], next: null, error: res.error });
      });
    return () => {
      off = true;
    };
  }, [key, subAccountId, viewOf]);
  const shown = page?.key === key ? page : null;

  const toggle = (e: Entry) =>
    setPicked((p) => {
      const n = new Map(p);
      if (!n.delete(e.id)) n.set(e.id, e);
      return n;
    });
  const loadMore = async () => {
    if (!shown?.next) return;
    setMore(true);
    const res = await driveBrowseAction(subAccountId, viewOf(key), shown.next).catch(() => null);
    setMore(false);
    if (!res?.ok) return void toast.error(res?.error ?? "Couldn't load more.");
    setPage((p) => (p?.key === key ? { key, entries: [...p.entries, ...res.data.entries], next: res.data.next } : p));
  };
  const start = async () => {
    setStarting(true);
    const res = await driveStartAction(subAccountId, { folderId, sources: [...picked.values()].map(({ id, name, folder }) => ({ id, name, folder })) }).catch(() => null);
    setStarting(false);
    if (!res?.ok) return void toast.error(res?.error ?? "The import couldn't start. Please try again.");
    toast.success("Import started.");
    onStarted();
  };
  const open = (e: Entry) => setTrail((t) => [...t, { id: e.id, name: e.name }]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Where to look" className="flex gap-1">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={!search && tab === id}
              className={cn("rounded-md px-2 py-1 text-sm", !search && tab === id ? "bg-brand-soft font-medium text-brand" : "text-muted hover:bg-surface-muted hover:text-ink")}
              onClick={() => (setTab(id), setTrail([]), setSearch(""), setTyped(""))}
            >
              {label}
            </button>
          ))}
        </div>
        <form
          className="relative min-w-40 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            setTrail([]);
            setSearch(typed.trim());
          }}
        >
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Search Google Drive" placeholder="Search Drive by name" className="h-8 pl-8" />
        </form>
      </div>
      {trail.length ? (
        <nav aria-label="Drive folder" className="flex flex-wrap items-center gap-1 text-sm">
          <button type="button" className="text-muted hover:text-ink" onClick={() => setTrail([])}>
            {search ? "Search" : TABS.find(([t]) => t === tab)![1]}
          </button>
          {trail.map((f, i) => (
            <span key={`${f.id}-${i}`} className="flex items-center gap-1">
              <ChevronRight className="size-3.5 text-subtle" aria-hidden />
              <button type="button" className={i === trail.length - 1 ? "font-medium text-ink" : "text-muted hover:text-ink"} onClick={() => setTrail(trail.slice(0, i + 1))}>
                {f.name}
              </button>
            </span>
          ))}
        </nav>
      ) : null}
      <div className="h-72 overflow-y-auto rounded-lg border border-line" aria-busy={!shown}>
        {!shown ? (
          <p className="flex items-center gap-2 p-4 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </p>
        ) : shown.error ? (
          <p className="p-4 text-sm text-danger">{shown.error}</p>
        ) : shown.entries.length === 0 ? (
          <p className="p-4 text-sm text-muted">Nothing here.</p>
        ) : (
          <ul>
            {shown.entries.map((e) => (
              <li key={e.id} className="flex items-center gap-3 border-b border-line px-3 py-2 text-sm last:border-0">
                <input type="checkbox" className="size-4 shrink-0" checked={picked.has(e.id)} disabled={!!e.skip} onChange={() => toggle(e)} aria-label={`Pick ${e.name}`} />
                {e.folder ? <Folder className="size-4 shrink-0 text-brand" aria-hidden /> : <File className="size-4 shrink-0 text-muted" aria-hidden />}
                {e.folder ? (
                  <button type="button" className="min-w-0 flex-1 truncate text-left text-ink hover:underline" onClick={() => open(e)}>
                    {e.name}
                  </button>
                ) : (
                  <span className={cn("min-w-0 flex-1 truncate", e.skip ? "text-muted" : "text-ink")}>{e.name}</span>
                )}
                <span className="shrink-0 text-xs text-muted" title={e.skip ?? undefined}>
                  {e.skip ? "Can't be copied" : e.savedAs ? `Saved as ${e.savedAs}` : e.sizeBytes !== null ? bytesLabel(e.sizeBytes) : ""}
                </span>
              </li>
            ))}
            {shown.next ? (
              <li className="p-2 text-center">
                <Button type="button" variant="ghost" size="sm" disabled={more} onClick={loadMore}>
                  {more ? <Loader2 className="animate-spin" /> : null} Show more
                </Button>
              </li>
            ) : null}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">
          {picked.size ? `${picked.size} picked. ` : "Pick files, or a folder to take everything in it. "}
          Goes into {folderName ? <span className="text-ink">{folderName}</span> : "the top of the Library"}.
        </p>
        <div className="flex gap-2">
          {onCancel ? (
            <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
              Back
            </Button>
          ) : null}
          <Button type="button" size="sm" disabled={!picked.size || starting} onClick={start}>
            {starting ? <Loader2 className="animate-spin" /> : null} Import
          </Button>
        </div>
      </div>
    </div>
  );
}

const STATUS: Record<Import["status"], string> = { queued: "Waiting to start", scanning: "Looking through the folders", copying: "Copying", done: "Finished", failed: "Stopped by a problem", cancelled: "Stopped" };

function ImportRow({ subAccountId, item, onChange }: { subAccountId: string; item: Import; onChange: () => void }) {
  const [rows, setRows] = useState<DriveFileRow[] | null>(null);
  const live = LIVE.has(item.status);
  const { files, bytes } = item;
  const pct = item.status === "done" ? 100 : bytes.total ? Math.min(99, Math.floor((bytes.done / bytes.total) * 100)) : 0;
  const names = item.sources.map((s) => s.name);
  const problems = files.skipped + files.failed;
  const showProblems = async () => {
    if (rows) return setRows(null);
    const res = await driveFilesAction(subAccountId, item.id);
    if (!res.ok) return void toast.error(res.error);
    setRows(res.data);
  };
  return (
    <li className="space-y-2 rounded-lg border border-line p-3 text-sm" data-testid="drive-import" data-status={item.status}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-medium text-ink" title={names.join(", ")}>
            {names.slice(0, 3).join(", ")}
            {names.length > 3 ? ` and ${names.length - 3} more` : ""}
          </p>
          <p className="text-xs text-muted">
            {STATUS[item.status]}
            {item.status === "scanning" && files.total ? `: ${files.total} files so far` : ""}
            {item.status === "copying" ? `: ${pct}% · ${bytesLabel(bytes.done)} of ${bytesLabel(bytes.total)}` : ""}
          </p>
        </div>
        {live ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={async () => {
              if (!confirm("Stop this import? Files already copied stay.")) return;
              const res = await driveCancelAction(subAccountId, item.id);
              if (!res.ok) toast.error(res.error);
              onChange();
            }}
          >
            Stop
          </Button>
        ) : null}
      </div>
      {live ? (
        <div className="h-1.5 overflow-hidden rounded-full bg-surface-muted" role="progressbar" aria-label="Import progress" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-full bg-brand transition-[width]" style={{ width: `${pct}%` }} />
        </div>
      ) : null}
      {item.waiting ? (
        <p className="flex items-center gap-1.5 text-xs text-warning">
          <TriangleAlert className="size-3.5" aria-hidden /> No answer from the import server yet. The import starts by itself once it&apos;s running.
        </p>
      ) : null}
      {item.error ? <p className="text-xs text-danger">{item.error}</p> : null}
      {files.total ? (
        <p className="text-xs text-muted">
          {files.copied} copied · {files.skipped} skipped{files.failed ? ` · ${files.failed} failed` : ""}
          {files.left ? ` · ${files.left} left` : ""}
          {problems ? (
            <button type="button" className="ml-2 font-medium text-brand hover:underline" aria-expanded={!!rows} onClick={showProblems}>
              {rows ? "Hide reasons" : "See why"}
            </button>
          ) : null}
        </p>
      ) : item.status === "done" ? (
        <p className="text-xs text-muted">There were no files in there.</p>
      ) : null}
      {rows ? (
        <ul className="max-h-48 space-y-1 overflow-y-auto border-t border-line pt-2 text-xs">
          {rows.map((r, i) => (
            <li key={i}>
              <span className="text-ink">
                {r.folder ? `${r.folder}/` : ""}
                {r.name}
              </span>{" "}
              <span className={r.status === "failed" ? "text-danger" : "text-muted"}>{r.reason}</span>
            </li>
          ))}
          {rows.length < problems ? (
            <li>
              <button
                type="button"
                className="font-medium text-brand hover:underline"
                onClick={async () => {
                  const res = await driveFilesAction(subAccountId, item.id, rows.length);
                  if (res.ok) setRows([...rows, ...res.data]);
                }}
              >
                Show more
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}
