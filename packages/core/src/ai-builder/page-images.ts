import type { UserTx } from "@asr/db";
import { getAiCredential } from "../ai";
import { FALLBACK_MODELS } from "../ai-gen/catalog";
import { sizeFor } from "../ai-gen/images";
import { generateImage, type ImageRequest } from "../ai-gen/providers";
import { UserFacingError } from "../errors";
import { loadSharp } from "../lazy-modules";

/**
 * Pictures for pages made with AI (docs/AI-BUILDER.md "Images"): Build with AI and the MCP tool generate_image make
 * one with the client account's AI connection (an OpenAI or xAI key: its own, else its agency's where the agency
 * includes it; docs/AI-CONNECTION.md), sized for where it goes and saved as a WebP in the Library.
 */

export const PAGE_IMAGE_SHAPES = {
  wide: { w: 1600, h: 900, label: "16:9, hero or banner" },
  landscape: { w: 1600, h: 1200, label: "4:3, beside text" },
  square: { w: 1200, h: 1200, label: "1:1, cards and icons" },
  portrait: { w: 1200, h: 1600, label: "3:4, beside text on phones" },
  tall: { w: 900, h: 1600, label: "9:16, stories and phone backgrounds" },
} as const;
export type PageImageShape = keyof typeof PAGE_IMAGE_SHAPES;

export type ImageCredential = { provider: "openai" | "xai"; model: string; apiKey: string };

/** The account's key that can make images (OpenAI first, then xAI), or null: Claude and OpenRouter keys can't. */
export async function pageImageCredential(tx: UserTx, subAccountId: string): Promise<ImageCredential | null> {
  for (const provider of ["openai", "xai"] as const) {
    const c = await getAiCredential(tx, subAccountId, provider);
    const model = FALLBACK_MODELS.image[provider];
    if (c && c.provider === provider && model) return { provider, model, apiKey: c.apiKey };
  }
  return null;
}

export const NO_IMAGE_KEY = "Making images needs an OpenAI or xAI (Grok) key in Settings → AI (Claude can't make images). Use a picture from the Library or the person's own instead.";

/**
 * Rules every prompt carries: no words (they come out garbled; the page has its own text), no logos, and no real or
 * recognisable people, so a made-up face is never passed off as the coach, a customer or a testimonial.
 */
const RULES =
  "No text, letters, numbers, watermarks or logos anywhere in the image. Don't show real or recognisable people, celebrities or brands; people, if any, are clearly generic. Photographic or illustrated as described, clean and professional, suitable for a business web page.";

/** One picture for a page: made, cut to the shape and stored as WebP bytes. */
export async function makePageImage(
  credential: ImageCredential,
  input: { prompt: string; shape: PageImageShape },
  generate: (req: ImageRequest) => ReturnType<typeof generateImage> = generateImage,
): Promise<{ data: Buffer; width: number; height: number }> {
  const prompt = input.prompt.trim();
  if (prompt.length < 10) throw new UserFacingError("Describe the picture in a sentence or two.");
  const { w, h } = PAGE_IMAGE_SHAPES[input.shape];
  let res: Awaited<ReturnType<typeof generateImage>>;
  try {
    res = await generate({
      provider: credential.provider,
      model: credential.model,
      apiKey: credential.apiKey,
      prompt: `${prompt.slice(0, 2000)}\n\n${RULES}`,
      quality: "medium",
      ...sizeFor(credential.provider, credential.model, w, h),
    });
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    // The provider's own reason (a wrong key, its content rules, no credit) is what the person can act on.
    throw new UserFacingError(`The image couldn't be made: ${String((error as Error)?.message ?? error).slice(0, 300)}`);
  }
  const sharp = await loadSharp();
  const data = await sharp(Buffer.from(res.b64, "base64")).resize(w, h, { fit: "cover", position: "attention" }).webp({ quality: 82 }).toBuffer();
  return { data, width: w, height: h };
}
