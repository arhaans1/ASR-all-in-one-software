"use client";

import { assignmentSchema, type Assignment } from "@asr/core/course-assignment";
import { quizSchema, type Quiz } from "@asr/core/course-quiz";
import { videoEmbed } from "@asr/core/course-video";
import { ArrowDown, ArrowUp, Clock, ClipboardPen, Eye, ListChecks, Loader2, Plus, Trash2, Video } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { LibraryPicker } from "@/components/library-picker";
import { Button, Card, Input, Label, Select, Textarea } from "@/components/ui";
import { Sheet } from "@/components/ui/overlay";
import { WrappedPlayer } from "@/components/video/wrapped-player";
import { courseContentAction, writeQuizQuestionsAction } from "../actions";
import { QuizEditor } from "./quiz-editor";
import { VideoLinkCheck } from "@/components/video/video-link-check";

type Lesson = { id: string; title: string; videoUrl: string; body: string; attachments: { name: string; url: string }[]; quiz: Quiz | null; assignment: Assignment | null; freePreview: boolean };
/** A week from today (YYYY-MM-DD), the first date offered when a module switches to opening on a date. */
const nextWeek = () => new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
type Mod = { id: string; title: string; dripDays: number; dripOn: string | null; lessons: Lesson[] };

export function ContentEditor({ subAccountId, courseId, modules, canEdit }: { subAccountId: string; courseId: string; modules: Mod[]; canEdit: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState<Lesson | null>(null);
  const run = (op: Parameters<typeof courseContentAction>[2], after?: (id: string | null) => void) =>
    start(async () => {
      const res = await courseContentAction(subAccountId, courseId, op);
      if (!res.ok) return void toast.error(res.error);
      after?.(res.data);
      router.refresh();
    });

  return (
    <div className="max-w-3xl space-y-4">
      {modules.map((m, mi) => (
        <Card key={m.id}>
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
            {canEdit ? (
              <Input defaultValue={m.title} aria-label="Module name" className="h-8 max-w-xs font-medium" onBlur={(e) => e.target.value !== m.title && run({ op: "updateModule", id: m.id, title: e.target.value, dripDays: m.dripDays })} />
            ) : (
              <p className="font-medium text-ink">{m.title}</p>
            )}
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <Clock className="size-3.5" /> Opens
              <Select
                aria-label={`When ${m.title} opens`}
                value={m.dripOn ? "date" : "days"}
                disabled={!canEdit}
                className="h-7 w-auto py-0 text-xs"
                onChange={(e) => run({ op: "updateModule", id: m.id, title: m.title, dripDays: m.dripDays, dripOn: e.target.value === "date" ? nextWeek() : null })}
              >
                <option value="days">days after enrolling</option>
                <option value="date">on a date</option>
              </Select>
              {m.dripOn ? (
                <Input key={m.dripOn} type="date" defaultValue={m.dripOn} disabled={!canEdit} aria-label={`${m.title} opens on`} className="h-7 w-36 text-xs" onBlur={(e) => e.target.value && e.target.value !== m.dripOn && run({ op: "updateModule", id: m.id, title: m.title, dripDays: m.dripDays, dripOn: e.target.value })} />
              ) : (
                <Input type="number" min={0} defaultValue={m.dripDays} disabled={!canEdit} aria-label="Unlock after days" className="h-7 w-16 text-xs" onBlur={(e) => Number(e.target.value) !== m.dripDays && run({ op: "updateModule", id: m.id, title: m.title, dripDays: Number(e.target.value) })} />
              )}
            </label>
            {canEdit ? (
              <div className="ml-auto flex">
                <Icon label="Move module up" disabled={mi === 0} onClick={() => run({ op: "move", kind: "module", id: m.id, direction: -1 })}><ArrowUp /></Icon>
                <Icon label="Move module down" disabled={mi === modules.length - 1} onClick={() => run({ op: "move", kind: "module", id: m.id, direction: 1 })}><ArrowDown /></Icon>
                <Icon label="Delete module" onClick={() => confirm(`Delete “${m.title}” and its lessons?`) && run({ op: "deleteModule", id: m.id })}><Trash2 /></Icon>
              </div>
            ) : null}
          </div>
          <ul className="divide-y divide-line">
            {m.lessons.map((l, li) => (
              <li key={l.id} className="flex items-center gap-2 px-4 py-2.5">
                <Video className={l.videoUrl ? "size-4 text-brand" : "size-4 text-muted/40"} />
                <button type="button" className="min-w-0 flex-1 truncate text-left text-sm text-ink hover:underline" onClick={() => setEditing(l)}>{l.title}</button>
                {l.quiz ? <span title={`Quiz: ${l.quiz.questions.length} questions`} className="inline-flex items-center gap-1 text-xs text-muted"><ListChecks className="size-3.5" /> Quiz</span> : null}
                {l.freePreview ? <span title="Anyone signed in to your portal can watch this lesson" className="inline-flex items-center gap-1 text-xs text-muted"><Eye className="size-3.5" /> Free preview</span> : null}
                {l.assignment ? <span title="This lesson has an assignment" className="inline-flex items-center gap-1 text-xs text-muted"><ClipboardPen className="size-3.5" /> Assignment</span> : null}
                {canEdit ? (
                  <>
                    <Icon label="Move lesson up" disabled={li === 0} onClick={() => run({ op: "move", kind: "lesson", id: l.id, direction: -1 })}><ArrowUp /></Icon>
                    <Icon label="Move lesson down" disabled={li === m.lessons.length - 1} onClick={() => run({ op: "move", kind: "lesson", id: l.id, direction: 1 })}><ArrowDown /></Icon>
                  </>
                ) : null}
              </li>
            ))}
            {canEdit ? (
              <li className="px-4 py-2">
                <button type="button" className="inline-flex items-center gap-1 text-sm text-brand hover:underline" disabled={pending} onClick={() => run({ op: "addLesson", moduleId: m.id, title: "New lesson" }, (id) => id && setEditing({ id, title: "New lesson", videoUrl: "", body: "", attachments: [], quiz: null, assignment: null, freePreview: false }))}>
                  <Plus className="size-3.5" /> Add lesson
                </button>
              </li>
            ) : null}
          </ul>
        </Card>
      ))}
      {canEdit ? <Button variant="secondary" disabled={pending} onClick={() => run({ op: "addModule", title: `Module ${modules.length + 1}` })}><Plus /> Add module</Button> : null}

      <Sheet open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title="Lesson">
        {editing ? <LessonForm key={editing.id} subAccountId={subAccountId} lesson={editing} canEdit={canEdit} pending={pending} onSave={(l) => run({ op: "updateLesson", ...l }, () => { toast.success("Lesson saved."); setEditing(null); })} onDelete={() => run({ op: "deleteLesson", id: editing.id }, () => setEditing(null))} /> : null}
      </Sheet>
    </div>
  );
}

function Icon({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-30 [&_svg]:size-4">{children}</button>;
}

function LessonForm({ subAccountId, lesson, canEdit, pending, onSave, onDelete }: { subAccountId: string; lesson: Lesson; canEdit: boolean; pending: boolean; onSave: (l: Lesson) => void; onDelete: () => void }) {
  const [l, setL] = useState(lesson);
  const embed = videoEmbed(l.videoUrl);
  return (
    <div className="space-y-4">
      <div><Label htmlFor="lt">Title</Label><Input id="lt" value={l.title} disabled={!canEdit} onChange={(e) => setL({ ...l, title: e.target.value })} /></div>
      <div>
        <Label htmlFor="lv" hint="YouTube, Vimeo, Bunny, Loom, Google Drive, .mp4, or a video from the Library">Video link</Label>
        <div className="flex items-center gap-2">
          <Input id="lv" value={l.videoUrl} disabled={!canEdit} placeholder="https://youtu.be/…" className="min-w-0 flex-1" onChange={(e) => setL({ ...l, videoUrl: e.target.value })} />
          {canEdit ? <LibraryPicker kind="video" subAccountId={subAccountId} onPick={(f) => setL({ ...l, videoUrl: f.url })} /> : null}
        </div>
        {l.videoUrl && !(embed?.kind === "video" && embed.provider === "Google Drive") ? <p className="mt-1 text-xs text-muted">{embed?.kind === "iframe" ? (embed.provider === "YouTube" ? "✓ Plays in your own player (no YouTube logo, links or suggestions). Unlisted videos work." : `✓ ${embed.provider} video will play in the lesson`) : embed?.kind === "video" ? "✓ Video file" : embed ? "Shown as a link (we can't embed this site)" : "Use a full https:// link"}</p> : null}
        <VideoLinkCheck url={l.videoUrl} />
        {embed && embed.kind !== "link" ? <div className="mt-2 overflow-hidden rounded-lg border border-line"><WrappedPlayer url={l.videoUrl} title={l.title} /></div> : null}
      </div>
      <div><Label htmlFor="lb">Lesson notes</Label><Textarea id="lb" rows={6} value={l.body} disabled={!canEdit} onChange={(e) => setL({ ...l, body: e.target.value })} /></div>
      <div>
        <Label hint="workbooks, PDFs (links)">Downloads</Label>
        <div className="space-y-2">
          {l.attachments.map((a, i) => (
            <div key={i} className="flex gap-2">
              <Input value={a.name} disabled={!canEdit} aria-label="Download name" placeholder="Workbook" onChange={(e) => setL({ ...l, attachments: l.attachments.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
              <Input value={a.url} disabled={!canEdit} aria-label="Download link" placeholder="https://…" onChange={(e) => setL({ ...l, attachments: l.attachments.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)) })} />
              {canEdit ? <Icon label="Remove download" onClick={() => setL({ ...l, attachments: l.attachments.filter((_, j) => j !== i) })}><Trash2 /></Icon> : null}
            </div>
          ))}
          {canEdit ? <button type="button" className="text-sm text-brand hover:underline" onClick={() => setL({ ...l, attachments: [...l.attachments, { name: "", url: "" }] })}><Plus className="inline size-3.5" /> Add download</button> : null}
        </div>
      </div>
      <label className="flex items-start gap-2 text-sm text-ink">
        <input type="checkbox" className="mt-0.5 size-4" checked={l.freePreview} disabled={!canEdit} onChange={(e) => setL({ ...l, freePreview: e.target.checked })} />
        <span>Free preview <span className="block text-xs text-muted">Anyone signed in to your portal can watch it before buying.</span></span>
      </label>
      <div>
        <Label hint="checked on the server; answers stay hidden">Quiz</Label>
        <QuizEditor quiz={l.quiz} canEdit={canEdit} onChange={(quiz) => setL({ ...l, quiz })} generate={(existing) => writeQuizQuestionsAction(subAccountId, { title: l.title, notes: l.body, existing })} />
      </div>
      <div>
        <Label hint="a written answer the team reviews">Assignment</Label>
        {l.assignment ? (
          <div className="space-y-2 rounded-lg border border-line p-3">
            <Label htmlFor="la">What should students do?</Label>
            <Textarea id="la" rows={4} maxLength={2000} value={l.assignment.prompt} disabled={!canEdit} placeholder="Write down your last three cycle lengths and what you noticed." onChange={(e) => setL({ ...l, assignment: { ...l.assignment!, prompt: e.target.value } })} />
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" className="mt-0.5 size-4" checked={l.assignment.required} disabled={!canEdit} onChange={(e) => setL({ ...l, assignment: { ...l.assignment!, required: e.target.checked } })} />
              <span>Must be approved to complete the lesson <span className="block text-xs text-muted">Students can't use "Mark as complete" until you approve their answer.</span></span>
            </label>
            {canEdit ? <button type="button" className="text-sm text-danger hover:underline" onClick={() => setL({ ...l, assignment: null })}>Remove assignment</button> : null}
          </div>
        ) : canEdit ? (
          <button type="button" className="text-sm text-brand hover:underline" onClick={() => setL({ ...l, assignment: { prompt: "", required: false } })}><Plus className="inline size-3.5" /> Add assignment</button>
        ) : <p className="text-sm text-muted">None</p>}
      </div>
      {canEdit ? (
        <div className="flex justify-between gap-2 border-t border-line pt-4">
          <Button variant="ghost" className="text-danger" onClick={() => confirm("Delete this lesson?") && onDelete()}><Trash2 /> Delete</Button>
          <Button
            disabled={pending}
            onClick={() => {
              if (l.quiz) {
                const checked = quizSchema.safeParse(l.quiz);
                if (!checked.success) return void toast.error(checked.error.issues[0]?.message ?? "Check the quiz");
              }
              if (l.assignment) {
                const checked = assignmentSchema.safeParse(l.assignment);
                if (!checked.success) return void toast.error(checked.error.issues[0]?.message ?? "Check the assignment");
              }
              onSave(l);
            }}
          >{pending ? <Loader2 className="animate-spin" /> : null} Save lesson</Button>
        </div>
      ) : null}
    </div>
  );
}
