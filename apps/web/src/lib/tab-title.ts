"use client";

import { useEffect } from "react";

/** Keeps the browser tab's title in step with the title box (the part before " · " is the page's own). */
export function useTabTitle(title: string) {
  useEffect(() => {
    const at = document.title.indexOf(" · ");
    document.title = title + (at >= 0 ? document.title.slice(at) : "");
  }, [title]);
}
