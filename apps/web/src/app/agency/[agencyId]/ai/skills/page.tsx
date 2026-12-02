import { getSkill, listSkills, SKILL_DEFS } from "@asr/core";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { asUser, requireAgency } from "@/lib/session";
import { SkillsManager } from "./skills-manager";

export const metadata = { title: "AI skills" };

/** The skill library: the team runs skills; only the agency owner saves new versions. */
export default async function SkillsPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgency(agencyId);
  if (!(ctx.role === "platform_admin" || ctx.permissions.includes("ai_settings.manage") || ctx.permissions.includes("ai_skills.manage"))) notFound();
  const skills = await asUser(async (tx) => {
    const list = await listSkills(tx, agencyId);
    return Promise.all(list.map(async (s) => ({ ...s, created_at: String(s.created_at), prompt: (await getSkill(tx, s.id))?.systemPrompt ?? "" })));
  });
  const missing = Object.keys(SKILL_DEFS).filter((slug) => !skills.some((s) => s.slug === slug));
  return (
    <>
      <PageHeader title="AI skills" description="The prompts behind each generator. Editing saves a new version for your agency (old versions stay, so earlier jobs can be reproduced). Only the agency owner can edit." />
      {missing.length ? <p className="mb-4 text-sm text-warning">Not imported yet: {missing.join(", ")}. The platform imports them with scripts/import-ai-skills.ts.</p> : null}
      <SkillsManager agencyId={agencyId} skills={skills} canEdit={ctx.permissions.includes("ai_skills.manage")} />
    </>
  );
}
