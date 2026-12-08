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
import sortEn from "@univerjs/preset-sheets-sort/locales/en-US";
import { CommandType, createUniver, LocaleType, mergeLocales } from "@univerjs/presets";
import type { Workbook } from "@asr/core/sheet-format";

export type UniverHandle = {
  /** The workbook as it is now (Univer's snapshot). */
  snapshot(): Workbook;
  /** The id of the tab that's open. */
  activeTab(): string | null;
  /** Shows other data in place (someone else's save, or a merge), keeping the open tab. */
  replace(data: Workbook): void;
  dispose(): void;
};

/** Changes to the sheet itself (not selection or scrolling) call `onChange`. */
export function mountUniver(container: HTMLElement, data: Workbook, opts: { editable: boolean; onChange: () => void }): UniverHandle {
  const { univer, univerAPI } = createUniver({
    locale: LocaleType.EN_US,
    locales: { [LocaleType.EN_US]: mergeLocales(coreEn, sortEn, filterEn, findEn, conditionalEn, validationEn, linkEn) },
    presets: [
      UniverSheetsCorePreset({ container, header: true, toolbar: true, footer: { sheetBar: true, statisticBar: true, menus: true, zoomSlider: true } }),
      UniverSheetsSortPreset(),
      UniverSheetsFilterPreset(),
      UniverSheetsFindReplacePreset(),
      UniverSheetsConditionalFormattingPreset(),
      UniverSheetsDataValidationPreset(),
      UniverSheetsHyperLinkPreset(),
    ],
  });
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
  let wb = open(data);
  const sub = univerAPI.addEvent(univerAPI.Event.CommandExecuted, (event) => {
    if (loading || !opts.editable) return;
    const e = event as unknown as { type?: number; id?: string; options?: { onlyLocal?: boolean } };
    if (e.type !== CommandType.MUTATION || e.options?.onlyLocal) return;
    opts.onChange();
  });
  return {
    snapshot: () => wb.save() as unknown as Workbook,
    activeTab: () => wb.getActiveSheet()?.getSheetId() ?? null,
    replace(next) {
      const active = wb.getActiveSheet()?.getSheetId() ?? null;
      univerAPI.disposeUnit(wb.getId());
      wb = open(next, active);
    },
    dispose() {
      sub.dispose();
      univer.dispose();
    },
  };
}
