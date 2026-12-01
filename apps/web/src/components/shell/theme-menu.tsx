"use client";

import { Check, Monitor, Moon, Sun } from "lucide-react";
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

/** Light / Dark / Match device, in the account menu. `saved` is the choice stored in the person's preferences. */
export function ThemeMenuItems({ saved }: { saved: ThemeChoice }) {
  const [choice, setChoice] = useState<ThemeChoice>(saved);
  useEffect(() => setChoice(saved), [saved]);
  const pick = async (t: ThemeChoice) => {
    const before = choice;
    setChoice(t);
    applyTheme(t);
    const r = await setThemeAction(t);
    if (!r.ok) {
      setChoice(before);
      applyTheme(before);
      toast.error(r.error);
    }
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
