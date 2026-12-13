import { subAccounts, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getAiCredential, type AiClient, type AiCredential } from "./ai";
import type { AiProvider } from "./ai-providers";
import { getAccountBrandKit } from "./brand-kit";
import { listCustomValues } from "./custom-values";
import { listCalendars } from "./calendars";
import { listForms } from "./forms";
import { UserFacingError } from "./errors";
import {
  aiPageSchema,
  aiSectionSchema,
  HEX_COLOR,
  SECTION_LABELS,
  type PageContent,
  type SectionType,
  type StoredSection,
} from "./page-schema";
import { withIds } from "./pages";
import { assertWithinMeter, recordUsage } from "./plans";

/** What the model knows about the business (from the client account and its custom values). */
export type BrandContext = {
  businessName: string;
  primaryColor: string | null;
  /** The brand kit's other colours, font, tagline and tone of voice (docs/BRAND-KIT.md). */
  colors?: string[];
  font?: "sans" | "serif";
  tagline?: string | null;
  voice?: string | null;
  logoUrl?: string | null;
  /** Optional logo for dark backgrounds (emails in dark mode). */
  logoUrlDark?: string | null;
  /** The business's own privacy policy and terms links (student portal). */
  privacyUrl?: string | null;
  termsUrl?: string | null;
  facts: { name: string; value: string }[];
  /** Forms that "form" sections can embed. */
  forms?: { id: string; name: string }[];
  /** Calendars that "booking" sections can embed. */
  calendars?: { id: string; name: string }[];
};

/**
 * Step 1 of an AI request, inside a short transaction: checks the plan's monthly AI limit,
 * loads the client's own key and the business details. The model call itself happens after
 * the transaction closes, so a slow model never holds a database connection.
 */
export async function prepareAiRequest(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  provider?: AiProvider,
): Promise<{ credential: AiCredential; brand: BrandContext }> {
  await assertWithinMeter(tx, scope.agencyId, "ai_requests");
  const credential = await getAiCredential(tx, scope.subAccountId, provider);
  if (!credential) {
    throw new UserFacingError("Add your AI key first (Settings → AI), or ask your agency to add one. AI usage is billed to whoever owns the key.");
  }
  return { credential, brand: await getBrandKit(tx, scope.subAccountId) };
}

/** Business name, brand kit and the facts from custom values (also served over MCP). */
export async function getBrandKit(tx: UserTx, subAccountId: string): Promise<BrandContext> {
  const [row] = await tx.select({ name: subAccounts.name }).from(subAccounts).where(eq(subAccounts.id, subAccountId));
  const kit = await getAccountBrandKit(tx, subAccountId);
  const facts = (await listCustomValues(tx, subAccountId))
    .filter((v) => v.value.trim())
    .slice(0, 60)
    .map((v) => ({ name: v.name, value: v.value.slice(0, 500) }));
  const formList = (await listForms(tx, subAccountId)).filter((f) => f.status === "active").slice(0, 20).map((f) => ({ id: f.id, name: f.name }));
  const calendarList = (await listCalendars(tx, subAccountId).catch(() => [])).filter((c) => c.status === "active").slice(0, 20).map((c) => ({ id: c.id, name: c.name }));
  return {
    businessName: kit.businessName ?? row?.name ?? "the business",
    primaryColor: kit.primaryColor && HEX_COLOR.test(kit.primaryColor) ? kit.primaryColor : null,
    colors: kit.colors,
    font: kit.font,
    tagline: kit.tagline,
    voice: kit.voice,
    logoUrl: kit.logoUrl,
    logoUrlDark: kit.logoUrlDark,
    privacyUrl: kit.privacyUrl,
    termsUrl: kit.termsUrl,
    facts,
    forms: formList,
    calendars: calendarList,
  };
}

/** Step 3: count the request against the plan (in a new transaction). */
export async function recordAiUsage(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  usage: { provider: string; model: string; inputTokens: number; outputTokens: number; feature: string },
) {
  await recordUsage(tx, { ...scope, meter: "ai_requests", metadata: { provider: usage.provider, model: usage.model, feature: usage.feature } });
  const tokens = usage.inputTokens + usage.outputTokens;
  if (tokens > 0) await recordUsage(tx, { ...scope, meter: "ai_tokens", quantity: tokens, metadata: { provider: usage.provider } });
}

const SYSTEM = `You write and design high-converting web pages for small businesses (clinics, coaches, agencies, local services), often in India.

How to write:
- Lead with the outcome the visitor wants, in plain, specific language. Short sentences. No hype words like "revolutionary" or "unleash".
- Use only facts you're given about the business. Never invent prices, statistics, awards, testimonials, addresses or phone numbers. Where a fact is needed but missing, write a clearly marked placeholder in square brackets, e.g. "[Add your phone number]" or "[Client name]".
- Every page needs one clear next step. Buttons say what happens ("Book a free consultation"), not "Submit".
- Links: use "#contact" or another in-page anchor unless you are given a real URL or phone number (use "tel:" for phones, "mailto:" for emails).
- Images: set image URLs to null unless the user gave you one. Never make up image URLs.
- Write in the language the user writes in. Use ₹ for prices unless told otherwise.

Section types you can use: hero, features, stats, testimonials, pricing, faq, text, image, split, tabs, cta, form, booking, video, countdown.
- A "tabs" section groups 2 to 4 short topics a visitor can switch between (e.g. "Who it's for", "What you get", "How it works"): a 1 to 3 word label and a paragraph each. Use it at most once per page.
- A "split" section puts a picture beside a heading, a short paragraph and up to 6 ticked benefit lines (imageSide "left" or "right"; alternate them when there are several). Use imageUrl null unless the user gave a picture.
- A "video" section embeds a video link the user gave you (YouTube, also unlisted, Vimeo or Loom). Leave videoUrl "" if none was given; never invent links.
- A "countdown" section counts down to a date-time the user gave you (an event, an offer deadline). Use an ISO date-time with the time zone offset (India is +05:30). If the user wants each visitor to get their own timer (an evergreen offer, "24 hours from when they see it"), use "evergreen:<minutes>" instead, e.g. "evergreen:1440".
- A button linking to "#popup" opens the page's popup form (if the page has one).
- A "booking" section embeds one of the business's booking calendars by id, for "book a call/appointment" pages. Never invent calendar ids.
- A "form" section embeds one of the business's existing forms by id. Use it (usually near the end, so "#contact" buttons lead to it) when a suitable form is listed; never invent form ids.`;

function brandBlock(brand: BrandContext) {
  const facts = brand.facts.length ? brand.facts.map((f) => `- ${f.name}: ${f.value}`).join("\n") : "- (none provided)";
  const forms = brand.forms?.length ? brand.forms.map((f) => `- ${f.name} (id: ${f.id})`).join("\n") : "- (none: don't add a form section)";
  const cals = brand.calendars?.length ? brand.calendars.map((c) => `- ${c.name} (id: ${c.id})`).join("\n") : "- (none: don't add a booking section)";
  const more = [
    brand.colors && brand.colors.length > 1 ? `Other brand colours: ${brand.colors.slice(1).join(", ")}` : "",
    brand.tagline ? `Tagline: ${brand.tagline}` : "",
    brand.voice ? `Tone of voice (write like this): ${brand.voice}` : "",
  ].filter(Boolean).map((l) => `${l}\n`).join("");
  return `Business: ${brand.businessName}\nBrand colour: ${brand.primaryColor ?? "(choose one that suits the business)"}\n${more}Known facts about the business:\n${facts}\nForms you can embed:\n${forms}\nBooking calendars you can embed:\n${cals}`;
}

export async function generatePage(ai: AiClient, brand: BrandContext, request: string) {
  const prompt = `${brandBlock(brand)}\n\nBuild this page:\n${request.trim()}`;
  const result = await ai.generate({ system: SYSTEM, prompt, schema: aiPageSchema, name: "page" });
  const page = result.data;
  const content: PageContent = {
    theme: { ...page.theme, ...(brand.font ? { font: brand.font } : {}), primaryColor: brand.primaryColor ?? (HEX_COLOR.test(page.theme.primaryColor) ? page.theme.primaryColor : "#4f46e5") },
    seo: page.seo,
    sections: withIds(page.sections),
  };
  return { title: page.title, content, usage: result };
}

function pageOutline(content: PageContent) {
  return content.sections.map((s, i) => `${i + 1}. ${SECTION_LABELS[s.type]}: ${"heading" in s && s.heading ? s.heading : ""}`).join("\n");
}

/** Rewrites one section following an instruction ("make it shorter", "add a Hindi version"). */
export async function rewriteSection(ai: AiClient, brand: BrandContext, content: PageContent, sectionId: string, instruction: string) {
  const current = content.sections.find((s) => s.id === sectionId);
  if (!current) throw new UserFacingError("That section no longer exists.");
  if (current.type === "code") throw new UserFacingError("Edit custom code in the section's settings.");
  const { id, ...section } = current;
  const prompt = `${brandBlock(brand)}\n\nThe page's sections:\n${pageOutline(content)}\n\nCurrent section (JSON):\n${JSON.stringify(section)}\n\nRewrite this section: ${instruction.trim()}\nKeep the same section type unless the instruction asks for a different one.`;
  const result = await ai.generate({ system: SYSTEM, prompt, schema: aiSectionSchema, name: "section" });
  const updated: StoredSection = { ...result.data.section, id };
  return { section: updated, usage: result };
}

/** Writes a new section to insert after `afterId` (or at the end). */
export async function writeNewSection(ai: AiClient, brand: BrandContext, content: PageContent, instruction: string, type?: SectionType) {
  if (type === "code") throw new UserFacingError("Add custom code as a blank section, then paste your code.");
  const prompt = `${brandBlock(brand)}\n\nThe page's sections so far:\n${pageOutline(content)}\n\nWrite one new ${type ? `"${type}" ` : ""}section: ${instruction.trim()}`;
  const result = await ai.generate({ system: SYSTEM, prompt, schema: aiSectionSchema, name: "section" });
  return { section: withIds([result.data.section])[0]!, usage: result };
}

export const aiPromptInput = z.string().trim().min(5, "Describe what you want in a few words").max(4000);
