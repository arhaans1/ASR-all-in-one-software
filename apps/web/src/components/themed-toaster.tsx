"use client";

import { useEffect, useState } from "react";
import { Toaster } from "sonner";

/** Toasts follow the person's light/dark choice (data-theme on <html>), else the device. */
export function ThemedToaster() {
  const [theme, setTheme] = useState<"light" | "dark" | "system">("system");
  useEffect(() => {
    const read = () => {
      const t = document.documentElement.dataset.theme;
      setTheme(t === "light" || t === "dark" ? t : "system");
    };
    read();
    const obs = new MutationObserver(read);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);
  // Above the phone's bottom tabs where they show (globals.css).
  return <Toaster position="bottom-right" richColors closeButton theme={theme} offset={{ bottom: "calc(24px + var(--bottom-tabs, 0px))" }} mobileOffset={{ bottom: "calc(16px + var(--bottom-tabs, 0px))" }} />;
}
