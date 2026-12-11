import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { loadSharp } from "./lazy-modules";
import { mediaImportStore } from "./media-import";
import { variantPath, variantWidths, type PageImages } from "./image-variants-shared";

export * from "./image-variants-shared";

/** Originals bigger than this aren't copied (the Library takes images up to 15 MB). */
const VARIANT_SOURCE_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Makes the WebP copies of an image (turned upright, metadata dropped), or null when sharp can't read it. `width` and
 * `height` are the upright image's size.
 */
export async function makeImageVariants(input: Uint8Array): Promise<{ width: number; height: number; copies: { width: number; data: Uint8Array }[] } | null> {
  const sharp = await loadSharp();
  const open = () => sharp(input, { limitInputPixels: 60_000_000, failOn: "error", animated: false });
  try {
    const meta = await open().metadata();
    if (!meta.width || !meta.height) return null;
    const turned = (meta.orientation ?? 1) >= 5;
    const width = turned ? meta.height : meta.width;
    const height = turned ? meta.width : meta.height;
    const copies: { width: number; data: Uint8Array }[] = [];
    for (const w of variantWidths(width)) {
      const data = await open().rotate().resize({ width: w, withoutEnlargement: true }).webp({ quality: 75, effort: 5 }).toBuffer();
      copies.push({ width: w, data: new Uint8Array(data) });
    }
    return { width, height, copies };
  } catch {
    return null;
  }
}

export type VariantStore = {
  /** The original's bytes, or null when it's gone (or too big to copy). Throws when storage can't be reached. */
  get(path: string): Promise<Uint8Array | null>;
  put(path: string, data: Uint8Array, mime: string): Promise<void>;
};

/** The media bucket, read from its public address and written with the server key (a background job; CLAUDE.md). */
export function imageVariantStore(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): VariantStore {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const writer = mediaImportStore(env, f);
  return {
    async get(path) {
      const res = await f(`${base}/storage/v1/object/public/media/${path.split("/").map(encodeURIComponent).join("/")}`, { signal: AbortSignal.timeout(30_000) });
      if (res.status === 400 || res.status === 404) return (await res.body?.cancel(), null);
      if (!res.ok) throw new Error(`Storage read failed (${res.status})`);
      if (Number(res.headers.get("content-length") ?? 0) > VARIANT_SOURCE_MAX_BYTES) return (await res.body?.cancel(), null);
      const bytes = new Uint8Array(await res.arrayBuffer());
      return bytes.byteLength > VARIANT_SOURCE_MAX_BYTES ? null : bytes;
    },
    put: (path, data, mime) => writer.put(path, Buffer.from(data), mime),
  };
}

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Due = { id: string; path: string; mime: string; width: number | null; height: number | null };

/**
 * For the jobs tick: makes the copies of the next images without them (newest first) until `deadline`. An image that
 * is gone or can't be read is recorded with no copies (its pages keep /api/thumb); one storage couldn't be reached is
 * tried again on a later tick.
 */
export async function runImageVariants(run: Run, store: VariantStore, options: { limit?: number; deadline?: number } = {}) {
  const result = { made: 0, none: 0, failed: 0 };
  const deadline = options.deadline ?? Date.now() + 20_000;
  const due = await run((tx) => tx.execute<Due>(sql`select * from app.image_variants_due(${options.limit ?? 4})`));
  for (const d of due) {
    if (Date.now() >= deadline) break;
    try {
      const bytes = await store.get(d.path);
      const made = bytes ? await makeImageVariants(bytes) : null;
      if (!made || !made.copies.length) {
        await saveImageVariants(run, d.id, [], made?.width ?? null, made?.height ?? null);
        result.none += 1;
        continue;
      }
      for (const c of made.copies) await store.put(variantPath(d.path, c.width), c.data, "image/webp");
      await saveImageVariants(run, d.id, made.copies.map((c) => c.width), made.width, made.height);
      result.made += 1;
    } catch (error) {
      result.failed += 1;
      console.error("image copies failed", d.id, error instanceof Error ? error.message : "error");
    }
  }
  return result;
}

function saveImageVariants(run: Run, id: string, widths: number[], width: number | null, height: number | null) {
  const list = `{${widths.map((w) => Math.round(w)).join(",")}}`;
  return run((tx) => tx.execute(sql`select app.image_variants_save(${id}::uuid, ${list}::smallint[], ${width}::int, ${height}::int)`));
}

/** For visitors (withAnon): the stored copies of the Library images a published page shows (migration 0873). */
export async function pageImageVariants(tx: UserTx, pageId: string): Promise<PageImages> {
  const rows = await tx.execute<{ path: string; width: number | null; height: number | null; variants: number[] | string | null }>(sql`select * from app.page_image_variants(${pageId}::uuid)`);
  const out: PageImages = {};
  for (const r of rows) {
    const variants = parseSmallints(r.variants);
    if (variants.length) out[r.path] = { width: r.width, height: r.height, variants };
  }
  return out;
}

/** A smallint[] as the driver returns it (an array, or Postgres' `{1,2}` text). */
function parseSmallints(v: number[] | string | null): number[] {
  if (Array.isArray(v)) return v.map(Number).filter((n) => n > 0);
  if (typeof v === "string") return v.replace(/[{}]/g, "").split(",").map(Number).filter((n) => n > 0);
  return [];
}
