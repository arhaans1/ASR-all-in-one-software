import "server-only";
import { embedHero, HERO_EMBED_MAX_BYTES, heroToEmbed } from "@asr/core";
import { supabaseEnv } from "@/lib/supabase/env";

/**
 * A published page with its main image's phone-sized stored copy inside it (docs/FUNNELS.md "Speed";
 * packages/core/src/hero-embed.ts). The copy is read from public storage (no key) when the page is rendered, which for
 * edge-cached pages happens once per publish. The answer is kept here for six hours per copy (copies never change
 * under the same name), so pages rendered for each visit don't read it every time. Any failure leaves the page as is
 * (and is tried again a minute later).
 */
export async function withEmbeddedHero(html: string): Promise<string> {
  const hero = heroToEmbed(html);
  if (!hero) return html;
  const data = await copyData(hero.path);
  return data ? embedHero(html, hero, data) : html;
}

const KEEP_MS = 6 * 60 * 60 * 1000;
/** Storage not reachable: pages go without for a minute (pages rendered for each visit don't wait on it each time). */
const RETRY_MS = 60 * 1000;
const MAX_KEPT = 300;
const kept = new Map<string, { data: string | null; until: number }>();

async function copyData(path: string): Promise<string | null> {
  const hit = kept.get(path);
  if (hit && Date.now() < hit.until) return hit.data;
  const data = await readCopy(path).catch(() => undefined);
  if (!hit && kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value!);
  kept.set(path, { data: data ?? null, until: Date.now() + (data === undefined ? RETRY_MS : KEEP_MS) });
  return data ?? null;
}

/** The copy as a data: address; null when it's missing, not a WebP or too big to embed; undefined when unreachable. */
async function readCopy(path: string): Promise<string | null | undefined> {
  const res = await fetch(`${supabaseEnv().url.replace(/\/+$/, "")}/storage/v1/object/public/media/${path}`, { cache: "no-store", signal: AbortSignal.timeout(1500) });
  const length = Number(res.headers.get("content-length") ?? 0);
  if (!res.ok || res.headers.get("content-type") !== "image/webp" || length > HERO_EMBED_MAX_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    return res.ok || res.status === 400 || res.status === 404 ? null : undefined;
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const webp = bytes.byteLength > 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP";
  if (bytes.byteLength > HERO_EMBED_MAX_BYTES || !webp) return null;
  return `data:image/webp;base64,${Buffer.from(bytes).toString("base64")}`;
}

/** For tests: forget the kept copies. */
export function forgetEmbeddedHeroes() {
  kept.clear();
}
