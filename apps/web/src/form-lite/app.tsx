import type { CountryCode } from "@asr/core/phone";
import type { ResolvedFormTheme } from "@asr/core/form-theme-look";
import { EmbedHeight } from "@/components/forms/embed-height";
import { FormFontLinks } from "@/components/forms/font-links";
import { PublicForm, type PublicFormData } from "@/components/forms/public-form";

/**
 * The light pop-up / embed form (/cdn/form, docs/FUNNELS.md "Speed"): the same PublicForm and EmbedHeight the app uses,
 * built with Preact instead of React (scripts/build-form-lite.mjs) so the frame loads a small script instead of the
 * whole Next.js app. The server renders it to HTML (server.tsx) and the browser takes over that HTML (entry.tsx).
 */
export type LiteFormData = {
  form: PublicFormData;
  color?: string;
  defaultCountry?: CountryCode;
  theme: ResolvedFormTheme | null;
  embed: Parameters<typeof EmbedHeight>[0];
};

export function LiteForm({ data }: { data: LiteFormData }) {
  // The form's fonts come with the document, from this site (the /cdn/form route): no Google <link> of its own.
  return (
    <FormFontLinks.Provider value={false}>
      <EmbedHeight {...data.embed} />
      <PublicForm form={data.form} color={data.color} defaultCountry={data.defaultCountry} parent theme={data.theme} />
    </FormFontLinks.Provider>
  );
}
