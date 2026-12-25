"use client";

import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { assignmentSchema, type Assignment } from "@asr/core/course-assignment";
import { quizSchema, type Quiz } from "@asr/core/course-quiz";
import { isVimeoLink, videoEmbed, youtubeThumbnail } from "@asr/core/course-video";
import { isLibraryAttachment, lessonFileLabel, type LessonAttachment } from "@asr/core/lesson-images";
import { AlertTriangle, ChevronDown, ChevronRight, ClipboardPen, Clock, Copy, Eye, FileText, GripVertical, ImageIcon, Import, Link2, ListChecks, Loader2, Paperclip, Plus, Trash2, Video } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { LibraryPicker } from "@/components/library-picker";
import { ImageUploadButton } from "@/components/image-upload-button";
import { Badge, Button, Card, Input, Label, Select, Textarea } from "@/components/ui";
import { Dialog, Sheet } from "@/components/ui/overlay";
import { WrappedPlayer } from "@/components/video/wrapped-player";
import { courseContentAction, videoThumbnailAction, writeQuizQuestionsAction } from "../actions";
import { QuizEditor } from "./quiz-editor";
import { useRowClicks } from "@/components/row-link";
import { VideoLinkCheck } from "@/components/video/video-link-check";

type Lesson = { id: string; title: string; videoUrl: string; thumbnailUrl: string; body: string; attachments: LessonAttachment[]; quiz: Quiz | null; assignment: Assignment | null; freePreview: boolean };
/** A lesson's Library download as it is in the Library now (lessonFileInfo): its current name, or deleted. */
export type LibraryFileState = { name: string | null; mime: string | null; type: string | null; deleted: boolean };
/** The lessons' Library downloads by file id (docs/COURSES.md "Library files as downloads"). */
const LibraryFiles = createContext<Record<string, LibraryFileState>>({});
/** Library files on the lesson that were deleted from the Library (archived or gone). */
const deletedFiles = (l: Lesson, files: Record<string, LibraryFileState>) => l.attachments.filter((a) => isLibraryAttachment(a) && (files[a.file_id.toLowerCase()]?.deleted ?? false)).length;
/** A week from today (YYYY-MM-DD), the first date offered when a module switches to opening on a date. */
const nextWeek = () => new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
type Mod = { id: string; title: string; dripDays: number; dripOn: string | null; thumbnailUrl: string; lessons: Lesson[] };
export type Importable = { id: string; title: string; courseTitle: string; moduleTitle: string };

const M = (id: string) => `m:${id}`;
const L = (id: string) => `l:${id}`;
const raw = (id: string | number) => String(id).slice(2);
const isModule = (id: string | number) => String(id).startsWith("m:");

/** What kind of lesson it is, from what it has (video first). */
function lessonKind(l: Lesson): { label: string; Icon: typeof Video } {
  if (l.videoUrl) return { label: "Video lesson", Icon: Video };
  if (l.quiz) return { label: "Quiz lesson", Icon: ListChecks };
  if (l.assignment) return { label: "Assignment lesson", Icon: ClipboardPen };
  if (l.attachments.length) return { label: "Downloads", Icon: Paperclip };
  return { label: "Text lesson", Icon: FileText };
}

/**
 * The course builder (docs/COURSES.md "Course builder"): drag modules and lessons by their handle (mouse, touch, or the
 * keyboard: Space, arrows, Space), lessons can move to another module; collapse modules; duplicate a lesson; import a
 * lesson from another course. The whole order is saved at once after each drop.
 */
export function ContentEditor({ subAccountId, courseId, modules, canEdit, importable = [], libraryFiles = {} }: { subAccountId: string; courseId: string; modules: Mod[]; canEdit: boolean; importable?: Importable[]; libraryFiles?: Record<string, LibraryFileState> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState<Lesson | null>(null);
  const [layout, setLayout] = useState(modules);
  const [importTo, setImportTo] = useState<Mod | null>(null);
  const [moduleImage, setModuleImage] = useState<Mod | null>(null);
  useEffect(() => setLayout(modules), [modules]);
  const storeKey = `course-collapsed:${courseId}`;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  useEffect(() => {
    try {
      setCollapsed(new Set(JSON.parse(localStorage.getItem(storeKey) ?? "[]") as string[]));
    } catch {
      /* nothing stored */
    }
  }, [storeKey]);
  const setFolded = (next: Set<string>) => {
    setCollapsed(next);
    try {
      localStorage.setItem(storeKey, JSON.stringify([...next]));
    } catch {
      /* private mode */
    }
  };
  const toggle = (id: string) => {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFolded(next);
  };

  const run = (op: Parameters<typeof courseContentAction>[2], after?: (id: string | null) => void) =>
    start(async () => {
      const res = await courseContentAction(subAccountId, courseId, op);
      if (!res.ok) {
        setLayout(modules);
        return void toast.error(res.error);
      }
      after?.(res.data);
      router.refresh();
    });

  // ── Drag and drop ──
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const [dragging, setDragging] = useState<string | null>(null);
  const before = useRef<string>("");
  const shape = (ms: Mod[]) => JSON.stringify(ms.map((m) => [m.id, m.lessons.map((l) => l.id)]));
  // A dragged module only lands among modules; a dragged lesson among lessons and modules (an empty or folded one).
  const collision: CollisionDetection = (args) => {
    const module = isModule(args.active.id);
    return closestCenter({ ...args, droppableContainers: args.droppableContainers.filter((c) => (module ? isModule(c.id) : !isModule(c.id) || collapsed.has(raw(c.id)) || layout.find((m) => m.id === raw(c.id))?.lessons.length === 0 || String(c.id).startsWith("d:"))) });
  };
  const moduleOf = (ms: Mod[], id: string | number) => {
    const s = String(id);
    if (isModule(s) || s.startsWith("d:")) return ms.findIndex((m) => m.id === raw(s));
    return ms.findIndex((m) => m.lessons.some((l) => l.id === raw(s)));
  };
  function onDragStart(e: DragStartEvent) {
    setDragging(String(e.active.id));
    before.current = shape(layout);
  }
  function onDragOver(e: DragOverEvent) {
    const { active, over } = e;
    if (!over || isModule(active.id)) return;
    setLayout((ms) => {
      const from = moduleOf(ms, active.id);
      const to = moduleOf(ms, over.id);
      if (from < 0 || to < 0 || from === to) return ms;
      const lesson = ms[from]!.lessons.find((l) => l.id === raw(active.id))!;
      const overIndex = ms[to]!.lessons.findIndex((l) => l.id === raw(over.id));
      const at = overIndex < 0 ? ms[to]!.lessons.length : overIndex;
      return ms.map((m, i) =>
        i === from ? { ...m, lessons: m.lessons.filter((l) => l.id !== lesson.id) } : i === to ? { ...m, lessons: [...m.lessons.slice(0, at), lesson, ...m.lessons.slice(at)] } : m,
      );
    });
  }
  function onDragEnd(e: DragEndEvent) {
    setDragging(null);
    const { active, over } = e;
    let next = layout;
    if (over && active.id !== over.id) {
      if (isModule(active.id)) {
        const a = layout.findIndex((m) => m.id === raw(active.id));
        const b = layout.findIndex((m) => m.id === raw(over.id));
        if (a >= 0 && b >= 0) next = arrayMove(layout, a, b);
      } else {
        const mi = moduleOf(layout, active.id);
        const m = layout[mi];
        if (m && !isModule(over.id) && !String(over.id).startsWith("d:")) {
          const a = m.lessons.findIndex((l) => l.id === raw(active.id));
          const b = m.lessons.findIndex((l) => l.id === raw(over.id));
          if (a >= 0 && b >= 0 && a !== b) next = layout.map((x, i) => (i === mi ? { ...x, lessons: arrayMove(x.lessons, a, b) } : x));
        }
      }
    }
    setLayout(next);
    if (shape(next) === before.current) return;
    run({ op: "reorder", layout: next.map((m) => ({ id: m.id, lessons: m.lessons.map((l) => l.id) })) }, () => toast.success("Order saved."));
  }

  const draggedLesson = dragging && !isModule(dragging) ? raw(dragging) : null;

  return (
    <LibraryFiles.Provider value={libraryFiles}>
    <div className="max-w-3xl space-y-4" data-testid="course-builder">
      {layout.length > 1 ? (
        <div className="flex justify-end gap-3 text-sm">
          <button type="button" className="text-brand hover:underline" onClick={() => setFolded(new Set(layout.map((m) => m.id)))}>Collapse all</button>
          <button type="button" className="text-brand hover:underline" onClick={() => setFolded(new Set())}>Expand all</button>
        </div>
      ) : null}
      <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => { setDragging(null); setLayout(modules); }}>
        <SortableContext items={layout.map((m) => M(m.id))} strategy={verticalListSortingStrategy}>
          {layout.map((m) => (
            <ModuleCard key={m.id} m={m} canEdit={canEdit} open={!collapsed.has(m.id)} onToggle={() => toggle(m.id)}>
              {(handle) => (
                <>
                  <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-3">
                    {canEdit ? handle : null}
                    <button type="button" aria-label={`${collapsed.has(m.id) ? "Expand" : "Collapse"} ${m.title}`} aria-expanded={!collapsed.has(m.id)} title={collapsed.has(m.id) ? "Expand" : "Collapse"} onClick={() => toggle(m.id)} className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink [&_svg]:size-4">
                      {collapsed.has(m.id) ? <ChevronRight /> : <ChevronDown />}
                    </button>
                    {canEdit ? (
                      <Input defaultValue={m.title} aria-label="Module name" className="h-8 max-w-xs font-medium" onBlur={(e) => e.target.value !== m.title && run({ op: "updateModule", id: m.id, title: e.target.value, dripDays: m.dripDays })} />
                    ) : (
                      <p className="font-medium text-ink">{m.title}</p>
                    )}
                    {collapsed.has(m.id) ? <span className="text-xs text-muted">{m.lessons.length === 1 ? "1 lesson" : `${m.lessons.length} lessons`}</span> : null}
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
                    {m.thumbnailUrl.startsWith("https://") ? <span data-module-thumb aria-hidden="true" className="aspect-video w-12 rounded border border-line bg-cover bg-center" style={{ backgroundImage: `url(${JSON.stringify(m.thumbnailUrl)})` }} /> : null}
                    {canEdit ? (
                      <div className="ml-auto flex">
                        <Icon label={`Image for ${m.title}`} onClick={() => setModuleImage(m)}><ImageIcon /></Icon>
                        <Icon label="Delete module" onClick={() => confirm(`Delete “${m.title}” and its lessons?`) && run({ op: "deleteModule", id: m.id })}><Trash2 /></Icon>
                      </div>
                    ) : null}
                  </div>
                  {collapsed.has(m.id) ? null : (
                    <SortableContext items={m.lessons.map((l) => L(l.id))} strategy={verticalListSortingStrategy}>
                      <ul className="divide-y divide-line" data-module-lessons={m.title}>
                        {m.lessons.map((l) => (
                          <LessonRow key={l.id} l={l} canEdit={canEdit} ghost={draggedLesson === l.id} onOpen={() => setEditing(l)} onDuplicate={() => run({ op: "duplicateLesson", id: l.id }, () => toast.success(`Duplicated “${l.title}”.`))} />
                        ))}
                        {m.lessons.length === 0 ? <EmptyDrop id={m.id} /> : null}
                        {canEdit ? (
                          <li className="flex flex-wrap gap-x-4 gap-y-1 px-4 py-2">
                            <button type="button" className="inline-flex items-center gap-1 text-sm text-brand hover:underline" disabled={pending} onClick={() => run({ op: "addLesson", moduleId: m.id, title: "New lesson" }, (id) => id && setEditing({ id, title: "New lesson", videoUrl: "", thumbnailUrl: "", body: "", attachments: [], quiz: null, assignment: null, freePreview: false }))}>
                              <Plus className="size-3.5" /> Add lesson
                            </button>
                            {importable.length ? (
                              <button type="button" className="inline-flex items-center gap-1 text-sm text-brand hover:underline" disabled={pending} onClick={() => setImportTo(m)} aria-label={`Import a lesson into ${m.title}`}>
                                <Import className="size-3.5" /> Import lesson
                              </button>
                            ) : null}
                          </li>
                        ) : null}
                      </ul>
                    </SortableContext>
                  )}
                </>
              )}
            </ModuleCard>
          ))}
        </SortableContext>
      </DndContext>
      {canEdit ? <Button variant="secondary" disabled={pending} onClick={() => run({ op: "addModule", title: `Module ${layout.length + 1}` })}><Plus /> Add module</Button> : null}
      {canEdit && layout.length ? <p className="text-xs text-muted">Drag the handles to reorder modules and lessons, also into another module. On a keyboard: focus a handle, press Space, use the arrow keys, then Space again.</p> : null}

      <Sheet open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title="Lesson">
        {editing ? <LessonForm key={editing.id} subAccountId={subAccountId} lesson={editing} canEdit={canEdit} pending={pending} onSave={(l) => run({ op: "updateLesson", ...l }, () => { toast.success("Lesson saved."); setEditing(null); })} onDelete={() => run({ op: "deleteLesson", id: editing.id }, () => setEditing(null))} /> : null}
      </Sheet>
      <Dialog open={!!moduleImage} onOpenChange={(o) => !o && setModuleImage(null)} title={moduleImage ? `Image for ${moduleImage.title}` : "Module image"} description="Optional. Shown as the module's header in the member portal. 1280×720 (16:9) works best.">
        {moduleImage ? (
          <ModuleImageForm
            key={moduleImage.id}
            subAccountId={subAccountId}
            url={moduleImage.thumbnailUrl}
            pending={pending}
            onSave={(url) => {
              run({ op: "updateModule", id: moduleImage.id, title: moduleImage.title, dripDays: moduleImage.dripDays, thumbnailUrl: url }, () => {
                toast.success(url ? "Module image saved." : "Module image removed.");
                setModuleImage(null);
              });
            }}
          />
        ) : null}
      </Dialog>
      <Dialog open={!!importTo} onOpenChange={(o) => !o && setImportTo(null)} title="Import lesson from another course" description="A copy of the lesson, with its video, text, downloads, quiz and assignment, goes at the end of this module. Students' progress isn't copied.">
        {importTo ? <ImportLesson importable={importable} pending={pending} onImport={(lessonId) => run({ op: "importLesson", moduleId: importTo.id, lessonId }, () => { toast.success(`Lesson imported into “${importTo.title}”.`); setImportTo(null); })} /> : null}
      </Dialog>
    </div>
    </LibraryFiles.Provider>
  );
}

function ModuleCard({ m, canEdit, children }: { m: Mod; canEdit: boolean; open: boolean; onToggle: () => void; children: (handle: React.ReactNode) => React.ReactNode }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: M(m.id), disabled: !canEdit });
  const handle = (
    <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Drag ${m.title}`} title="Drag to reorder" className="cursor-grab touch-none rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink active:cursor-grabbing [&_svg]:size-4">
      <GripVertical />
    </button>
  );
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={isDragging ? "relative z-10 opacity-80" : undefined} data-module={m.title}>
      <Card>{children(handle)}</Card>
    </div>
  );
}

function LessonRow({ l, canEdit, ghost, onOpen, onDuplicate }: { l: Lesson; canEdit: boolean; ghost: boolean; onOpen: () => void; onDuplicate: () => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: L(l.id), disabled: !canEdit });
  const kind = lessonKind(l);
  const missing = deletedFiles(l, useContext(LibraryFiles));
  useRowClicks();
  return (
    <li data-click-row="" ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={`flex items-center gap-2 bg-surface px-3 py-2.5 hover:bg-surface-muted/60 ${isDragging || ghost ? "relative z-10 opacity-70 shadow-sm" : ""}`} data-lesson={l.title}>
      {canEdit ? (
        <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Drag ${l.title}`} title="Drag to reorder" className="cursor-grab touch-none rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink active:cursor-grabbing [&_svg]:size-4">
          <GripVertical />
        </button>
      ) : null}
      <kind.Icon className={`size-4 shrink-0 ${kind.label === "Video lesson" ? "text-brand" : "text-muted"}`} aria-label={kind.label} role="img" />
      <button type="button" data-row-link="" className="min-w-0 flex-1 truncate text-left text-sm text-ink hover:underline" onClick={onOpen}>{l.title}</button>
      {l.quiz ? <span title={`Quiz: ${l.quiz.questions.length} questions`} className="hidden items-center gap-1 text-xs text-muted sm:inline-flex"><ListChecks className="size-3.5" /> Quiz</span> : null}
      {l.freePreview ? <span title="Anyone signed in to your portal can watch this lesson" className="hidden items-center gap-1 text-xs text-muted sm:inline-flex"><Eye className="size-3.5" /> Free preview</span> : null}
      {l.assignment ? <span title="This lesson has an assignment" className="hidden items-center gap-1 text-xs text-muted sm:inline-flex"><ClipboardPen className="size-3.5" /> Assignment</span> : null}
      {missing ? <span title="A download's file was deleted from the Library: members don't see it. Open the lesson to replace or remove it." className="inline-flex items-center gap-1 text-xs text-danger" data-deleted-download><AlertTriangle className="size-3.5" /> File deleted from Library</span> : null}
      {canEdit ? <Icon label={`Duplicate ${l.title}`} onClick={onDuplicate}><Copy /></Icon> : null}
    </li>
  );
}

/** Where a lesson lands in a module that has none. */
function EmptyDrop({ id }: { id: string }) {
  const { setNodeRef, isOver } = useDroppable({ id: `d:${id}` });
  return <li ref={setNodeRef} className={`px-4 py-3 text-sm ${isOver ? "bg-brand/5 text-ink" : "text-muted"}`}>No lessons yet. Add one, or drag one here.</li>;
}

function ImportLesson({ importable, pending, onImport }: { importable: Importable[]; pending: boolean; onImport: (lessonId: string) => void }) {
  const [pick, setPick] = useState("");
  const byCourse = new Map<string, Importable[]>();
  for (const l of importable) byCourse.set(l.courseTitle, [...(byCourse.get(l.courseTitle) ?? []), l]);
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="import-lesson">Lesson to import</Label>
        <Select id="import-lesson" value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">Pick a lesson…</option>
          {[...byCourse].map(([course, lessons]) => (
            <optgroup key={course} label={course}>
              {lessons.map((l) => (
                <option key={l.id} value={l.id}>{`${l.moduleTitle} · ${l.title}`}</option>
              ))}
            </optgroup>
          ))}
        </Select>
      </div>
      <Button disabled={!pick || pending} onClick={() => onImport(pick)}>
        {pending ? <Loader2 className="animate-spin" /> : <Import />} Import
      </Button>
    </div>
  );
}

function Icon({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-30 [&_svg]:size-4">{children}</button>;
}

/** A module's header image in the portal (docs/COURSES.md "Module images"): a link, an upload or a Library image. */
function ModuleImageForm({ subAccountId, url, pending, onSave }: { subAccountId: string; url: string; pending: boolean; onSave: (url: string) => void }) {
  const [v, setV] = useState(url);
  return (
    <div className="space-y-3">
      <Label htmlFor="mth">Image link</Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input id="mth" type="url" value={v} placeholder="https://…" className="min-w-0 flex-1 basis-48" onChange={(e) => setV(e.target.value)} />
        <ImageUploadButton folder="lms_banners" subAccountId={subAccountId} onUploaded={setV} />
        <LibraryPicker kind="image" ariaLabel="Add a module image from Library" subAccountId={subAccountId} onPick={(f) => setV(f.url)} />
      </div>
      {v.startsWith("https://") ? <div className="aspect-video w-48 rounded-md border border-line bg-cover bg-center" style={{ backgroundImage: `url(${JSON.stringify(v)})` }} role="img" aria-label="Module image preview" /> : null}
      <div className="flex justify-end gap-2">
        {url ? <Button type="button" variant="secondary" disabled={pending} onClick={() => onSave("")}>Remove image</Button> : null}
        <Button type="button" disabled={pending || v.trim() === url} onClick={() => onSave(v.trim())}>Save image</Button>
      </div>
    </div>
  );
}

/** "Use the video's thumbnail": YouTube's own image straight away, Vimeo's from its oEmbed on the server. */
function VideoThumbButton({ subAccountId, videoUrl, onFound }: { subAccountId: string; videoUrl: string; onFound: (url: string) => void }) {
  const [busy, setBusy] = useState(false);
  const yt = youtubeThumbnail(videoUrl);
  if (!yt && !isVimeoLink(videoUrl)) return null;
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      disabled={busy}
      onClick={async () => {
        if (yt) return onFound(yt);
        setBusy(true);
        const r = await videoThumbnailAction(subAccountId, videoUrl);
        setBusy(false);
        if (r.ok) onFound(r.data);
        else toast.error(r.error);
      }}
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Video className="size-4" />} Use the video&apos;s thumbnail
    </Button>
  );
}

function LessonForm({ subAccountId, lesson, canEdit, pending, onSave, onDelete }: { subAccountId: string; lesson: Lesson; canEdit: boolean; pending: boolean; onSave: (l: Lesson) => void; onDelete: () => void }) {
  const [l, setL] = useState(lesson);
  // Files picked in this form, so their names show before the lesson is saved.
  const known = useContext(LibraryFiles);
  const [picked, setPicked] = useState<Record<string, LibraryFileState>>({});
  const fileState = (id: string) => picked[id.toLowerCase()] ?? known[id.toLowerCase()];
  const setAttachment = (i: number, a: LessonAttachment) => setL({ ...l, attachments: l.attachments.map((x, j) => (j === i ? a : x)) });
  const pick = (f: { id: string; name: string; mime: string }) => {
    setPicked((p) => ({ ...p, [f.id.toLowerCase()]: { name: f.name, mime: f.mime, type: lessonFileLabel(f.mime), deleted: false } }));
    return f.id;
  };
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
      <div>
        <Label htmlFor="lth" hint="optional: shown with the lesson in the member portal's lesson list (1280×720)">Thumbnail</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input id="lth" type="url" value={l.thumbnailUrl} disabled={!canEdit} placeholder="https://…" className="min-w-0 flex-1 basis-48" onChange={(e) => setL({ ...l, thumbnailUrl: e.target.value })} />
          {canEdit ? <ImageUploadButton folder="lms_banners" subAccountId={subAccountId} onUploaded={(url) => setL({ ...l, thumbnailUrl: url })} /> : null}
          {canEdit ? <LibraryPicker kind="image" ariaLabel="Add a thumbnail from Library" subAccountId={subAccountId} onPick={(f) => setL({ ...l, thumbnailUrl: f.url })} /> : null}
          {canEdit ? <VideoThumbButton subAccountId={subAccountId} videoUrl={l.videoUrl} onFound={(url) => setL({ ...l, thumbnailUrl: url })} /> : null}
        </div>
        {l.thumbnailUrl.startsWith("https://") ? (
          <div className="mt-2 flex items-center gap-3">
            <div className="aspect-video w-40 rounded-md border border-line bg-cover bg-center" style={{ backgroundImage: `url(${JSON.stringify(l.thumbnailUrl)})` }} role="img" aria-label="Thumbnail preview" />
            {canEdit ? <button type="button" className="text-sm text-muted hover:text-danger hover:underline" onClick={() => setL({ ...l, thumbnailUrl: "" })}>Remove thumbnail</button> : null}
          </div>
        ) : null}
      </div>
      <div><Label htmlFor="lb">Lesson notes</Label><Textarea id="lb" rows={6} value={l.body} disabled={!canEdit} onChange={(e) => setL({ ...l, body: e.target.value })} /></div>
      <div>
        <Label hint="workbooks, worksheets, PDFs: a file from the Library or a web link">Downloads</Label>
        <div className="space-y-2" data-lesson-downloads>
          {l.attachments.map((a, i) =>
            isLibraryAttachment(a) ? (
              <LibraryDownload
                key={`${i}:${a.file_id}`}
                subAccountId={subAccountId}
                attachment={a}
                file={fileState(a.file_id)}
                canEdit={canEdit}
                onLabel={(name) => setAttachment(i, { ...a, name })}
                onReplace={(f) => setAttachment(i, { name: a.name, file_id: pick(f) })}
                onRemove={() => setL({ ...l, attachments: l.attachments.filter((_, j) => j !== i) })}
              />
            ) : (
              <div key={i} className="flex gap-2">
                <Input value={a.name} disabled={!canEdit} aria-label="Download name" placeholder="Workbook" onChange={(e) => setAttachment(i, { ...a, name: e.target.value })} />
                <Input value={a.url} disabled={!canEdit} aria-label="Download link" placeholder="https://…" onChange={(e) => setAttachment(i, { ...a, url: e.target.value })} />
                {canEdit ? <Icon label="Remove download" onClick={() => setL({ ...l, attachments: l.attachments.filter((_, j) => j !== i) })}><Trash2 /></Icon> : null}
              </div>
            ),
          )}
          {canEdit ? (
            <div className="flex flex-wrap items-center gap-3">
              <LibraryPicker kind="download" ariaLabel="Add a download from Library" subAccountId={subAccountId} onPick={(f) => setL({ ...l, attachments: [...l.attachments, { name: "", file_id: pick(f) }] })} />
              <button type="button" className="text-sm text-brand hover:underline" onClick={() => setL({ ...l, attachments: [...l.attachments, { name: "", url: "" }] })}><Plus className="inline size-3.5" /> Add link</button>
            </div>
          ) : null}
          {l.attachments.some(isLibraryAttachment) ? <p className="text-xs text-muted">Library files download only for members who can open this lesson, and keep working if you rename or move them in the Library.</p> : null}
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
        <Label hint="an answer the team reviews">Assignment</Label>
        {l.assignment ? (
          <div className="space-y-2 rounded-lg border border-line p-3">
            <Label htmlFor="la">What should students do?</Label>
            <Textarea id="la" rows={4} maxLength={2000} value={l.assignment.prompt} disabled={!canEdit} placeholder="Write down your last three cycle lengths and what you noticed." onChange={(e) => setL({ ...l, assignment: { ...l.assignment!, prompt: e.target.value } })} />
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" className="mt-0.5 size-4" checked={l.assignment.required} disabled={!canEdit} onChange={(e) => setL({ ...l, assignment: { ...l.assignment!, required: e.target.checked } })} />
              <span>Must be approved to complete the lesson <span className="block text-xs text-muted">Students can't use "Mark as complete" until you approve their answer.</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" className="mt-0.5 size-4" checked={l.assignment.files} disabled={!canEdit} onChange={(e) => setL({ ...l, assignment: { ...l.assignment!, files: e.target.checked } })} />
              <span>Students can attach files <span className="block text-xs text-muted">Up to 3 files with their answer: PDF, Word, Excel, PowerPoint or photos, 10 MB each. Only your team sees them.</span></span>
            </label>
            {canEdit ? <button type="button" className="text-sm text-danger hover:underline" onClick={() => setL({ ...l, assignment: null })}>Remove assignment</button> : null}
          </div>
        ) : canEdit ? (
          <button type="button" className="text-sm text-brand hover:underline" onClick={() => setL({ ...l, assignment: { prompt: "", required: false, files: false } })}><Plus className="inline size-3.5" /> Add assignment</button>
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

/**
 * A lesson download that's a Library file (docs/COURSES.md "Library files as downloads"): its current name and type, an
 * optional label members see instead, and a clear warning once the file is deleted from the Library.
 */
function LibraryDownload({ subAccountId, attachment, file, canEdit, onLabel, onReplace, onRemove }: {
  subAccountId: string;
  attachment: { name: string; file_id: string };
  file: LibraryFileState | undefined;
  canEdit: boolean;
  onLabel: (name: string) => void;
  onReplace: (f: { id: string; name: string; mime: string }) => void;
  onRemove: () => void;
}) {
  const deleted = file?.deleted ?? false;
  return (
    <div className={`space-y-2 rounded-lg border p-2.5 ${deleted ? "border-danger/40 bg-danger/5" : "border-line"}`} data-library-download={attachment.file_id} data-deleted={deleted ? "true" : undefined}>
      <div className="flex items-center gap-2">
        {deleted ? <AlertTriangle className="size-4 shrink-0 text-danger" aria-hidden /> : <FileText className="size-4 shrink-0 text-muted" aria-hidden />}
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink" title={file?.name ?? undefined}>{file?.name ?? "Library file"}</span>
        {file?.type && !deleted ? <Badge>{file.type}</Badge> : null}
        {deleted ? <Badge tone="danger">File deleted from Library</Badge> : <Badge tone="brand"><Link2 className="size-3" aria-hidden /> Library</Badge>}
        {canEdit ? <Icon label="Remove download" onClick={onRemove}><Trash2 /></Icon> : null}
      </div>
      <Input value={attachment.name} disabled={!canEdit} aria-label="Download label" placeholder={file?.name ? `Label (optional, shows “${file.name}”)` : "Label (optional)"} onChange={(e) => onLabel(e.target.value)} />
      {deleted ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-xs text-danger">Members don&apos;t see this download any more. Replace it with a file from the Library, or remove it.</p>
          {canEdit ? <LibraryPicker kind="download" label="Replace" ariaLabel="Replace the deleted file from Library" subAccountId={subAccountId} onPick={onReplace} /> : null}
        </div>
      ) : null}
    </div>
  );
}
