"use client";

import { INTAKE_UPLOAD_KINDS, INTAKE_UPLOADS, type IntakeUpload, type IntakeUploadKind } from "@asr/core/client-intake-form";
import { CheckCircle2, FileText, FileVideo, Library, Loader2, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Badge, Card } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { putFile } from "@/lib/media-upload";

type Result<T> = { ok: true; data: T } | { ok?: false; error: string };
type Added = { upload: IntakeUpload; ticked: string[] };

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const VIDEO_TYPES = ["video/mp4", "video/quicktime"];

export type IntakeFileActions = {
  onUpload: (form: FormData) => Promise<Result<Added>>;
  onStartVideo: (input: { kind: string; mime: string; size: number }) => Promise<Result<{ path: string; url: string; headers: Record<string, string>; storage: "supabase" | "r2" }>>;
  onFinishVideo: (input: { kind: string; path: string; name: string; mime: string; size: number; storage: "supabase" | "r2" }) => Promise<Result<Added>>;
  onRemove: (id: string) => Promise<Result<null>>;
};

/**
 * Logo, photos and testimonials, added from the onboarding form straight into the media library's brand and
 * testimonials folders. Several files at once; each kind's step ticks itself on the first upload. Files the team put
 * straight into the Library's matching folders show here too ("In your Library") and count the same; they're removed
 * in the Library, not here.
 */
export function IntakeUploads({
  initial,
  actions,
  onChange,
  onTicked,
  kinds = INTAKE_UPLOAD_KINDS,
}: {
  initial: IntakeUpload[];
  actions: IntakeFileActions;
  onChange: (uploads: IntakeUpload[]) => void;
  onTicked: (ticked: string[]) => void;
  /** The uploads the agency's onboarding steps ask for (docs/ONBOARDING-REVAMP.md §9). */
  kinds?: readonly IntakeUploadKind[];
}) {
  const [uploads, setUploads] = useState(initial);
  const [busy, setBusy] = useState<Partial<Record<IntakeUploadKind, number>>>({});
  const set = (next: IntakeUpload[]) => {
    setUploads(next);
    onChange(next);
  };
  const latest = useRef(uploads);
  latest.current = uploads;

  async function addOne(kind: IntakeUploadKind, file: File): Promise<Added | string> {
    if (VIDEO_TYPES.includes(file.type)) {
      const start = await actions.onStartVideo({ kind, mime: file.type, size: file.size });
      if (!start.ok) return start.error;
      if (!(await putFile(start.data, file))) return "The video didn't upload. Check your connection and try again.";
      const done = await actions.onFinishVideo({ kind, path: start.data.path, name: file.name, mime: file.type, size: file.size, storage: start.data.storage });
      return done.ok ? done.data : done.error;
    }
    const form = new FormData();
    form.set("kind", kind);
    form.set("file", file);
    const res = await actions.onUpload(form);
    return res.ok ? res.data : res.error;
  }

  async function add(kind: IntakeUploadKind, files: File[]) {
    if (!files.length) return;
    setBusy((b) => ({ ...b, [kind]: (b[kind] ?? 0) + files.length }));
    for (const file of files) {
      const res = await addOne(kind, file);
      setBusy((b) => ({ ...b, [kind]: Math.max(0, (b[kind] ?? 1) - 1) }));
      if (typeof res === "string") {
        toast.error(`${file.name}: ${res}`);
        continue;
      }
      set([res.upload, ...latest.current]);
      onTicked(res.ticked);
    }
  }

  async function remove(u: IntakeUpload) {
    const res = await actions.onRemove(u.id);
    if (!res.ok) return void toast.error(res.error);
    set(latest.current.filter((x) => x.id !== u.id));
    toast.success("Removed");
  }

  return (
    <Card className="scroll-mt-20">
      <div id="uploads" className="scroll-mt-20 border-b border-line px-5 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 flex-1 text-base font-semibold text-ink">Your files</h2>
          <Badge tone={kinds.every((k) => uploads.some((u) => u.kind === k)) ? "success" : "neutral"}>
            {kinds.filter((k) => uploads.some((u) => u.kind === k)).length}/{kinds.length}
          </Badge>
        </div>
        <p className="mt-1 text-sm text-muted">Add your logo, photos and testimonials here. They go straight to our team, so there&apos;s no need for Google Drive.</p>
      </div>
      <div className="divide-y divide-line">
        {kinds.map((kind) => {
          const spec = INTAKE_UPLOADS[kind];
          const mine = uploads.filter((u) => u.kind === kind);
          const accept = [...IMAGE_TYPES, ...(spec.video ? VIDEO_TYPES : [])].join(",");
          const inputId = `intake-upload-${kind}`;
          return (
            <section key={kind} className="px-5 py-4" aria-labelledby={`${inputId}-title`}>
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <h3 id={`${inputId}-title`} className="flex items-center gap-1.5 text-sm font-medium text-ink">
                    {mine.length ? <CheckCircle2 className="size-4 text-success" aria-hidden /> : null}
                    {spec.title}
                  </h3>
                  <p className="mt-0.5 text-xs text-muted">{spec.hint}</p>
                </div>
                <label htmlFor={inputId} className={cn(buttonClass("secondary", "sm"), "cursor-pointer focus-within:ring-2 focus-within:ring-brand/40")}>
                  <input
                    id={inputId}
                    type="file"
                    multiple={kind !== "logo"}
                    accept={accept}
                    className="sr-only"
                    onChange={(e) => {
                      const files = Array.from(e.currentTarget.files ?? []);
                      e.currentTarget.value = "";
                      void add(kind, files);
                    }}
                  />
                  {busy[kind] ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
                  {busy[kind] ? `Uploading ${busy[kind]}…` : mine.length ? "Add more" : "Upload"}
                </label>
              </div>
              {mine.length ? (
                <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
                  {mine.map((u) => (
                    <li key={u.id} className="group relative overflow-hidden rounded-lg border border-line bg-surface-muted">
                      {u.mime.startsWith("image/") && u.url ? (
                        // eslint-disable-next-line @next/next/no-img-element -- public library files of any size
                        <img src={u.url} alt={u.name} className="aspect-square w-full object-contain" loading="lazy" />
                      ) : (
                        <div className="flex aspect-square flex-col items-center justify-center gap-1 p-2 text-center text-xs text-muted">
                          {u.mime.startsWith("video/") ? <FileVideo className="size-6" aria-hidden /> : <FileText className="size-6" aria-hidden />}
                          <span className="line-clamp-2 break-all">{u.name}</span>
                        </div>
                      )}
                      {u.source === "library" ? (
                        <span className="absolute bottom-1 left-1 inline-flex items-center gap-1 rounded-md bg-surface/90 px-1.5 py-0.5 text-[10px] text-muted shadow-xs" title="Added by our team in your Library">
                          <Library className="size-3" aria-hidden />
                          In your Library
                        </span>
                      ) : (
                      <button
                        type="button"
                        onClick={() => void remove(u)}
                        className="absolute top-1 right-1 rounded-md bg-surface/90 p-1 text-muted shadow-xs hover:text-danger focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                        aria-label={`Remove ${u.name}`}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          );
        })}
      </div>
    </Card>
  );
}
