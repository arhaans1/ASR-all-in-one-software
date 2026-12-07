import { calendars, communities, courses, forms, pages, pipelineStages, pipelines, products, webinars, workflows, type UserTx } from "@asr/db";
import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { oneByOne } from "./one-by-one";

/*
 * Light lists for pickers (the automation builder's dropdowns): the same rows, in the same order,
 * as the full list functions (listProducts, listForms, ...), but only the id and name, without the
 * per-row counts and totals, each of which checks every related row against RLS.
 * packages/core/test/choices.test.ts compares them with the full lists.
 */

export async function productChoices(tx: UserTx, subAccountId: string) {
  return tx.select({ id: products.id, name: products.name }).from(products).where(eq(products.subAccountId, subAccountId)).orderBy(desc(products.createdAt));
}

export async function formChoices(tx: UserTx, subAccountId: string) {
  return tx.select({ id: forms.id, name: forms.name }).from(forms).where(eq(forms.subAccountId, subAccountId)).orderBy(desc(forms.updatedAt));
}

export async function calendarChoices(tx: UserTx, subAccountId: string) {
  return tx.select({ id: calendars.id, name: calendars.name }).from(calendars).where(eq(calendars.subAccountId, subAccountId)).orderBy(asc(calendars.name));
}

export async function courseChoices(tx: UserTx, subAccountId: string) {
  return tx.select({ id: courses.id, title: courses.title }).from(courses).where(eq(courses.subAccountId, subAccountId)).orderBy(desc(courses.updatedAt));
}

export async function communityChoices(tx: UserTx, subAccountId: string) {
  return tx
    .select({ id: communities.id, name: communities.name })
    .from(communities)
    .where(eq(communities.subAccountId, subAccountId))
    .orderBy(sql`(communities.kind = 'general') desc`, asc(communities.position), asc(communities.createdAt));
}

/** Automations of the account, by name (the "Start / End another automation" steps). */
export async function workflowChoices(tx: UserTx, subAccountId: string) {
  return tx.select({ id: workflows.id, name: workflows.name, status: workflows.status }).from(workflows).where(eq(workflows.subAccountId, subAccountId)).orderBy(asc(workflows.name));
}

export async function webinarChoices(tx: UserTx, subAccountId: string) {
  return tx.select({ id: webinars.id, title: webinars.title }).from(webinars).where(eq(webinars.subAccountId, subAccountId)).orderBy(desc(webinars.createdAt));
}

/** Published funnel and website pages (by title), for the "Visited a page" trigger. */
export async function pageChoices(tx: UserTx, subAccountId: string) {
  return tx
    .select({ id: pages.id, title: pages.title, slug: pages.slug })
    .from(pages)
    .where(and(eq(pages.subAccountId, subAccountId), isNotNull(pages.publishedAt)))
    .orderBy(asc(pages.title), asc(pages.slug));
}

/** Pipelines (oldest first) with their stages in board order: two queries instead of one per pipeline. */
export async function pipelineChoices(tx: UserTx, subAccountId: string) {
  const [list, stages] = await oneByOne(
    () => tx.select({ id: pipelines.id, name: pipelines.name }).from(pipelines).where(eq(pipelines.subAccountId, subAccountId)).orderBy(asc(pipelines.createdAt)),
    () => tx
      .select({ id: pipelineStages.id, name: pipelineStages.name, pipelineId: pipelineStages.pipelineId })
      .from(pipelineStages)
      .where(eq(pipelineStages.subAccountId, subAccountId))
      .orderBy(asc(pipelineStages.position), asc(pipelineStages.createdAt)));
  return list.map((p) => ({ ...p, stages: stages.filter((s) => s.pipelineId === p.id).map((s) => ({ id: s.id, name: s.name })) }));
}
