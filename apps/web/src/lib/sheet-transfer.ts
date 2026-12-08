/**
 * Spreadsheets travel gzipped between the editor and the server (docs/SHEETS.md "Saving"): a workbook can be up to
 * 10 MB of JSON, and requests and responses on Vercel stop at 4.5 MB. Sheets compress about tenfold.
 */

export async function gzipJson(value: unknown): Promise<Blob> {
  const stream = new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Blob([await new Response(stream).arrayBuffer()], { type: "application/gzip" });
}

export async function gunzipBase64Json<T>(base64: string): Promise<T> {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(stream).text()) as T;
}
