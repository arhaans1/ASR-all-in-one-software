"use client";

import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { setThemeAction } from "@/app/theme-actions";
import { applyTheme, parseTheme, THEME_KEY, type ThemeChoice } from "@/lib/theme";
import { DropdownItem, DropdownLabel } from "../ui/overlay";

const OPTIONS: { key: ThemeChoice; label: string; icon: typeof Sun }[] = [
  { key: "light", label: "Light", icon: Sun },
  { key: "dark", label: "Dark", icon: Moon },
  { key: "system", label: "Match device", icon: Monitor },
];

/** The theme the page is drawn in now (data-theme on <html>; none is "Match device"). */
const shownTheme = (): ThemeChoice => parseTheme(document.documentElement.dataset.theme);

/**
 * Light / Dark / Match device, in the account menu. `saved` is the choice stored in the person's preferences. The check
 * mark follows the page itself: the menu is drawn afresh each time it opens, and `saved` can be an older copy of the
 * layout (it used to show the previous choice after a switch, or after coming back from the member portal).
 */
export function ThemeMenuItems({ saved }: { saved: ThemeChoice }) {
  const router = useRouter();
  const [choice, setChoice] = useState<ThemeChoice>(() => (typeof document === "undefined" ? saved : shownTheme()));
  useEffect(() => setChoice(shownTheme()), [saved]);
  const pick = async (t: ThemeChoice) => {
    const before = choice;
    setChoice(t);
    applyTheme(t);
    const r = await setThemeAction(t);
    if (!r.ok) {
      setChoice(before);
      applyTheme(before);
      toast.error(r.error);
      return;
    }
    // Fresh copies of the pages, so no older one puts the previous theme back (ThemeSync) when it's shown again.
    router.refresh();
  };
  return (
    <>
      <DropdownLabel>Theme</DropdownLabel>
      {OPTIONS.map(({ key, label, icon: Icon }) => (
        <DropdownItem key={key} onSelect={() => void pick(key)}>
          <Icon /> <span className="flex-1">{label}</span>
          {choice === key ? <Check className="!text-brand" aria-label="Selected" /> : null}
        </DropdownItem>
      ))}
    </>
  );
}

/** Always mounted in the app frame: another device may have changed the choice, and the saved one wins over this browser's copy. */
export function ThemeSync({ saved }: { saved: ThemeChoice }) {
  useEffect(() => {
    let local: ThemeChoice = "system";
    try {
      local = parseTheme(localStorage.getItem(THEME_KEY));
    } catch {}
    if (local !== saved || (document.documentElement.dataset.theme ?? "system") !== saved) applyTheme(saved);
  }, [saved]);
  return null;
}
