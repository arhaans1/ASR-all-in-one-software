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
  return <Toaster position="bottom-right" richColors closeButton theme={theme} />;
}
