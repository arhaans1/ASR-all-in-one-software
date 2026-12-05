import { aiSkills, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { z } from "zod";
import { UserFacingError } from "../errors";
import { guarded } from "../permissions";

/**
 * The skill library (docs/AI-GENERATORS.md): platform defaults plus agency overrides, versioned.
 * The team runs skills; only the agency owner (ai_skills.manage) saves a new version.
 */

/** The skills the CAM generators use, with what each needs. */
export const SKILL_DEFS: Record<string, { title: string; kind: "copy" | "page_build" | "image"; jobType: "copy" | "page_build" | "image"; dependsOn: string[] }> = {
  "cam-persuasion-playbook": { title: "CAM persuasion playbook", kind: "copy", jobType: "copy", dependsOn: [] },
  "cam-sales-page-copywriting": { title: "CAM sales page copywriting", kind: "copy", jobType: "copy", dependsOn: ["cam-persuasion-playbook"] },
  "cam-image-ad-copywriting": { title: "CAM image ad copywriting", kind: "copy", jobType: "copy", dependsOn: ["cam-persuasion-playbook"] },
  "ghl-sales-page": { title: "Sales page build", kind: "page_build", jobType: "page_build", dependsOn: [] },
  "cam-digital-product-mockup-creator": { title: "CAM product mockups", kind: "image", jobType: "image", dependsOn: [] },
  "cam-image-ad-designer": { title: "CAM image ad designer", kind: "image", jobType: "image", dependsOn: [] },
  "cam-nurture-sequence-creator": { title: "CAM nurture sequences", kind: "copy", jobType: "copy", dependsOn: ["cam-persuasion-playbook"] },
};

/** Names a skill may carry in its SKILL.md front matter that map to a library slug. */
export const SKILL_ALIASES: Record<string, string> = { "persuasion-playbook": "cam-persuasion-playbook" };

export type SkillSummary = { id: string; slug: string; title: string; kind: string; version: number; agency_id: string | null; created_at: string; references: number; overridden: boolean };

/** The version in force per skill for this agency (its own latest, else the platform's). */
export async function listSkills(tx: UserTx, agencyId: string) {
  return tx.execute<SkillSummary>(sql`
    select distinct on (slug) id, slug, title, kind, version, agency_id, created_at, jsonb_array_length("references") as references, (agency_id is not null) as overridden
    from public.ai_skills where status = 'active' and (agency_id is null or agency_id = ${agencyId}::uuid)
    order by slug, (agency_id is null), version desc`);
}
export async function getSkill(tx: UserTx, skillId: string) {
  const [s] = await tx.select().from(aiSkills).where(sql`${aiSkills.id} = ${skillId}::uuid`);
  return s ?? null;
}

export const skillInput = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,79}$/),
  title: z.string().trim().min(1).max(200),
  kind: z.enum(["copy", "page_build", "image"]),
  jobType: z.enum(["copy", "page_build", "image"]),
  systemPrompt: z.string().min(20).max(400_000),
  references: z.array(z.object({ path: z.string().max(300), content: z.string().max(500_000) })).max(50).default([]),
  dependsOn: z.array(z.string()).max(10).default([]),
  /** Where the skill's binary assets (layout references) are, as ai-skills/{slug}/…/. Omitted: the new version's own folder. */
  storagePrefix: z.string().max(300).nullish(),
});

/** Saves a new version (agencyId null: the platform default, platform owner only). Old versions stay. */
export function saveSkillVersion(tx: UserTx, agencyId: string | null, input: z.input<typeof skillInput>) {
  const d = skillInput.parse(input);
  return guarded(async () =>
    (await tx.execute<{ id: string }>(sql`select app.save_ai_skill(${agencyId}::uuid, ${d.slug}, ${d.title}, ${d.kind}, ${d.jobType}, ${d.systemPrompt}, ${JSON.stringify(d.references)}::jsonb,
      ${`{${d.dependsOn.join(",")}}`}::text[], ${d.storagePrefix ?? null}) as id`))[0]!.id,
  );
}

const TEXT_EXT = new Set([".md", ".txt", ".json", ".html", ".csv", ".yaml", ".yml"]);
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));

/**
 * Reads a skill folder: SKILL.md (front matter: name, description), references/ (text files go in
 * the cached prompt) and assets/ (binary files, uploaded to Storage by the import script).
 */
export function readSkillFolder(dir: string) {
  const raw = readFileSync(join(dir, "SKILL.md"), "utf8");
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(raw);
  const meta = Object.fromEntries((fm?.[1] ?? "").split("\n").map((l) => l.split(/:\s*/, 2)).filter((p) => p.length === 2).map(([k, v]) => [k!.trim(), v!.trim().replace(/^["']|["']$/g, "")]));
  const name = String(meta.name ?? "").trim();
  // A display name such as "CAM Image Ad Designer" maps to its slug (cam-image-ad-designer).
  const asSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const slug = SKILL_ALIASES[name] ?? (SKILL_DEFS[name] ? name : SKILL_DEFS[asSlug] ? asSlug : name);
  const def = SKILL_DEFS[slug];
  if (!def) throw new Error(`Unknown skill "${slug}". Known: ${Object.keys(SKILL_DEFS).join(", ")}`);
  const files = (sub: string) => {
    try {
      return walk(join(dir, sub));
    } catch {
      return [];
    }
  };
  const references = files("references").filter((f) => TEXT_EXT.has(extname(f).toLowerCase())).map((f) => ({ path: relative(dir, f), content: readFileSync(f, "utf8") }));
  const assets = [...files("assets"), ...files("references").filter((f) => !TEXT_EXT.has(extname(f).toLowerCase()))].map((f) => ({ path: relative(dir, f), file: f }));
  return { slug, title: def.title, kind: def.kind, jobType: def.jobType, dependsOn: def.dependsOn, systemPrompt: fm ? raw.slice(fm[0].length) : raw, references, assets, description: meta.description ?? "" };
}

/**
 * Owner edit from the app: a new agency version with a new prompt; reference files, dependencies and the
 * asset folder (layout images uploaded with the version it was edited from) carry over.
 */
export async function editSkillPrompt(tx: UserTx, agencyId: string, skillId: string, systemPrompt: string) {
  const s = await getSkill(tx, skillId);
  if (!s) throw new UserFacingError("That skill isn't available.");
  if (systemPrompt.trim().length < 20) throw new UserFacingError("The prompt needs at least 20 characters.");
  if (systemPrompt.length > 400_000) throw new UserFacingError("The prompt is too long (400,000 characters at most).");
  return saveSkillVersion(tx, agencyId, { slug: s.slug, title: s.title, kind: s.kind as "copy", jobType: s.jobType as "copy", systemPrompt, references: s.references, dependsOn: s.dependsOn, storagePrefix: s.storagePrefix });
}
