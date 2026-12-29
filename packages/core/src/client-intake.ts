import { clientIntake, clientIntakeSecrets, mediaAssets, mediaFolders, projects, projectTasks, type UserTx } from "@asr/db";
import { and, arrayContains, desc, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { FINISHED_PROJECT_STATUSES } from "./project-templates";
import { decryptSecret, encryptSecret } from "./ai";
import { limitLabel, mediaFileUrl, UPLOAD_LIMITS, type FileStorage } from "./file-storage";
import { blockedFileReason, isPublicMime, storedFileType } from "./file-types";
import {
  INTAKE_FILE_ACCEPT_LABELS,
  INTAKE_UPLOAD_CATEGORIES,
  INTAKE_UPLOADS,
  intakeAssetFolders,
  intakeUploadKindOf,
  intakeFileAccepts,
  intakeFileClass,
  intakeQuestionTag,
  withQuestionFiles,
  type IntakeField,
  type IntakeQuestionFile,
  intakeProgress,
  intakeAnswersView,
  intakeCamPatch,
  intakeCamValues,
  intakeStepsDone,
  isIntakeUploadKind,
  type IntakeCamField,
  type IntakeSectionView,
  parseIntakeSection,
  type IntakeAnswers,
  type IntakeSecretKind,
  type IntakeUpload,
  type IntakeUploadKind,
} from "./client-intake-form";
import { isPermissionDenied, storageLimitMessage, UserFacingError } from "./errors";
import { getTaxProfile, isValidGstin, saveTaxProfile } from "./gst";
// Payments code is loaded only when a gateway is connected, so the pages that read intakes (the account layout's
// onboarding lock, projects) don't carry it (docs/ARCHITECTURE.md "Paused accounts' billing code").
import type { verifyCredentials } from "./payment-providers";
import { getCamInputs, patchCamInputs } from "./ai-gen/jobs";
import { listSubAccountTeam } from "./team";
import { MEDIA_MAX_BYTES, MEDIA_MIME, MEDIA_VIDEO_MIME } from "./media";
import { accountIntakeForm } from "./delivery";

export * from "./client-intake-form";

/**
 * The client's onboarding intake (docs/PROJECTS.md "Onboarding intake"): their answers, saved section by section as they
 * type, and the logins they share. Logins are sealed with APP_ENCRYPTION_KEY here, before they reach the database;
 * only agency staff with onboarding.view_secrets can read them back (readIntakeSecrets).
 */

type Scope = { agencyId: string; subAccountId: string; userId: string };
export type IntakeStatus = "not_started" | "in_progress" | "submitted";

export type ClientIntake = {
  answers: IntakeAnswers;
  status: IntakeStatus;
  completion: number;
  submittedAt: string | null;
  updatedAt: string | null;
  /** Which logins are saved (never the values). */
  secretsSaved: { kind: IntakeSecretKind; updatedAt: string }[];
};

const SECRET_KINDS: IntakeSecretKind[] = ["domain_login", "domain_password", "gateway_login", "gateway_password", "gateway_key_secret"];

/** The intake for a client account (empty if nobody has started it). Nothing for people who can't see it. */
export async function getClientIntake(tx: UserTx, subAccountId: string): Promise<ClientIntake> {
  const [[row], saved] = await Promise.all([
    tx.select().from(clientIntake).where(eq(clientIntake.subAccountId, subAccountId)),
    tx.execute<{ kind: IntakeSecretKind; updated_at: string | Date }>(sql`select kind, updated_at from app.intake_secrets_saved(${subAccountId}::uuid)`),
  ]);
  return {
    answers: (row?.answers ?? {}) as IntakeAnswers,
    status: (row?.status ?? "not_started") as IntakeStatus,
    completion: row?.completion ?? 0,
    submittedAt: row?.submittedAt?.toISOString() ?? null,
    updatedAt: row?.updatedAt?.toISOString() ?? null,
    secretsSaved: saved.map((s) => ({ kind: s.kind, updatedAt: new Date(s.updated_at).toISOString() })),
  };
}

async function writeAnswers(tx: UserTx, scope: Scope, answers: IntakeAnswers, submit: boolean, saved: ClientIntake["secretsSaved"]) {
  // The completion counts the questions of the account's own form (the agency's, docs/ONBOARDING-REVAMP.md §9), its
  // file questions by the files they have.
  const [{ sections }, files] = await Promise.all([accountIntakeForm(tx, scope.subAccountId), listIntakeQuestionFiles(tx, scope.subAccountId)]);
  const completion = intakeProgress(withQuestionFiles(answers, files), saved.map((s) => s.kind), sections).percent;
  const values = {
    answers,
    completion,
    updatedBy: scope.userId,
    ...(submit ? { status: "submitted" as const, submittedAt: new Date() } : {}),
  };
  try {
    const [row] = await tx
      .insert(clientIntake)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, status: submit ? "submitted" : "in_progress", ...values })
      .onConflictDoUpdate({
        target: clientIntake.subAccountId,
        // A submitted intake stays submitted when the client corrects an answer later.
        set: { ...values, status: submit ? "submitted" : sql`case when ${clientIntake.status} = 'submitted' then 'submitted' else 'in_progress' end` },
      })
      .returning({ status: clientIntake.status, completion: clientIntake.completion });
    return { status: row!.status as IntakeStatus, completion: row!.completion };
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You can't change this onboarding form.");
    throw error;
  }
}

/** The first problem with a section's answers, in words: which question, and what's wrong. */
function intakeIssue(error: unknown, section: { fields: { key: string; label: string }[] }): string {
  const issue = (error as { issues?: { path: (string | number)[]; message: string }[] }).issues?.[0];
  const field = section.fields.find((f) => f.key === issue?.path[0]);
  const message = issue?.message && !/^(Invalid|Expected)/.test(issue.message) ? issue.message : "check this answer";
  return field ? `${field.label}: ${message}` : "Check your answers in this section.";
}

/** Saves one section's answers (merged over what's saved) and returns the new completion. */
export async function saveIntakeSection(tx: UserTx, scope: Scope, sectionKey: string, values: unknown) {
  const { sections } = await accountIntakeForm(tx, scope.subAccountId);
  if (!sections.some((s) => s.key === sectionKey)) throw new UserFacingError("Unknown section.");
  let section: Record<string, unknown>;
  try {
    section = parseIntakeSection(sectionKey, values, sections);
  } catch (error) {
    if ((error as { name?: string }).name === "ZodError") throw new UserFacingError(intakeIssue(error, sections.find((s) => s.key === sectionKey)!));
    throw error;
  }
  if (typeof section.gstin === "string" && section.gstin) {
    const gstin = section.gstin.replace(/\s/g, "").toUpperCase();
    section.gstin = gstin;
    if (!isValidGstin(gstin)) throw new UserFacingError("That GSTIN doesn't look right. It's 15 letters and numbers, like 29ABCDE1234F1ZW.");
  }
  const current = await getClientIntake(tx, scope.subAccountId);
  const answers: IntakeAnswers = { ...current.answers, [sectionKey]: { ...(current.answers[sectionKey] ?? {}), ...section } };
  return { ...(await writeAnswers(tx, scope, answers, false, current.secretsSaved)), answers };
}

/** The client says they're done (they can still change answers afterwards). */
export async function submitIntake(tx: UserTx, scope: Scope) {
  const current = await getClientIntake(tx, scope.subAccountId);
  return writeAnswers(tx, scope, current.answers, true, current.secretsSaved);
}

/** Seals and saves one login (or removes it when empty). The value is never returned. */
export async function saveIntakeSecret(tx: UserTx, subAccountId: string, kind: IntakeSecretKind, value: string | null) {
  if (!SECRET_KINDS.includes(kind)) throw new UserFacingError("Unknown login.");
  const plain = (value ?? "").trim();
  if (plain.length > 500) throw new UserFacingError("That's too long.");
  try {
    await tx.execute(sql`select app.save_intake_secret(${subAccountId}::uuid, ${kind}, ${plain ? encryptSecret(plain) : null})`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You can't change this onboarding form.");
    throw error;
  }
}

/** Saves one login from the form and updates the completion (saved logins count). */
export async function saveIntakeLogin(tx: UserTx, scope: Scope, kind: IntakeSecretKind, value: string | null) {
  await saveIntakeSecret(tx, scope.subAccountId, kind, value);
  const current = await getClientIntake(tx, scope.subAccountId);
  return writeAnswers(tx, scope, current.answers, false, current.secretsSaved);
}

/** The shared logins, decrypted: only for agency staff with onboarding.view_secrets (row-level security returns none to anyone else). */
export async function readIntakeSecrets(tx: UserTx, subAccountId: string): Promise<{ kind: IntakeSecretKind; value: string; updatedAt: string }[]> {
  const rows = await tx
    .select({ kind: clientIntakeSecrets.kind, encryptedValue: clientIntakeSecrets.encryptedValue, updatedAt: clientIntakeSecrets.updatedAt })
    .from(clientIntakeSecrets)
    .where(eq(clientIntakeSecrets.subAccountId, subAccountId));
  return rows.map((r) => ({ kind: r.kind as IntakeSecretKind, value: decryptSecret(r.encryptedValue), updatedAt: r.updatedAt.toISOString() }));
}

/** Merges fields only the server sets (whether the gateway got connected, the GST details applied) into a section. */
async function setServerFields(tx: UserTx, scope: Scope, sectionKey: string, fields: Record<string, unknown>) {
  const current = await getClientIntake(tx, scope.subAccountId);
  const answers: IntakeAnswers = { ...current.answers, [sectionKey]: { ...(current.answers[sectionKey] ?? {}), ...fields } };
  await writeAnswers(tx, scope, answers, false, current.secretsSaved);
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * Writes the GSTIN and legal name into the account's business profile (used on GST invoices), keeping the rest of
 * it. People who can't edit settings (most clients) leave it for the team: "pending" shows on the Intake tab.
 */
export async function applyIntakeTaxProfile(tx: UserTx, scope: Scope, answers: IntakeAnswers): Promise<"saved" | "pending" | null> {
  const b = answers.business ?? {};
  const gstin = text(b.gstin);
  const legalName = text(b.legalName);
  if (!gstin || !legalName) return null;
  const c = answers.contact ?? {};
  let result: "saved" | "pending";
  try {
    result = await tx.transaction(async (sp) => {
      const current = await getTaxProfile(sp, scope.subAccountId);
      if (current.gstin === gstin && current.legalName === legalName) return "saved" as const;
      const address = current.address ?? ([c.address, c.city, c.state, c.pincode].map(text).filter(Boolean).join(", ") || null);
      await saveTaxProfile(sp, scope, { gstin, legalName, address, hsnSac: current.hsnSac, gstRate: current.gstRate, invoicePrefix: current.invoicePrefix });
      return "saved" as const;
    });
  } catch (error) {
    // No permission, or details the profile needs that the intake doesn't have yet (e.g. the address): the team finishes it.
    if (error instanceof UserFacingError || (error as { name?: string }).name === "ZodError") result = "pending";
    else throw error;
  }
  if (b.taxProfile !== result) await setServerFields(tx, scope, "business", { taxProfile: result });
  return result;
}

/**
 * Connects Razorpay with the Key ID and Key Secret from the intake (checked with Razorpay, saved encrypted in
 * Payments like Settings › Payments does). Clients who can't connect payment accounts send the sealed Key Secret
 * to the team instead. Wrong keys are reported back so the client can fix them.
 */
export async function connectIntakeGateway(
  tx: UserTx,
  scope: Scope,
  input: { keyId: string; keySecret: string },
  verify?: typeof verifyCredentials,
): Promise<"connected" | "sent"> {
  const keyId = input.keyId.trim();
  const keySecret = input.keySecret.trim();
  if (!/^rzp_(test|live)_\w{6,}$/.test(keyId)) throw new UserFacingError("Razorpay Key IDs start with rzp_live_ (or rzp_test_ for test keys).");
  if (keySecret.length < 10 || keySecret.length > 200) throw new UserFacingError("Paste the whole Key Secret.");
  let status: "connected" | "sent";
  const { connectPaymentAccount, GATEWAY_ADMINS_ONLY } = await import("./payments");
  try {
    await tx.transaction((sp) => connectPaymentAccount(sp, scope, { provider: "razorpay", publicKey: keyId, secret: keySecret }, verify));
    status = "connected";
  } catch (error) {
    if (!(error instanceof UserFacingError) || error.message !== GATEWAY_ADMINS_ONLY) throw error;
    await saveIntakeSecret(tx, scope.subAccountId, "gateway_key_secret", keySecret);
    status = "sent";
  }
  await setServerFields(tx, scope, "payment", { provider: "razorpay", keyId, gatewayStatus: status });
  return status;
}

/**
 * Ticks the client's onboarding steps that the intake now covers (fill in the worksheet, domain, payment gateway,
 * Meta access) on their open projects. It never unticks. Returns the step keys it ticked.
 */
export async function syncIntakeSteps(tx: UserTx, subAccountId: string): Promise<string[]> {
  const intake = await getClientIntake(tx, subAccountId);
  const [uploads, form, files] = await Promise.all([listIntakeUploads(tx, subAccountId), accountIntakeForm(tx, subAccountId), listIntakeQuestionFiles(tx, subAccountId)]);
  const uploaded = [...new Set(uploads.map((u) => u.kind))];
  const want = intakeStepsDone(withQuestionFiles(intake.answers, files), intake.secretsSaved.map((s) => s.kind), intake.status === "submitted", uploaded, form.sections);
  return tickClientSteps(tx, subAccountId, want);
}

/**
 * Ticks the client's onboarding steps with these keys that aren't done yet on the account's open projects (each in its
 * own savepoint; steps the person can't tick are left). Returns the keys it ticked.
 */
export async function tickClientSteps(tx: UserTx, subAccountId: string, want: readonly string[]): Promise<string[]> {
  if (!want.length) return [];
  const tasks = await tx
    .select({ id: projectTasks.id, key: projectTasks.taskKey })
    .from(projectTasks)
    .innerJoin(projects, eq(projects.id, projectTasks.projectId))
    .where(and(eq(projectTasks.subAccountId, subAccountId), eq(projectTasks.owner, "client"), eq(projectTasks.done, false), inArray(projectTasks.taskKey, [...want]), notInArray(projects.status, [...FINISHED_PROJECT_STATUSES])));
  const ticked: string[] = [];
  for (const t of tasks) {
    try {
      await tx.transaction((sp) => sp.execute(sql`select app.set_client_task(${t.id}::uuid, true)`));
      ticked.push(t.key!);
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code;
      if (code !== "42501" && code !== "P0002") throw error;
    }
  }
  return [...new Set(ticked)];
}


/**
 * The account's Library folders that hold onboarding files (Logos, Coach Images, Testimonials, Case Studies, and the
 * folders inside them), with their kind. A fixed folder's category comes from the agency's template
 * (app.library_folder_category, which the client can call too: Client onboarding gives Library access).
 */
export async function intakeLibraryFolders(tx: UserTx, subAccountId: string) {
  const folders = await tx
    .select({
      id: mediaFolders.id,
      parentId: mediaFolders.parentId,
      name: mediaFolders.name,
      systemKey: mediaFolders.systemKey,
      category: sql<string | null>`case when ${mediaFolders.systemKey} is not null then app.library_folder_category(${mediaFolders.id}) end`,
    })
    .from(mediaFolders)
    .where(eq(mediaFolders.subAccountId, subAccountId));
  return intakeAssetFolders(folders);
}

/**
 * The onboarding files still in the library, newest first: the ones added from the onboarding form, and the logos,
 * photos and testimonials the team put straight into the Library (by category, or in the matching folder or one inside
 * it), so either way the step counts (docs/ONBOARDING-REVAMP.md "Files from the Library"). The client and the team
 * both see them.
 */
export async function listIntakeUploads(tx: UserTx, subAccountId: string): Promise<IntakeUpload[]> {
  const assetFolders = await intakeLibraryFolders(tx, subAccountId);
  const folderIds = [...assetFolders.keys()];
  const rows = await tx
    .select({
      id: mediaAssets.id,
      name: mediaAssets.name,
      path: mediaAssets.path,
      bucket: mediaAssets.bucket,
      storage: mediaAssets.storage,
      mime: mediaAssets.mime,
      sizeBytes: mediaAssets.sizeBytes,
      tags: mediaAssets.tags,
      category: mediaAssets.folder,
      folderId: mediaAssets.folderId,
      generated: mediaAssets.generated,
      createdAt: mediaAssets.createdAt,
    })
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.subAccountId, subAccountId),
        isNull(mediaAssets.deletedAt),
        or(arrayContains(mediaAssets.tags, ["onboarding"]), inArray(mediaAssets.folder, INTAKE_UPLOAD_CATEGORIES), folderIds.length ? inArray(mediaAssets.folderId, folderIds) : undefined),
      ),
    )
    .orderBy(desc(mediaAssets.createdAt))
    .limit(300);
  return rows.flatMap((r) => {
    const found = intakeUploadKindOf(r, assetFolders);
    if (!found) return [];
    return [{ id: r.id, kind: found.kind, name: r.name, url: r.bucket === "media" ? mediaFileUrl(r) : null, mime: r.mime, sizeBytes: r.sizeBytes, createdAt: r.createdAt.toISOString(), source: found.source }];
  });
}

/** Checks a new onboarding file before it's stored: what it's for, its type and size. Returns its Library category and bucket. */
export function checkIntakeUpload(kind: unknown, file: { name: string; mime: string; sizeBytes: number }, storage: FileStorage = "supabase"): { kind: IntakeUploadKind; folder: string; bucket: "media" | "library" } {
  if (!isIntakeUploadKind(kind)) throw new UserFacingError("Choose what you're uploading.");
  const spec = INTAKE_UPLOADS[kind];
  checkIntakeFile(file, storage);
  if (!spec.kinds.includes(storedFileType(file).kind)) throw new UserFacingError(kind === "photo" ? "Use an image here (JPG, PNG, HEIC…)." : kind === "logo" ? "Use an image or a design file here (PNG, SVG, AI, PDF…)." : "Use an image, a video, a recording or a document here.");
  return { kind, folder: spec.folder, bucket: isPublicMime(file.mime) ? "media" : "library" };
}

/** What every onboarding file has to pass: not a program, not empty, not over the limit. */
function checkIntakeFile(file: { name: string; sizeBytes: number }, storage: FileStorage) {
  const blocked = blockedFileReason(file.name);
  if (blocked) throw new UserFacingError(blocked);
  if (!(file.sizeBytes > 0)) throw new UserFacingError("That file is empty.");
  if (file.sizeBytes > UPLOAD_LIMITS[storage]) throw new UserFacingError(`Files can be up to ${limitLabel(UPLOAD_LIMITS[storage])}.`);
}

/** A new onboarding file's place, as lib/uploads.ts makes it: `<account>/<category>/<id>.<ext>`, or `<account>/docs/` for private files. */
const isNewFilePath = (path: string, prefix: string) => path.startsWith(prefix) && /^[0-9a-f-]{36}\.[a-z0-9]{1,12}$/.test(path.slice(prefix.length));

/**
 * Records a file the client just stored at `path` (with their own Supabase session, so Storage RLS applied) in the
 * media library: the kind's folder, tagged "onboarding" and the kind. Then ticks the matching step.
 */
export async function registerIntakeUpload(
  tx: UserTx,
  scope: Scope,
  input: { kind: unknown; path: string; name: string; mime: string; sizeBytes: number; width?: number | null; height?: number | null; storage?: FileStorage },
): Promise<{ upload: IntakeUpload; ticked: string[] }> {
  const storage = input.storage ?? "supabase";
  const { kind, folder, bucket } = checkIntakeUpload(input.kind, input, storage);
  if (!isNewFilePath(input.path, `${scope.subAccountId}/${bucket === "media" ? folder : "docs"}/`)) throw new UserFacingError("That file isn't in this account's library.");
  const name = input.name.trim().slice(0, 200) || INTAKE_UPLOADS[kind].title;
  let id: string;
  try {
    const [row] = await tx
      .insert(mediaAssets)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, folder, name, bucket, storage, path: input.path, mime: input.mime, sizeBytes: input.sizeBytes, width: input.width ?? null, height: input.height ?? null, tags: ["onboarding", kind], createdBy: scope.userId })
      .returning({ id: mediaAssets.id, createdAt: mediaAssets.createdAt });
    id = row!.id;
    const ticked = await syncIntakeSteps(tx, scope.subAccountId);
    return { upload: { id, kind, name, url: bucket === "media" ? mediaFileUrl({ path: input.path, storage }) : null, mime: input.mime, sizeBytes: input.sizeBytes, createdAt: row!.createdAt.toISOString(), source: "form" }, ticked };
  } catch (error) {
    const full = storageLimitMessage(error);
    if (full) throw new UserFacingError(full);
    if (isPermissionDenied(error)) throw new UserFacingError("You can't add files to this onboarding form.");
    if ((error as { cause?: { code?: string } }).cause?.code === "23505") throw new UserFacingError("That file is already uploaded.");
    throw error;
  }
}

// ── The agency's own file questions (docs/ONBOARDING-REVAMP.md "Onboarding form: file questions and conditions") ──

/** The files on the form's file questions, oldest first. Images and videos have a public address; documents a signed link on request. */
export async function listIntakeQuestionFiles(tx: UserTx, subAccountId: string): Promise<IntakeQuestionFile[]> {
  const rows = await tx
    .select({ id: mediaAssets.id, name: mediaAssets.name, path: mediaAssets.path, bucket: mediaAssets.bucket, storage: mediaAssets.storage, mime: mediaAssets.mime, sizeBytes: mediaAssets.sizeBytes, tags: mediaAssets.tags, createdAt: mediaAssets.createdAt })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.subAccountId, subAccountId), arrayContains(mediaAssets.tags, ["onboarding", "question"]), isNull(mediaAssets.deletedAt)))
    .orderBy(mediaAssets.createdAt)
    .limit(500);
  return rows.flatMap((r) => {
    const m = r.tags.map((t) => /^q:([a-z][a-zA-Z0-9_]{0,60})\.([a-zA-Z][a-zA-Z0-9_]{0,40})$/.exec(t)).find(Boolean);
    if (!m) return [];
    return [{ id: r.id, section: m[1]!, field: m[2]!, name: r.name, url: r.bucket === "media" ? mediaFileUrl(r) : null, mime: r.mime, sizeBytes: r.sizeBytes, createdAt: r.createdAt.toISOString() }];
  });
}

/** Where a file on a file question is kept (for a signed link), if the person can read it and it's still on the form. */
export async function intakeQuestionFileLocation(tx: UserTx, subAccountId: string, id: string): Promise<{ bucket: "media" | "library"; storage: FileStorage; path: string; name: string; mime: string } | null> {
  const [row] = await tx
    .select({ bucket: mediaAssets.bucket, storage: mediaAssets.storage, path: mediaAssets.path, name: mediaAssets.name, mime: mediaAssets.mime })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.id, id), eq(mediaAssets.subAccountId, subAccountId), arrayContains(mediaAssets.tags, ["onboarding", "question"]), isNull(mediaAssets.deletedAt)));
  return row ? { bucket: row.bucket === "library" ? "library" : "media", storage: row.storage as FileStorage, path: row.path, name: row.name, mime: row.mime } : null;
}

/** The account's file question (section and question keys), or a refusal in words. */
export async function intakeFileQuestion(tx: UserTx, subAccountId: string, sectionKey: unknown, fieldKey: unknown): Promise<{ section: string; field: Extract<IntakeField, { kind: "file" }> }> {
  const { sections } = await accountIntakeForm(tx, subAccountId);
  const section = sections.find((s) => s.key === sectionKey);
  const field = section?.fields.find((f) => f.key === fieldKey);
  if (!section || !field || field.kind !== "file") throw new UserFacingError("That question doesn't take files.");
  return { section: section.key, field };
}

/**
 * Checks a file for a file question before it's stored: the type the question takes, the size, and room for one more.
 * Returns where it goes: images and videos in the public media bucket ("<account>/other/"), documents in the private
 * library bucket ("<account>/docs/").
 */
export async function checkIntakeQuestionUpload(
  tx: UserTx,
  subAccountId: string,
  input: { section: unknown; field: unknown; name: string; mime: string; sizeBytes: number; storage?: FileStorage },
): Promise<{ section: string; field: string; bucket: "media" | "library"; folder: string }> {
  const q = await intakeFileQuestion(tx, subAccountId, input.section, input.field);
  checkIntakeFile(input, input.storage ?? "supabase");
  if (!intakeFileAccepts(q.field.accept, intakeFileClass(input.mime, input.name))) throw new UserFacingError(`"${q.field.label}" takes ${INTAKE_FILE_ACCEPT_LABELS[q.field.accept].toLowerCase()}.`);
  const have = (await listIntakeQuestionFiles(tx, subAccountId)).filter((f) => f.section === q.section && f.field === q.field.key).length;
  if (have >= q.field.maxFiles) throw new UserFacingError(`"${q.field.label}" takes up to ${q.field.maxFiles} file${q.field.maxFiles === 1 ? "" : "s"}. Remove one first.`);
  return { section: q.section, field: q.field.key, ...(isPublicMime(input.mime) ? { bucket: "media", folder: "other" } : { bucket: "library", folder: "docs" }) };
}

/**
 * Records a file the client stored at `path` (with their own session, or R2 after the server's checks) on a file
 * question: in the Library, tagged "onboarding", "question" and the question. Then the completion and steps catch up.
 */
export async function registerIntakeQuestionFile(
  tx: UserTx,
  scope: Scope,
  input: { section: unknown; field: unknown; path: string; name: string; mime: string; sizeBytes: number; width?: number | null; height?: number | null; storage?: FileStorage },
): Promise<{ file: IntakeQuestionFile; ticked: string[]; completion: number }> {
  const storage = input.storage ?? "supabase";
  const where = await checkIntakeQuestionUpload(tx, scope.subAccountId, { section: input.section, field: input.field, name: input.name, mime: input.mime, sizeBytes: input.sizeBytes, storage });
  if (!isNewFilePath(input.path, `${scope.subAccountId}/${where.folder}/`)) throw new UserFacingError("That file isn't in this account's library.");
  const name = input.name.trim().slice(0, 200) || "File";
  try {
    const [row] = await tx
      .insert(mediaAssets)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        folder: "other",
        name,
        bucket: where.bucket,
        storage,
        path: input.path,
        mime: input.mime,
        sizeBytes: input.sizeBytes,
        width: input.width ?? null,
        height: input.height ?? null,
        tags: ["onboarding", "question", intakeQuestionTag(where.section, where.field)],
        createdBy: scope.userId,
      })
      .returning({ id: mediaAssets.id, createdAt: mediaAssets.createdAt });
    const after = await refreshIntakeCompletion(tx, scope);
    const ticked = await syncIntakeSteps(tx, scope.subAccountId);
    return {
      file: { id: row!.id, section: where.section, field: where.field, name, url: where.bucket === "media" ? mediaFileUrl({ path: input.path, storage }) : null, mime: input.mime, sizeBytes: input.sizeBytes, createdAt: row!.createdAt.toISOString() },
      ticked,
      completion: after.completion,
    };
  } catch (error) {
    const full = storageLimitMessage(error);
    if (full) throw new UserFacingError(full);
    if (isPermissionDenied(error)) throw new UserFacingError("You can't add files to this onboarding form.");
    if ((error as { cause?: { code?: string } }).cause?.code === "23505") throw new UserFacingError("That file is already uploaded.");
    throw error;
  }
}

/**
 * Puts a file already in the account's Library on a file question (MCP: upload it with upload_media or
 * upload_library_file first). Same checks as an upload; the file stays where it is in the Library.
 */
export async function attachIntakeQuestionFile(tx: UserTx, scope: Scope, input: { fileId: string; section: unknown; field: unknown }): Promise<{ file: IntakeQuestionFile; ticked: string[]; completion: number }> {
  const [asset] = await tx
    .select({ id: mediaAssets.id, name: mediaAssets.name, path: mediaAssets.path, bucket: mediaAssets.bucket, storage: mediaAssets.storage, mime: mediaAssets.mime, sizeBytes: mediaAssets.sizeBytes, tags: mediaAssets.tags, createdAt: mediaAssets.createdAt })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.id, input.fileId), eq(mediaAssets.subAccountId, scope.subAccountId), isNull(mediaAssets.deletedAt)));
  if (!asset) throw new UserFacingError("That file isn't in this account's Library.");
  if (asset.tags.includes("question")) throw new UserFacingError("That file is already on a question. Remove it there first.");
  const where = await checkIntakeQuestionUpload(tx, scope.subAccountId, { section: input.section, field: input.field, name: asset.name, mime: asset.mime, sizeBytes: asset.sizeBytes, storage: asset.storage as FileStorage });
  const tags = [...new Set([...asset.tags, "onboarding", "question", intakeQuestionTag(where.section, where.field)])];
  const rows = await tx.update(mediaAssets).set({ tags }).where(eq(mediaAssets.id, asset.id)).returning({ id: mediaAssets.id });
  if (!rows.length) throw new UserFacingError("You can't add files to this onboarding form.");
  const after = await refreshIntakeCompletion(tx, scope);
  const ticked = await syncIntakeSteps(tx, scope.subAccountId);
  return {
    file: { id: asset.id, section: where.section, field: where.field, name: asset.name, url: asset.bucket === "media" ? mediaFileUrl(asset) : null, mime: asset.mime, sizeBytes: asset.sizeBytes, createdAt: asset.createdAt.toISOString() },
    ticked,
    completion: after.completion,
  };
}

/**
 * Counts the form again after its files changed. Only the completion is written (never the answers, so an answer saved
 * at the same moment isn't overwritten); a form nobody started yet is started.
 */
export async function refreshIntakeCompletion(tx: UserTx, scope: Scope): Promise<{ completion: number }> {
  const [current, { sections }, files] = await Promise.all([getClientIntake(tx, scope.subAccountId), accountIntakeForm(tx, scope.subAccountId), listIntakeQuestionFiles(tx, scope.subAccountId)]);
  const completion = intakeProgress(withQuestionFiles(current.answers, files), current.secretsSaved.map((s) => s.kind), sections).percent;
  try {
    const [row] = await tx
      .insert(clientIntake)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, status: "in_progress", answers: {}, completion, updatedBy: scope.userId })
      .onConflictDoUpdate({ target: clientIntake.subAccountId, set: { completion } })
      .returning({ completion: clientIntake.completion });
    return { completion: row!.completion };
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You can't change this onboarding form.");
    throw error;
  }
}

/** Takes a file back out of the form (archived in the library, like everywhere else). Only the person who added it. */
export async function removeIntakeUpload(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx
    .update(mediaAssets)
    .set({ deletedAt: sql`now()` })
    .where(and(eq(mediaAssets.id, id), eq(mediaAssets.subAccountId, subAccountId), arrayContains(mediaAssets.tags, ["onboarding"]), isNull(mediaAssets.deletedAt)))
    .returning({ id: mediaAssets.id, tags: mediaAssets.tags });
  if (!rows.length) throw new UserFacingError("You can only remove files you added yourself.");
  // A file question may not be answered any more: count the form again.
  if (rows[0]!.tags.includes("question")) await recountIntakeCompletion(tx, subAccountId);
}

/** Counts a started form again (its file questions changed); nothing to do before the client starts it. */
async function recountIntakeCompletion(tx: UserTx, subAccountId: string) {
  const [row] = await tx.select({ answers: clientIntake.answers }).from(clientIntake).where(eq(clientIntake.subAccountId, subAccountId));
  if (!row) return;
  const [intake, { sections }, files] = await Promise.all([getClientIntake(tx, subAccountId), accountIntakeForm(tx, subAccountId), listIntakeQuestionFiles(tx, subAccountId)]);
  const completion = intakeProgress(withQuestionFiles(intake.answers, files), intake.secretsSaved.map((s) => s.kind), sections).percent;
  await tx.update(clientIntake).set({ completion }).where(eq(clientIntake.subAccountId, subAccountId));
}

/** Takes a file off a file question (archived in the Library); the form is counted again. */
export async function removeIntakeQuestionFile(tx: UserTx, scope: Scope, id: string) {
  await removeIntakeUpload(tx, scope.subAccountId, id);
  return { completion: (await getClientIntake(tx, scope.subAccountId)).completion };
}

// ── The team's side (the project's Intake tab and the MCP connector) ──────────────────────

/** Whether this person may read the logins clients share (onboarding.view_secrets: agency owners and admins). */
export async function canViewIntakeSecrets(tx: UserTx, subAccountId: string): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.can(${subAccountId}::uuid, 'onboarding.view_secrets') as ok`);
  return row?.ok === true;
}

/** A client person the team can email a sign-in link to the onboarding form. */
export type IntakeLinkRecipient = { userId: string; name: string | null; email: string };

/**
 * The client account's own people who can open the onboarding form (its admins, and members with Client onboarding),
 * for the team's "Email the form link". Null for people who can't edit projects; read as the signed-in person (RLS).
 */
export async function intakeLinkRecipients(tx: UserTx, subAccountId: string): Promise<IntakeLinkRecipient[] | null> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.can(${subAccountId}::uuid, 'projects.edit') as ok`);
  if (row?.ok !== true) return null;
  const team = await listSubAccountTeam(tx, subAccountId);
  return team
    .filter((m) => m.email && (m.role === "admin" || m.modules.includes("onboarding")))
    .map((m) => ({ userId: m.userId, name: m.name, email: m.email! }));
}

/** Everything the team's Intake tab shows, without login values (those are read one at a time, by people allowed to). */
export type IntakeOverview = {
  status: IntakeStatus;
  completion: number;
  submittedAt: string | null;
  updatedAt: string | null;
  sections: IntakeSectionView[];
  secretsSaved: { kind: IntakeSecretKind; updatedAt: string }[];
  uploads: IntakeUpload[];
  /** Files on the agency's own file questions. */
  questionFiles: IntakeQuestionFile[];
  canViewSecrets: boolean;
  /** Handed to the team because the client couldn't do it themselves. */
  pending: { taxProfile: boolean; gatewayKey: boolean };
};

export async function getIntakeOverview(tx: UserTx, subAccountId: string): Promise<IntakeOverview> {
  const [intake, uploads, canViewSecrets, form, files] = await Promise.all([
    getClientIntake(tx, subAccountId),
    listIntakeUploads(tx, subAccountId),
    canViewIntakeSecrets(tx, subAccountId),
    accountIntakeForm(tx, subAccountId),
    listIntakeQuestionFiles(tx, subAccountId),
  ]);
  const saved = intake.secretsSaved.map((s) => s.kind);
  return {
    status: intake.status,
    completion: intake.completion,
    submittedAt: intake.submittedAt,
    updatedAt: intake.updatedAt,
    sections: intakeAnswersView(withQuestionFiles(intake.answers, files), saved, form.sections),
    secretsSaved: intake.secretsSaved,
    uploads,
    questionFiles: files,
    canViewSecrets,
    pending: {
      taxProfile: intake.answers.business?.taxProfile === "pending",
      gatewayKey: intake.answers.payment?.gatewayStatus === "sent" && saved.includes("gateway_key_secret"),
    },
  };
}

/** One shared login, decrypted, for people with onboarding.view_secrets. */
export async function readIntakeSecret(tx: UserTx, subAccountId: string, kind: IntakeSecretKind): Promise<string> {
  if (!SECRET_KINDS.includes(kind)) throw new UserFacingError("Unknown login.");
  const found = (await readIntakeSecrets(tx, subAccountId)).find((s) => s.kind === kind);
  if (!found) throw new UserFacingError((await canViewIntakeSecrets(tx, subAccountId)) ? "That login isn't saved." : "Only agency owners and admins can see shared logins.");
  return found.value;
}

/** The team adds the client's GST details to the business profile (when the client couldn't). */
export async function teamApplyIntakeTaxProfile(tx: UserTx, scope: Scope): Promise<"saved" | "pending" | null> {
  const { answers } = await getClientIntake(tx, scope.subAccountId);
  const result = await applyIntakeTaxProfile(tx, scope, answers);
  if (result === "pending") throw new UserFacingError("The business profile couldn't be saved. Open Settings › Business profile to finish it (an address and an invoice prefix are needed).");
  return result;
}

/**
 * The team connects Razorpay with the Key ID and the sealed Key Secret the client sent. Needs onboarding.view_secrets
 * to read the secret and the right to connect payment accounts. Once connected, the sealed copy is removed.
 */
export async function teamConnectIntakeGateway(tx: UserTx, scope: Scope, verify?: typeof verifyCredentials): Promise<"connected"> {
  const { answers } = await getClientIntake(tx, scope.subAccountId);
  const keyId = typeof answers.payment?.keyId === "string" ? answers.payment.keyId : "";
  if (!keyId) throw new UserFacingError("The client hasn't shared a Key ID yet.");
  const keySecret = await readIntakeSecret(tx, scope.subAccountId, "gateway_key_secret");
  const status = await connectIntakeGateway(tx, scope, { keyId, keySecret }, verify);
  if (status !== "connected") throw new UserFacingError("Only admins can connect payment accounts.");
  await saveIntakeSecret(tx, scope.subAccountId, "gateway_key_secret", null);
  return status;
}

/**
 * "Use for CAM inputs": copies what the client told us (founder name, story, credentials, guarantee, buyer notes,
 * logo and photos) into the CAM inputs for a funnel (or the account-wide ones). Only empty fields are filled, so
 * nothing the team already wrote is overwritten.
 */
export async function applyIntakeToCamInputs(tx: UserTx, scope: Scope, funnelId: string | null): Promise<{ filled: IntakeCamField[]; kept: IntakeCamField[] }> {
  const [intake, uploads, current] = await Promise.all([getClientIntake(tx, scope.subAccountId), listIntakeUploads(tx, scope.subAccountId), getCamInputs(tx, scope.subAccountId, funnelId)]);
  const { patch, filled, kept } = intakeCamPatch(intakeCamValues(intake.answers, uploads), current.inputs);
  if (!filled.length) return { filled, kept };
  await patchCamInputs(tx, scope, funnelId, patch);
  return { filled, kept };
}
