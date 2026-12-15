/**
 * "Duplicate" (GHL's Clone) for automations, forms, broadcasts, email templates, courses, products and pages (docs/DUPLICATE.md). Each copy is
 * made as the signed-in person (row-level security: they need the same access as for creating one) in the same client
 * account, named "<name> (copy)", "<name> (copy 2)", … Automations and broadcasts are copied as drafts. Nothing that
 * happened to the original comes along (runs, submissions, recipients, stats).
 */
import { broadcasts, courseBundleItems, courseLessons, courseModules, courses, emailTemplates, forms, pages, products, workflows, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getEmailTemplate, saveEmailTemplate } from "./email-templates";
import { isPermissionDenied, UserFacingError } from "./errors";
import { formFieldSchema, formSettingsSchema, NEW_FORM_SETTINGS, type FormField, type FormSettings } from "./form-schema";
import { createForm } from "./forms";
import { newInboundKey } from "./inbound-webhook";
import { parsePageContent } from "./page-schema";
import { getPage } from "./pages";

type Scope = { agencyId: string; subAccountId: string; userId: string };

/** "Welcome (copy)", or "Welcome (copy 3)" when those are taken. Copying "Welcome (copy)" gives "Welcome (copy 2)". */
export function copyName(name: string, taken: readonly string[], max = 120): string {
  const base = name.trim().replace(/ \(copy(?: \d+)?\)$/, "").trim() || name.trim();
  const used = new Set(taken.map((t) => t.trim().toLowerCase()));
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? " (copy)" : ` (copy ${n})`;
    const candidate = `${base.slice(0, max - suffix.length).trimEnd()}${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

function rethrow(error: unknown, what: string): never {
  if (isPermissionDenied(error)) throw new UserFacingError(`You don't have access to add ${what} here.`);
  throw error;
}

/** A draft copy of an automation: trigger, steps and goals. A copy with the "Inbound webhook" trigger gets its own URL. */
export async function duplicateWorkflow(tx: UserTx, scope: Scope, workflowId: string): Promise<string> {
  const [orig] = await tx.select().from(workflows).where(and(eq(workflows.subAccountId, scope.subAccountId), eq(workflows.id, workflowId)));
  if (!orig) throw new UserFacingError("That automation isn't there any more.");
  const names = await tx.select({ name: workflows.name }).from(workflows).where(eq(workflows.subAccountId, scope.subAccountId));
  const inbound = (orig.trigger as { type?: unknown }).type === "inbound_webhook";
  try {
    const [row] = await tx
      .insert(workflows)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        name: copyName(orig.name, names.map((n) => n.name)),
        status: "draft",
        trigger: orig.trigger,
        steps: orig.steps,
        exitOn: orig.exitOn,
        folder: orig.folder,
        folderId: orig.folderId,
        allowReentry: orig.allowReentry,
        sendWindow: orig.sendWindow,
        inboundKey: inbound ? newInboundKey() : null,
        createdBy: scope.userId,
      })
      .returning({ id: workflows.id });
    return row!.id;
  } catch (error) {
    rethrow(error, "automations");
  }
}

/**
 * A copy of a form: its questions and settings (theme, redirect, notifications, confirmation email, scoring). The copy
 * is live straight away, with its own link and embed code; answers go to the same contact fields as the original's.
 */
export async function duplicateForm(tx: UserTx, scope: Scope, formId: string): Promise<string> {
  const [orig] = await tx.select().from(forms).where(and(eq(forms.subAccountId, scope.subAccountId), eq(forms.id, formId)));
  if (!orig) throw new UserFacingError("That form isn't there any more.");
  const names = await tx.select({ name: forms.name }).from(forms).where(eq(forms.subAccountId, scope.subAccountId));
  // As saved; when an older form no longer matches the current shape, it is copied as stored (the builder reads it the same way).
  const parsedFields = z.array(formFieldSchema).safeParse(orig.fields);
  const fields = parsedFields.success ? parsedFields.data : (orig.fields as unknown as FormField[]);
  const parsedSettings = formSettingsSchema.safeParse({ ...NEW_FORM_SETTINGS, ...orig.settings });
  const settings = parsedSettings.success ? parsedSettings.data : ({ ...NEW_FORM_SETTINGS, ...orig.settings } as FormSettings);
  return createForm(tx, scope, copyName(orig.name, names.map((n) => n.name)), { fields, settings });
}

/** A draft copy of a broadcast: channel, subject, message or design, WhatsApp template and audience. */
export async function duplicateBroadcast(tx: UserTx, scope: Scope, broadcastId: string): Promise<string> {
  const [orig] = await tx.select().from(broadcasts).where(and(eq(broadcasts.subAccountId, scope.subAccountId), eq(broadcasts.id, broadcastId)));
  if (!orig) throw new UserFacingError("That broadcast isn't there any more.");
  const names = await tx.select({ name: broadcasts.name }).from(broadcasts).where(eq(broadcasts.subAccountId, scope.subAccountId));
  try {
    const [row] = await tx
      .insert(broadcasts)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        name: copyName(orig.name, names.map((n) => n.name)),
        channel: orig.channel,
        template: orig.template,
        subject: orig.subject,
        body: orig.body,
        design: orig.design,
        templateId: orig.templateId,
        audience: orig.audience,
        abTest: orig.abTest,
        createdBy: scope.userId,
      })
      .returning({ id: broadcasts.id });
    return row!.id;
  } catch (error) {
    rethrow(error, "broadcasts");
  }
}

/** A copy of a saved email template (template names are unique in an account, so the copy is numbered). */
export async function duplicateEmailTemplate(tx: UserTx, scope: Scope, templateId: string): Promise<string> {
  const orig = await getEmailTemplate(tx, scope.subAccountId, templateId);
  if (!orig) throw new UserFacingError("That template isn't there any more.");
  const names = await tx.select({ name: emailTemplates.name }).from(emailTemplates).where(eq(emailTemplates.subAccountId, scope.subAccountId));
  return saveEmailTemplate(tx, scope, { name: copyName(orig.name, names.map((n) => n.name)), subject: orig.subject, design: orig.design });
}

/**
 * A draft copy of a course: settings, modules (with drip), lessons (video, notes, attachments, quiz, assignment, free
 * preview) and, for a bundle, the courses it includes. Students, progress, comments and certificates stay with the
 * original, and so do products and automations that point at it.
 */
export async function duplicateCourse(tx: UserTx, scope: Scope, courseId: string): Promise<string> {
  const [orig] = await tx.select().from(courses).where(and(eq(courses.subAccountId, scope.subAccountId), eq(courses.id, courseId)));
  if (!orig) throw new UserFacingError("That course isn't there any more.");
  const names = await tx.select({ title: courses.title }).from(courses).where(eq(courses.subAccountId, scope.subAccountId));
  const base = { agencyId: scope.agencyId, subAccountId: scope.subAccountId };
  try {
    const [copy] = await tx
      .insert(courses)
      .values({
        ...base,
        // The copy stays in the original's portal (docs/MULTI-PORTAL.md).
        portalId: orig.portalId,
        title: copyName(orig.title, names.map((n) => n.title)),
        description: orig.description,
        coverImageUrl: orig.coverImageUrl,
        status: "draft",
        certificateEnabled: orig.certificateEnabled,
        certificateSigner: orig.certificateSigner,
        commentsEnabled: orig.commentsEnabled,
        lessonsInOrder: orig.lessonsInOrder,
        unlockEmails: orig.unlockEmails,
        unlockLevel: orig.unlockLevel,
        videoCompletion: orig.videoCompletion,
        createdBy: scope.userId,
      })
      .returning({ id: courses.id });
    const id = copy!.id;
    const modules = await tx.select().from(courseModules).where(eq(courseModules.courseId, courseId)).orderBy(asc(courseModules.position));
    const moduleIds = new Map<string, string>();
    for (const m of modules) {
      const [row] = await tx
        .insert(courseModules)
        .values({ ...base, courseId: id, title: m.title, position: m.position, dripDays: m.dripDays, dripOn: m.dripOn, thumbnailUrl: m.thumbnailUrl })
        .returning({ id: courseModules.id });
      moduleIds.set(m.id, row!.id);
    }
    const lessons = await tx.select().from(courseLessons).where(eq(courseLessons.courseId, courseId)).orderBy(asc(courseLessons.position));
    if (lessons.length)
      await tx.insert(courseLessons).values(
        lessons.map((l) => ({
          ...base,
          courseId: id,
          moduleId: moduleIds.get(l.moduleId)!,
          title: l.title,
          position: l.position,
          videoUrl: l.videoUrl,
          thumbnailUrl: l.thumbnailUrl,
          body: l.body,
          attachments: l.attachments,
          quiz: l.quiz,
          freePreview: l.freePreview,
          assignment: l.assignment,
        })),
      );
    const items = await tx.select().from(courseBundleItems).where(eq(courseBundleItems.bundleId, courseId)).orderBy(asc(courseBundleItems.position));
    if (items.length) await tx.insert(courseBundleItems).values(items.map((i) => ({ ...base, bundleId: id, courseId: i.courseId, position: i.position })));
    return id;
  } catch (error) {
    rethrow(error, "courses");
  }
}

/**
 * A copy of a product: price, billing, access, offers, GST, sales role and stock limit (the copy's stock starts unsold).
 * Its Razorpay plan is made afresh when it's first sold. Orders, subscriptions and coupons stay with the original.
 */
export async function duplicateProduct(tx: UserTx, scope: Scope, productId: string): Promise<{ id: string; name: string }> {
  const [orig] = await tx.select().from(products).where(and(eq(products.subAccountId, scope.subAccountId), eq(products.id, productId)));
  if (!orig) throw new UserFacingError("That product isn't there any more.");
  const names = await tx.select({ name: products.name }).from(products).where(eq(products.subAccountId, scope.subAccountId));
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { id: _id, createdAt: _c, updatedAt: _u, razorpayPlanId: _p, razorpayPlanKey: _k, ...rest } = orig;
  try {
    const [row] = await tx
      .insert(products)
      .values({ ...rest, agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: copyName(orig.name, names.map((n) => n.name)), status: "active" })
      .returning({ id: products.id, name: products.name });
    return row!;
  } catch (error) {
    rethrow(error, "products");
  }
}

/**
 * A draft copy of a page (built from sections, or HTML): "<title> (copy)" at "<address>-copy", with its sections or HTML,
 * SEO and popup form. Its tracking code comes along only for people allowed to add custom code (funnels.custom_code).
 * It isn't live until published; the original's visits, A/B tests and funnel step stay with the original.
 */
export async function duplicatePage(tx: UserTx, scope: Scope, pageId: string): Promise<{ id: string; slug: string }> {
  const page = await getPage(tx, scope.subAccountId, pageId);
  if (!page) throw new UserFacingError("That page isn't there any more.");
  const names = await tx.select({ title: pages.title }).from(pages).where(eq(pages.subAccountId, scope.subAccountId));
  const stem = page.slug.replace(/-copy(?:-\d+)?$/, "");
  const taken = new Set(
    (await tx.select({ slug: pages.slug }).from(pages).where(and(eq(pages.subAccountId, scope.subAccountId), sql`${pages.slug} like ${`${stem.slice(0, 50)}%`}`))).map((r) => r.slug),
  );
  let slug = `${stem.slice(0, 58)}-copy`;
  for (let n = 2; taken.has(slug); n++) slug = `${stem.slice(0, 54)}-copy-${n}`;
  const [perm] = await tx.execute<{ ok: boolean }>(sql`select app.can(${scope.subAccountId}::uuid, 'funnels.custom_code') as ok`);
  const { headCode, bodyCode, ...rest } = page.content;
  const content = perm?.ok ? page.content : rest;
  try {
    const [row] = await tx
      .insert(pages)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, title: copyName(page.title, names.map((n) => n.title)), slug, content: parsePageContent(content), createdBy: scope.userId })
      .returning({ id: pages.id, slug: pages.slug });
    return row!;
  } catch (error) {
    rethrow(error, "pages");
  }
}
