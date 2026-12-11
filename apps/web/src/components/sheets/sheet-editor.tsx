"use client";

import { mergeSheetSnapshots } from "@asr/core/sheet-merge";
import { cleanWorkbook, sheetCommentPlaces, stableJson, type SheetCommentThreadView, type Workbook } from "@asr/core/sheet-format";
import { AlertTriangle, Check, Download, Eye, FileSpreadsheet, FileText, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  addSheetCommentAction,
  deleteSheetCommentAction,
  editSheetCommentAction,
  loadSheetAction,
  resolveSheetCommentAction,
  saveSheetAction,
  sheetCommentsAction,
  sheetRevisionAction,
} from "@/app/s/[subAccountId]/sheets/actions";
import { Badge, buttonClass } from "@/components/ui";
import { DropdownItem, DropdownMenu } from "@/components/ui/overlay";
import { cn } from "@/components/ui/cn";
import { gunzipBase64Json, gzipJson } from "@/lib/sheet-transfer";
import type { CommentBridge, UniverHandle } from "./univer-host";
import { useTabTitle } from "@/lib/tab-title";

type Status = "saved" | "dirty" | "saving" | "error";



/** Fired by the top bar's Download menu; the editor saves what's on screen first, then downloads. */
export const SHEET_DOWNLOAD_EVENT = "asr:sheet-download";

/** The sheet's Download menu, for the page's top bar (next to Version history, as on a doc). */
export function SheetDownloadMenu() {
  const fire = (format: "xlsx" | "csv") => window.dispatchEvent(new CustomEvent(SHEET_DOWNLOAD_EVENT, { detail: { format } }));
  return (
    <DropdownMenu
      trigger={
        <button type="button" className={buttonClass("ghost", "sm")}>
          <Download /> Download
        </button>
      }
    >
      <DropdownItem onSelect={() => fire("xlsx")}>
        <FileSpreadsheet /> Excel (.xlsx)
      </DropdownItem>
      <DropdownItem onSelect={() => fire("csv")}>
        <FileText /> CSV (this tab)
      </DropdownItem>
    </DropdownMenu>
  );
}
/** New sheets are "Untitled sheet" (older ones "Untitled spreadsheet"): shown as an empty title box. */
const isUntitled = (t: string) => t === "Untitled sheet" || t === "Untitled spreadsheet";
export type SheetEditorSheet = { id: string; title: string; data: Workbook; revision: number; editedAt: string; updatedByName: string | null };
export type SheetEditorComments = {
  threads: SheetCommentThreadView[];
  stamp: string;
  user: { id: string; name: string };
  people: { id: string; name: string }[];
  canComment: boolean;
};

const SAVE_IDLE_MS = 1500;
const SAVE_MAX_WAIT_MS = 10_000;
const POLL_MS = 10_000;

function ago(iso: string, now: number) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(iso).toLocaleDateString("en-IN", { dateStyle: "medium" });
}

/**
 * A spreadsheet in Univer (docs/SHEETS.md "Conflict-safe editing"). Changes save by themselves a moment after you stop
 * (Ctrl/Cmd+S saves now). Every save names the revision it was made on; when someone else saved in between, their
 * sheet is merged into yours cell by cell (yours wins on cells you both changed) and saved again. Other people's saves
 * show up within 10 seconds while you have nothing unsaved.
 */
export function SheetEditor({ subAccountId, sheet, canEdit, comments }: { subAccountId: string; sheet: SheetEditorSheet; canEdit: boolean; comments: SheetEditorComments }) {
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<UniverHandle | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [title, setTitle] = useState(isUntitled(sheet.title) ? "" : sheet.title);
  useTabTitle(title.trim() || "Untitled sheet");
  const [status, setStatus] = useState<Status>("saved");
  const [notice, setNotice] = useState<string | null>(null);
  const [lastEdit, setLastEdit] = useState({ at: sheet.editedAt, by: sheet.updatedByName });
  const [now, setNow] = useState(() => Date.now());
  const revision = useRef(sheet.revision);
  /** The workbook as last saved or loaded: the base of a merge, and what "nothing changed" compares with. */
  const base = useRef<Workbook>(sheet.data);
  const baseJson = useRef(stableJson(sheet.data));
  const dirty = useRef(false);
  const pendingTitle = useRef<string | undefined>(undefined);
  const inFlight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const firstDirtyAt = useRef<number | null>(null);
  /** Comment threads as last loaded, and the stamp that changes when anyone comments. */
  const commentStamp = useRef(comments.stamp);
  const lastTouch = useRef(0);

  const load = useCallback(async () => {
    const res = await loadSheetAction(subAccountId, sheet.id).catch(() => null);
    if (!res?.ok) return null;
    return { ...res, data: cleanWorkbook(await gunzipBase64Json<unknown>(res.data)) };
  }, [subAccountId, sheet.id]);

  const flush = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current);
    const h = handle.current;
    if (inFlight.current || !canEdit || !h) return;
    if (!dirty.current && pendingTitle.current === undefined) return;
    let mine: Workbook | undefined;
    let places: string | null = null;
    if (dirty.current) {
      try {
        const snap = h.snapshot();
        places = JSON.stringify(sheetCommentPlaces(snap));
        mine = cleanWorkbook(snap);
      } catch (error) {
        setStatus("error");
        setNotice(error instanceof Error ? error.message : "This sheet can't be saved.");
        return;
      }
    }
    dirty.current = false;
    firstDirtyAt.current = null;
    const mineJson = mine ? stableJson(mine) : null;
    const dataChanged = mine && mineJson !== baseJson.current;
    const sendTitle = pendingTitle.current;
    pendingTitle.current = undefined;
    if (!dataChanged && sendTitle === undefined) return setStatus("saved");
    inFlight.current = true;
    setStatus("saving");
    const form = new FormData();
    form.set("baseRevision", String(revision.current));
    if (sendTitle !== undefined) form.set("title", sendTitle);
    if (dataChanged && mine) {
      form.set("data", await gzipJson(mine));
      if (places && places !== "{}") form.set("commentPlaces", places);
    }
    const res = await saveSheetAction(subAccountId, sheet.id, form).catch(() => ({ ok: false as const, error: "Couldn't save. Check your connection; we'll keep trying." }));
    inFlight.current = false;
    if (res.ok) {
      revision.current = res.revision;
      if (dataChanged && mine) {
        base.current = mine;
        baseJson.current = mineJson!;
      }
      setLastEdit((e) => (e.at === res.editedAt ? e : { at: res.editedAt, by: "you" }));
      if (dirty.current || pendingTitle.current !== undefined) return void flush();
      return setStatus("saved");
    }
    if (sendTitle !== undefined && pendingTitle.current === undefined) pendingTitle.current = sendTitle;
    if (dataChanged) dirty.current = true;
    if ("conflictRevision" in res && res.conflictRevision) {
      // Someone else saved: merge their sheet into ours, show the result, and save it.
      const theirs = await load();
      if (theirs && handle.current) {
        const current = dirty.current ? cleanWorkbook(handle.current.snapshot()) : base.current;
        const { data, conflicts } = mergeSheetSnapshots(base.current, current, theirs.data);
        handle.current.replace(data);
        base.current = theirs.data;
        baseJson.current = stableJson(theirs.data);
        revision.current = theirs.revision;
        dirty.current = true;
        setNotice(
          `${theirs.updatedByName ?? "Someone"} changed this sheet while you were editing. Their changes are merged in` +
            (conflicts ? `; on ${conflicts} ${conflicts === 1 ? "cell" : "cells"} you both changed, yours were kept.` : "."),
        );
        return void flush();
      }
    }
    setStatus("error");
    if (res.error && !/connection/.test(res.error)) setNotice(res.error);
    timer.current = setTimeout(() => void flush(), 5000);
  }, [subAccountId, sheet.id, canEdit, load]);

  const queue = useCallback(() => {
    if (!canEdit) return;
    setStatus((s) => (s === "saving" ? s : "dirty"));
    firstDirtyAt.current ??= Date.now();
    clearTimeout(timer.current);
    const waited = Date.now() - firstDirtyAt.current;
    timer.current = setTimeout(() => void flush(), waited > SAVE_MAX_WAIT_MS ? 0 : SAVE_IDLE_MS);
  }, [flush, canEdit]);

  // Univer loads in the browser only, after the page shows.
  useEffect(() => {
    let disposed = false;
    import("./univer-host")
      .then(({ mountUniver }) => {
        if (disposed || !host.current) return;
        const fail = (res: { ok: boolean; error?: string } | null) => {
          if (res?.ok) return;
          const message = res && "error" in res && res.error ? res.error : "Couldn't save the comment. Check your connection.";
          setNotice(message);
          throw new Error(message);
        };
        // After one's own comment: the new stamp, so the next check doesn't reload for it.
        const settle = () => void sheetCommentsAction(subAccountId, sheet.id).then((r) => r.ok && (commentStamp.current = r.stamp)).catch(() => undefined);
        const bridge: CommentBridge = {
          user: comments.user,
          people: comments.people,
          canComment: comments.canComment,
          threads: comments.threads,
          async add(c) {
            const res = await addSheetCommentAction(subAccountId, sheet.id, c).catch(() => null);
            fail(res);
            settle();
            return res as { ok: true; id: string; threadId: string };
          },
          async edit(id, body) {
            fail(await editSheetCommentAction(subAccountId, id, body).catch(() => null));
            settle();
          },
          async resolve(id, resolved) {
            fail(await resolveSheetCommentAction(subAccountId, id, resolved).catch(() => null));
            settle();
          },
          async remove(id) {
            fail(await deleteSheetCommentAction(subAccountId, id).catch(() => null));
            settle();
          },
        };
        handle.current = mountUniver(host.current, sheet.data, {
          editable: canEdit,
          onChange: () => {
            dirty.current = true;
            queue();
          },
          comments: bridge,
        });
        setReady(true);
      })
      .catch((error: unknown) => {
        console.error(error);
        setFailed(true);
      });
    return () => {
      disposed = true;
      handle.current?.dispose();
      handle.current = null;
    };
    // The editor mounts once per sheet (the page keys it by id); later data arrives through replace().
  }, []);

  // Ctrl/Cmd+S saves now; leaving with unsaved changes asks first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flush();
      }
    };
    const onLeave = (e: BeforeUnloadEvent) => {
      if (dirty.current || pendingTitle.current !== undefined || inFlight.current) e.preventDefault();
    };
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeunload", onLeave);
      clearInterval(tick);
      void flush();
    };
  }, [flush]);

  // Other people's saves: shown in place when nothing here is waiting to save (otherwise the next save merges them).
  const refresh = useCallback(async () => {
    if (document.hidden || inFlight.current || dirty.current || pendingTitle.current !== undefined || !handle.current) return;
    const res = await sheetRevisionAction(subAccountId, sheet.id).catch(() => null);
    if (!res?.ok) return;
    const sheetChanged = res.revision !== revision.current;
    // New comments from others show when you've paused (a reload would drop a comment you're typing).
    const commentsChanged = res.comments !== commentStamp.current && Date.now() - lastTouch.current > 5000;
    if (!sheetChanged && !commentsChanged) return;
    const [theirs, notes] = await Promise.all([sheetChanged ? load() : Promise.resolve(null), commentsChanged ? sheetCommentsAction(subAccountId, sheet.id).catch(() => null) : Promise.resolve(null)]);
    if (inFlight.current || dirty.current || !handle.current) return;
    if (notes?.ok) commentStamp.current = notes.stamp;
    if (!theirs) {
      if (notes?.ok) handle.current.replace(base.current, notes.threads);
      return;
    }
    handle.current.replace(theirs.data, notes?.ok ? notes.threads : undefined);
    base.current = theirs.data;
    baseJson.current = stableJson(theirs.data);
    revision.current = theirs.revision;
    setTitle(isUntitled(theirs.title) ? "" : theirs.title);
    setLastEdit({ at: theirs.editedAt, by: theirs.updatedByName });
  }, [subAccountId, sheet.id, load]);

  useEffect(() => {
    const el = host.current;
    const touch = () => (lastTouch.current = Date.now());
    el?.addEventListener("pointerdown", touch, true);
    el?.addEventListener("keydown", touch, true);
    const every = setInterval(() => void refresh(), POLL_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      el?.removeEventListener("pointerdown", touch, true);
      el?.removeEventListener("keydown", touch, true);
      clearInterval(every);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  /** Downloads what's on screen: unsaved changes are saved first (the file is made from the saved sheet). */
  const download = useCallback(
    async (format: "xlsx" | "csv") => {
      const settle = async () => {
        for (let i = 0; i < 100 && inFlight.current; i++) await new Promise((r) => setTimeout(r, 100));
      };
      await settle();
      await flush();
      await settle();
      const tab = format === "csv" ? handle.current?.activeTab() : null;
      const q = new URLSearchParams({ format, ...(tab ? { tab } : {}) });
      window.location.assign(`/s/${subAccountId}/sheets/${sheet.id}/export?${q}`);
    },
    [flush, subAccountId, sheet.id],
  );

  // The page's top bar has the Download menu (SheetDownloadMenu, in the same place as a doc's); it asks the editor.
  useEffect(() => {
    const onDownload = (e: Event) => {
      const format = (e as CustomEvent<{ format: "xlsx" | "csv" }>).detail?.format;
      if (format === "xlsx" || format === "csv") void download(format);
    };
    window.addEventListener(SHEET_DOWNLOAD_EVENT, onDownload);
    return () => window.removeEventListener(SHEET_DOWNLOAD_EVENT, onDownload);
  }, [download]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        {canEdit ? (
          <input
            value={title}
            maxLength={200}
            aria-label="Title"
            placeholder="Untitled sheet"
            className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 py-1 text-lg font-semibold text-ink outline-none hover:border-line focus:border-brand"
            onChange={(e) => {
              setTitle(e.target.value);
              pendingTitle.current = e.target.value.trim() || "Untitled sheet";
              queue();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
          />
        ) : (
          <h1 className="min-w-0 flex-1 truncate px-2 py-1 text-lg font-semibold text-ink">{title || "Untitled sheet"}</h1>
        )}
        <div className="flex items-center gap-2 px-1 text-xs text-muted" aria-live="polite">
          {!canEdit ? (
            <Badge>
              <Eye className="mr-1 inline size-3" />
              View only
            </Badge>
          ) : status === "saving" ? (
            <span className="inline-flex items-center gap-1">
              <Loader2 className="size-3 animate-spin" /> Saving…
            </span>
          ) : status === "dirty" ? (
            <span>Unsaved changes</span>
          ) : status === "error" ? (
            <span className="inline-flex items-center gap-1 text-warning">
              <AlertTriangle className="size-3" /> Not saved yet. Retrying…
            </span>
          ) : (
            <span className="inline-flex items-center gap-1" data-testid="sheet-saved">
              <Check className="size-3" /> Saved
            </span>
          )}
          <span>
            {lastEdit.by ? `Edited by ${lastEdit.by}` : "Edited"} {ago(lastEdit.at, now)}
          </span>
        </div>
      </div>
      {notice ? (
        <div role="status" className="mb-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-muted px-4 py-2 text-sm text-ink">
          <span>{notice}</span>
          <button type="button" className="text-xs text-muted hover:text-ink" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      ) : null}
      <div className="relative min-h-[32rem] flex-1 overflow-hidden rounded-lg border border-line bg-white">
        <div ref={host} data-testid="sheet-grid" className={cn("absolute inset-0", !ready && "invisible")} />
        {!ready ? (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-muted">
            {failed ? (
              "The spreadsheet couldn't load. Reload the page to try again."
            ) : (
              <span className="inline-flex items-center gap-2">
                <Loader2 className="size-4 animate-spin" /> Loading spreadsheet…
              </span>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
