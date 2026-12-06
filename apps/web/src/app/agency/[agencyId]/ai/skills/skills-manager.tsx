"use client";

import { Save } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { saveSkillAction } from "@/app/generator-actions";
import { Badge, Button, Card, Textarea } from "@/components/ui";

type Skill = { id: string; slug: string; title: string; kind: string; version: number; overridden: boolean; references: number; created_at: string; prompt: string };

export function SkillsManager({ agencyId, skills, canEdit }: { agencyId: string; skills: Skill[]; canEdit: boolean }) {
  return (
    <div className="space-y-4">
      {skills.map((s) => (
        <SkillCard key={s.id} agencyId={agencyId} skill={s} canEdit={canEdit} />
      ))}
    </div>
  );
}

function SkillCard({ agencyId, skill, canEdit }: { agencyId: string; skill: Skill; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState(skill.prompt);
  const [busy, start] = useTransition();
  const router = useRouter();
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-ink">
          {skill.title} <span className="font-normal text-muted">({skill.slug})</span>
        </p>
        <span className="flex items-center gap-2 text-xs text-muted">
          v{skill.version} · {skill.references === 1 ? "1 reference file" : `${skill.references} reference files`} <Badge tone={skill.overridden ? "success" : "neutral"}>{skill.overridden ? "your version" : "platform default"}</Badge>
          <Button size="sm" variant="ghost" aria-expanded={open} aria-label={`${open ? "Hide" : canEdit ? "View or edit" : "View"} ${skill.title}`} onClick={() => setOpen((o) => !o)}>
            {open ? "Hide" : canEdit ? "View / edit" : "View"}
          </Button>
        </span>
      </div>
      {open ? (
        <div className="mt-3 space-y-2">
          <Textarea aria-label={`${skill.title} prompt`} rows={16} value={prompt} onChange={(e) => setPrompt(e.target.value)} readOnly={!canEdit} className="font-mono text-xs" />
          {canEdit ? (
            <div className="flex justify-end">
              <Button
                size="sm"
                disabled={busy || prompt === skill.prompt}
                onClick={() =>
                  start(async () => {
                    const res = await saveSkillAction(agencyId, skill.id, prompt);
                    if (!res.ok) return void toast.error(res.error);
                    toast.success(`${skill.title}: saved as version ${skill.overridden ? skill.version + 1 : 1} for your agency.`);
                    router.refresh();
                  })
                }
              >
                <Save /> Save new version
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
