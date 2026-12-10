import { createContext } from "react";

/**
 * Whether a form adds its own Google Fonts `<link>`s for its theme fonts (the app). The light form (/cdn/form) and light
 * section pages serve those fonts from the page's own address instead (docs/FUNNELS.md "Speed"), so they turn it off.
 */
export const FormFontLinks = createContext(true);
