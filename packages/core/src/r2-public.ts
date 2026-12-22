/** Browser-safe parts of the R2 setup (packages/core/src/r2.ts, docs/R2.md). */

/**
 * The public bucket's address (NEXT_PUBLIC_R2_PUBLIC_URL: https, or http on this machine for tests; no trailing slash), or "" when it isn't set. Takes the
 * value itself, so browser bundles read no environment.
 */
export function normalizeR2Base(value: string | undefined): string {
  const raw = (value ?? "").trim().replace(/\/+$/, "");
  try {
    const u = new URL(raw);
    const local = u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
    return (u.protocol === "https:" || local) && !u.search && !u.hash && !u.username && !u.password ? `${u.origin}${u.pathname.replace(/\/+$/, "")}` : "";
  } catch {
    return "";
  }
}

export const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");

/** A Library file's public address in the public bucket (same path as in Supabase Storage: `<account>/<folder>/<file>`). */
export const r2PublicUrl = (base: string, key: string) => `${base.replace(/\/+$/, "")}/${encodeKey(key)}`;
