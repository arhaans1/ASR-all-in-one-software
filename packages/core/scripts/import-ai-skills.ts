/**
 * Imports AI skills as a new version each (docs/AI-GENERATORS.md).
 *
 *   DATABASE_URL=… pnpm --filter @asr/core exec tsx scripts/import-ai-skills.ts <folder> [--agency <agency id>]
 *
 * <folder> holds one sub-folder per skill (SKILL.md + references/ + assets/), or is one skill folder.
 * Without --agency the skills become the platform defaults. Binary assets go to Supabase Storage at
 * ai-skills/{slug}/v{n}/… (an agency's own at ai-skills/{slug}/agency-{id}/v{n}/…, so they never overwrite the
 * platform's) when SUPABASE_URL and SUPABASE_SECRET_KEY are set (skipped otherwise).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { readSkillFolder } from "../src/ai-gen/skills";

const args = process.argv.slice(2);
const root = args[0];
const agencyId = args.includes("--agency") ? args[args.indexOf("--agency") + 1] : null;
if (!root || !process.env.DATABASE_URL) {
  console.error("Usage: DATABASE_URL=… tsx scripts/import-ai-skills.ts <folder> [--agency <id>]");
  process.exit(1);
}
const folders = existsSync(join(root, "SKILL.md")) ? [root] : readdirSync(root).map((f) => join(root, f)).filter((f) => statSync(f).isDirectory() && existsSync(join(f, "SKILL.md")));
const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });

async function upload(path: string, file: string) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return false;
  const res = await fetch(`${url}/storage/v1/object/ai-skills/${path}`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "x-upsert": "true" }, body: readFileSync(file) });
  if (!res.ok) throw new Error(`Upload failed for ${path}: ${res.status} ${await res.text()}`);
  return true;
}

for (const dir of folders) {
  const s = readSkillFolder(dir);
  const [{ version }] = await sql<{ version: number }[]>`select coalesce(max(version), 0) + 1 as version from public.ai_skills where agency_id is not distinct from ${agencyId} and slug = ${s.slug}`;
  const prefix = `${s.slug}/${agencyId ? `agency-${agencyId}/` : ""}v${version}/`;
  await sql`insert into public.ai_skills (agency_id, slug, title, kind, job_type, system_prompt, "references", depends_on, storage_prefix, version)
    values (${agencyId}, ${s.slug}, ${s.title}, ${s.kind}, ${s.jobType}, ${s.systemPrompt}, ${sql.json(s.references)}, ${s.dependsOn}, ${"ai-skills/" + prefix}, ${version})`;
  let uploaded = 0;
  for (const a of s.assets) if (await upload(prefix + a.path, a.file)) uploaded++;
  console.log(`${s.slug} v${version}: ${s.references.length} reference files, ${uploaded}/${s.assets.length} assets uploaded`);
}
await sql.end();
