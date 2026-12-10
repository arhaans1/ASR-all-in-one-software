"use client";

import { Printer } from "lucide-react";
import { buttonClass } from "./ui/button";

/**
 * "Print or save as PDF" for report pages: the browser's print dialog, where "Save as PDF" is one of the printers.
 * The app's menu and top bar, and anything marked `print:hidden`, stay off the page (components/shell).
 */
export function PrintReportButton() {
  return (
    <button type="button" onClick={() => window.print()} className={buttonClass("secondary", "md", "print:hidden")} data-print-report="">
      <Printer className="size-4" aria-hidden />
      Print or save as PDF
    </button>
  );
}
