import type { StudentHome } from "@asr/core";
import { readableFill } from "@asr/core/portal-theme";

/** The business's colour (the theme's primary, kept in brand_color): buttons, badges and highlights. */
export const brandColor = (home: Pick<StudentHome, "branding"> | null) => {
  const c = home?.branding?.primaryColor;
  return c && /^#[0-9a-f]{6}$/i.test(c) ? readableFill(c) : "#4f46e5";
};
