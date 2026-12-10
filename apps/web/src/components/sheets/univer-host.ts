"use client";

/**
 * The Univer spreadsheet UI (docs/SHEETS.md "Engine"): open-source presets only (Apache-2.0). Loaded on demand by
 * SheetEditor, so its code and styles reach the browser only when a sheet is opened.
 */
import "@univerjs/preset-sheets-core/lib/index.css";
import "@univerjs/preset-sheets-sort/lib/index.css";
import "@univerjs/preset-sheets-filter/lib/index.css";
import "@univerjs/preset-sheets-find-replace/lib/index.css";
import "@univerjs/preset-sheets-conditional-formatting/lib/index.css";
import "@univerjs/preset-sheets-data-validation/lib/index.css";
import "@univerjs/preset-sheets-hyper-link/lib/index.css";
import "@univerjs/preset-sheets-thread-comment/lib/index.css";
import { UniverSheetsConditionalFormattingPreset } from "@univerjs/preset-sheets-conditional-formatting";
import conditionalEn from "@univerjs/preset-sheets-conditional-formatting/locales/en-US";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import coreEn from "@univerjs/preset-sheets-core/locales/en-US";
import { UniverSheetsDataValidationPreset } from "@univerjs/preset-sheets-data-validation";
import validationEn from "@univerjs/preset-sheets-data-validation/locales/en-US";
import { UniverSheetsFilterPreset } from "@univerjs/preset-sheets-filter";
import filterEn from "@univerjs/preset-sheets-filter/locales/en-US";
import { UniverSheetsFindReplacePreset } from "@univerjs/preset-sheets-find-replace";
import findEn from "@univerjs/preset-sheets-find-replace/locales/en-US";
import { UniverSheetsHyperLinkPreset } from "@univerjs/preset-sheets-hyper-link";
import linkEn from "@univerjs/preset-sheets-hyper-link/locales/en-US";
import { UniverSheetsSortPreset } from "@univerjs/preset-sheets-sort";
import { UniverSheetsThreadCommentPreset } from "@univerjs/preset-sheets-thread-comment";
import commentEn from "@univerjs/preset-sheets-thread-comment/locales/en-US";
import sortEn from "@univerjs/preset-sheets-sort/locales/en-US";
import { AuthzIoLocalService, CommandType, createUniver, IAuthzIoService, IResourceManagerService, LocaleType, mergeLocales, UniverInstanceType, UserManagerService } from "@univerjs/presets";
import { IThreadCommentAuthzService, IThreadCommentDataSourceService, type IThreadComment } from "@univerjs/thread-comment";
import { commentText, withSheetComments, type SheetCommentThreadView, type Workbook } from "@asr/core/sheet-format";

/**
 * Comments in Univer's own panel, kept in sheet_comments (docs/SHEETS.md "Comments"): each add, edit, resolve and
 * delete goes to the server first (a refusal stops it), and the threads come in with the workbook when it opens.
 */
export type CommentBridge = {
  user: { id: string; name: string };
  /** People who can be @mentioned and comment authors, so names show. */
  people: { id: string; name: string }[];
  canComment: boolean;
  threads: SheetCommentThreadView[];
  add(c: { body: string; parentId: string | null; tabId: string; cell: string }): Promise<{ id: string; threadId: string }>;
  edit(id: string, body: string): Promise<void>;
  resolve(id: string, resolved: boolean): Promise<void>;
  remove(id: string): Promise<void>;
};

export type UniverHandle = {
  /** The workbook as it is now (Univer's snapshot). */
  snapshot(): Workbook;
  /** The id of the tab that's open. */
  activeTab(): string | null;
  /** Shows other data in place (someone else's save, or a merge), keeping the open tab; `threads` updates the comments. */
  replace(data: Workbook, threads?: SheetCommentThreadView[]): void;
  dispose(): void;
};

/**
 * Univer's built-in permission store only trusts its own demo users, so with a real person as the current user (for
 * comment authors) it would lock the grid and the comment menus. Our rules live in the app and the database: view-only
 * people get a read-only workbook (setEditable(false)) and every save and comment is checked server-side.
 */
class OpenAuthz extends AuthzIoLocalService {
  override async allowed(config: Parameters<AuthzIoLocalService["allowed"]>[0]) {
    return config.actions.map((action) => ({ action, allowed: true }));
  }
  override async batchAllowed(configs: Parameters<AuthzIoLocalService["batchAllowed"]>[0]) {
    return configs.map((c) => ({ unitID: c.unitID, objectID: c.objectID, actions: c.actions.map((action) => ({ action, allowed: true })) }));
  }
}

/** Changes to the sheet itself (not selection or scrolling) call `onChange`. */
export function mountUniver(container: HTMLElement, data: Workbook, opts: { editable: boolean; onChange: () => void; comments?: CommentBridge }): UniverHandle {
  const { univer, univerAPI } = createUniver({
    locale: LocaleType.EN_US,
    locales: { [LocaleType.EN_US]: mergeLocales(coreEn, sortEn, filterEn, findEn, conditionalEn, validationEn, linkEn, commentEn) },
    presets: [
      UniverSheetsCorePreset({ container, header: true, toolbar: true, footer: { sheetBar: true, statisticBar: true, menus: true, zoomSlider: true } }),
      UniverSheetsSortPreset(),
      UniverSheetsFilterPreset(),
      UniverSheetsFindReplacePreset(),
      UniverSheetsConditionalFormattingPreset(),
      UniverSheetsDataValidationPreset(),
      UniverSheetsHyperLinkPreset(),
      UniverSheetsThreadCommentPreset(),
    ],
    override: [[IAuthzIoService, { useFactory: (resources: never, users: never) => new OpenAuthz(resources, users), deps: [IResourceManagerService, UserManagerService] }]],
  });
  const bridge = opts.comments;
  let threads = bridge?.threads ?? [];
  if (bridge) {
    const injector = univer.__getInjector();
    const users = injector.get(UserManagerService);
    users.setCurrentUser({ userID: bridge.user.id, name: bridge.user.name, avatar: "" } as never);
    for (const p of bridge.people) if (p.id !== bridge.user.id) users.addUser({ userID: p.id, name: p.name, avatar: "" } as never);
    injector.get(IThreadCommentAuthzService).registerAuthz(UniverInstanceType.UNIVER_SHEET, {
      canRead: () => true,
      canWrite: () => bridge.canComment,
    });
    injector.get(IThreadCommentDataSourceService).dataSource = {
      async addComment(c: IThreadComment) {
        const made = await bridge.add({ body: commentText(c.text), parentId: c.parentId ?? null, tabId: c.subUnitId, cell: c.ref });
        return { ...c, id: made.id, threadId: made.threadId };
      },
      async updateComment(c: IThreadComment) {
        await bridge.edit(c.id, commentText(c.text));
        return true;
      },
      async resolveComment(c: IThreadComment) {
        await bridge.resolve(c.id, !!c.resolved);
        return true;
      },
      async deleteComment(_u: string, _s: string, _t: string, commentId: string) {
        await bridge.remove(commentId);
        return true;
      },
      async deleteThread(_u: string, _s: string, threadId: string) {
        await bridge.remove(threadId);
        return true;
      },
      // Threads come in with the workbook (its comment resource); nothing to fetch, and nothing to drop.
      listComments: async () => false as never,
      // Only where each thread is goes back out (sheetCommentPlaces); the text lives in sheet_comments.
      saveCommentToSnapshot: (c: IThreadComment) => ({ id: c.id, threadId: c.threadId, ref: c.ref }),
    };
  }
  const withComments = (d: Workbook) => (bridge ? withSheetComments(d, threads) : d);
  let loading = false;
  const open = (d: Workbook, activeTab?: string | null) => {
    loading = true;
    try {
      const wb = univerAPI.createWorkbook(structuredClone(d) as never);
      if (activeTab && d.sheets[activeTab]) wb.setActiveSheet(wb.getSheetBySheetId(activeTab)!);
      if (!opts.editable) wb.setEditable(false);
      return wb;
    } finally {
      // Formulas calculate just after loading: those results aren't edits.
      setTimeout(() => (loading = false), 0);
    }
  };
  let wb = open(withComments(data));
  const sub = univerAPI.addEvent(univerAPI.Event.CommandExecuted, (event) => {
    if (loading || !opts.editable) return;
    const e = event as unknown as { type?: number; id?: string; options?: { onlyLocal?: boolean } };
    if (e.type !== CommandType.MUTATION || e.options?.onlyLocal || e.id?.startsWith("thread-comment.")) return;
    opts.onChange();
  });
  return {
    snapshot: () => wb.save() as unknown as Workbook,
    activeTab: () => wb.getActiveSheet()?.getSheetId() ?? null,
    replace(next, nextThreads) {
      if (nextThreads) threads = nextThreads;
      const active = wb.getActiveSheet()?.getSheetId() ?? null;
      univerAPI.disposeUnit(wb.getId());
      wb = open(withComments(next), active);
    },
    dispose() {
      sub.dispose();
      univer.dispose();
    },
  };
}
