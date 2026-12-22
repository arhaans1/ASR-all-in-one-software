import { completeOnboarding, ensureLibraryTree, findSameFile, isJunkFile, syncOnboardingFiles, UserFacingError, type UploadTarget } from "@asr/core";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { runDataAction } from "@/lib/actions";
import { asUser, requireMediaLibrary, requireModule } from "@/lib/session";
import { cancelUpload, ensureHeicPreview, finishUpload, startUpload, uploadParts, type UploadScope } from "@/lib/uploads";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const uuid = z.string().uuid();
const target = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("library"), folderId: uuid.nullable().default(null), category: z.string().max(40).nullable().default(null) }),
  z.object({ kind: z.literal("contact"), contactId: uuid }),
  z.object({ kind: z.literal("intake"), slot: z.string().max(40) }),
  z.object({ kind: z.literal("question"), section: z.string().max(80), field: z.string().max(80) }),
]);
const kind = z.enum(["library", "contact", "intake", "question"]);
const token = z.string().max(8000);
const body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("start"), target, file: z.object({ name: z.string().max(1000), mime: z.string().max(200), size: z.number() }) }),
  /** Addresses for the next parts, or (none asked for) the parts that arrived. */
  z.object({ op: z.literal("parts"), kind, token, partNumbers: z.array(z.number().int()).max(100) }),
  z.object({ op: z.literal("finish"), kind, token }),
  z.object({ op: z.literal("cancel"), kind, token }),
  /** The Library folders for a folder someone uploads: path → id. */
  z.object({ op: z.literal("folders"), parentId: uuid.nullable(), paths: z.array(z.string().max(2000)).max(2000) }),
  /** Which files the Library already has in the same folder (same name and size), so a folder can be uploaded again. */
  z.object({ op: z.literal("have"), files: z.array(z.object({ folderId: uuid.nullable(), name: z.string().max(1000), size: z.number() })).max(200) }),
]);

/**
 * The upload tray's calls (lib/upload-store.ts, docs/R2.md "Uploading"): plain requests rather than server actions,
 * which run one at a time and would hold up the page while files go up. JSON only and from this site only, so another
 * site can't make a signed-in person's browser send one. Each checks the person's access again; what they may add is
 * decided as them (lib/uploads.ts).
 */
export async function POST(request: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId: sub } = await params;
  const site = request.headers.get("sec-fetch-site");
  if (!request.headers.get("content-type")?.startsWith("application/json") || (site && site !== "same-origin")) return Response.json({ error: "Invalid request." }, { status: 400 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!uuid.safeParse(sub).success || !parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 });
  const input = parsed.data;
  const result = await runDataAction<unknown>(async () => {
    switch (input.op) {
      case "start":
        return startUpload(await scopeFor(sub, input.target.kind), input.target, input.file);
      case "parts":
        return uploadParts(await scopeFor(sub, input.kind), input.token, input.partNumbers);
      case "finish":
        return finish(sub, input.kind, input.token);
      case "cancel":
        await cancelUpload(await scopeFor(sub, input.kind), input.token);
        return null;
      case "folders": {
        const s = await scopeFor(sub, "library");
        const made = await asUser((tx) => ensureLibraryTree(tx, s, input.parentId, input.paths));
        revalidatePath(`/s/${sub}/media`);
        return made;
      }
      case "have": {
        await requireMediaLibrary(sub);
        return asUser(async (tx) => {
          const out: boolean[] = [];
          for (const f of input.files) out.push(isJunkFile(f.name) || !!(await findSameFile(tx, sub, { folderId: f.folderId, name: f.name.slice(-200), sizeBytes: f.size })));
          return out;
        });
      }
    }
  }, `upload.${input.op}`);
  return Response.json(result, { headers: { "cache-control": "private, no-store" } });
}

async function scopeFor(sub: string, where: UploadTarget["kind"]): Promise<UploadScope> {
  const ctx = where === "contact" ? await requireModule(sub, "contacts") : where === "library" ? await requireMediaLibrary(sub) : await requireModule(sub, "onboarding");
  if (!ctx) throw new UserFacingError("You don't have access to this.");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId, as: asUser };
}

async function finish(sub: string, where: UploadTarget["kind"], ticket: string) {
  const done = await finishUpload(await scopeFor(sub, where), ticket);
  if (done.kind === "library") {
    const { file } = done;
    revalidatePath(`/s/${sub}/media`);
    // A logo, photo or testimonial ticks its onboarding step (docs/ONBOARDING-REVAMP.md "Files from the Library").
    const { ticked, unlocked } = await asUser((tx) => syncOnboardingFiles(tx, sub)).catch(() => ({ ticked: [] as string[], unlocked: false }));
    if (ticked.length) revalidatePath(`/s/${sub}/dashboard`, "layout");
    if (unlocked) revalidatePath(`/s/${sub}`, "layout");
    after(() => ensureHeicPreview(asUser, { ...file, subAccountId: sub }).catch((e: unknown) => console.error("photo preview failed", e instanceof Error ? e.message : "error")));
  } else if (done.kind === "contact") {
    revalidatePath("/s/[subAccountId]/contacts/[contactId]", "page");
  } else if (done.ticked.length) {
    revalidatePath(`/s/${sub}/dashboard`, "layout");
    const step = await asUser((tx) => completeOnboarding(tx, sub));
    if (step.unlocked) revalidatePath(`/s/${sub}`, "layout");
  }
  return done;
}
