"use client";

import type { PopupHeader } from "@asr/core/popup-header";
import { useEffect } from "react";

/**
 * In an embed or pop-up (forms.js): tells the page around it how tall the form is (so the frame fits without scrolling),
 * the form's background and text colour (the pop-up's box takes them), its pop-up header and font, and when Escape is pressed.
 */
export function EmbedHeight({
  formId,
  background = null,
  text = null,
  popupHeader = null,
  font = null,
  fontHref = null,
  headingFont = null,
  headingFontHref = null,
  radius = null,
}: {
  formId: string;
  background?: string | null;
  text?: string | null;
  /** In a pop-up: the form's own header (title, image, kicker, price, offer); forms.js draws it above the frame. */
  popupHeader?: PopupHeader | null;
  font?: string | null;
  fontHref?: string | null;
  /** In a pop-up: the header title's font (the form theme's heading font) and its stylesheet. */
  headingFont?: string | null;
  headingFontHref?: string | null;
  /** In a pop-up: the box's corner radius in px (from the form theme's radius). */
  radius?: number | null;
}) {
  const header = popupHeader ? JSON.stringify(popupHeader) : null;
  useEffect(() => {
    if (window.parent === window) return;
    let last = 0;
    const send = () => {
      const height = Math.ceil(document.documentElement.scrollHeight);
      if (Math.abs(height - last) < 2) return;
      last = height;
      window.parent.postMessage({ type: "asr:form:height", formId, height, background, text, popup: header ? JSON.parse(header) : null, font, fontHref, headingFont, headingFontHref, radius }, "*");
    };
    send();
    const ro = new ResizeObserver(send);
    ro.observe(document.body);
    // In a pop-up, Escape inside the form closes it (the page around the frame doesn't get the key).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") window.parent.postMessage({ type: "asr:form:close", formId }, "*");
    };
    document.addEventListener("keydown", onKey);
    return () => {
      ro.disconnect();
      document.removeEventListener("keydown", onKey);
    };
  }, [formId, background, text, header, font, fontHref, headingFont, headingFontHref, radius]);
  return null;
}
