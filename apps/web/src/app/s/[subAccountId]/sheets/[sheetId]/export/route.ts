import { getSheet, sheetFileName, UserFacingError, workbookToCsv, workbookToXlsx, XLSX_MIME } from "@asr/core";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Downloads a sheet as Excel (?format=xlsx, every tab) or CSV (?format=csv, one tab: ?tab=<name or id>, else the first
 * visible tab), for anyone who can open it (docs/SHEETS.md "Import and export").
 */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string; sheetId: string }> }) {
  const { subAccountId, sheetId } = await params;
  const q = new URL(request.url).searchParams;
  const format = q.get("format");
  if (!/^[0-9a-f-]{36}$/i.test(sheetId) || (format !== "xlsx" && format !== "csv")) return new Response("Not found", { status: 404 });
  await requireModule(subAccountId, "docs");
  const sheet = await asUser((tx) => getSheet(tx, subAccountId, sheetId)).catch(() => null);
  if (!sheet) return new Response("Not found", { status: 404 });
  let body: Uint8Array;
  let name: string;
  try {
    if (format === "xlsx") {
      body = new Uint8Array(await workbookToXlsx(sheet.data, { title: sheet.title }));
      name = sheetFileName(sheet.title, "xlsx");
    } else {
      const { csv, tab } = await workbookToCsv(sheet.data, { tab: q.get("tab")?.slice(0, 120) || null });
      // A BOM so Excel opens UTF-8 (₹, Hindi) correctly.
      body = new TextEncoder().encode(`﻿${csv}`);
      name = sheetFileName(sheet.title, "csv", sheet.data.sheetOrder.length > 1 ? tab : undefined);
    }
  } catch (error) {
    if (error instanceof UserFacingError) return new Response(error.message, { status: 400 });
    throw error;
  }
  return new Response(body as BodyInit, {
    headers: {
      "content-type": format === "xlsx" ? XLSX_MIME : "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "private, no-store",
    },
  });
}
