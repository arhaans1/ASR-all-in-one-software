/** Browser-safe: the person's light/dark choice. Saved in their preferences and mirrored in localStorage for a no-flash first paint. */
export type ThemeChoice = "light" | "dark" | "system";
export const THEME_KEY = "asr-theme";

export const parseTheme = (v: unknown): ThemeChoice => (v === "light" || v === "dark" ? v : "system");

/** Runs in <head> before the page paints. */
export const THEME_BOOT_SCRIPT = `try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

export function applyTheme(choice: ThemeChoice) {
  const el = document.documentElement;
  if (choice === "system") delete el.dataset.theme;
  else el.dataset.theme = choice;
  try {
    if (choice === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    // private mode: the page still follows the choice until reload
  }
}
