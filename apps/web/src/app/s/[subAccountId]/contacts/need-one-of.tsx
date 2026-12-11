"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Stops a form from sending until one of `names` is filled in, and says why next to the fields instead of under the
 * buttons. The message goes away as soon as one is filled in. The server still checks (this is only the quick answer).
 */
export function NeedOneOf({ names, message }: { names: string[]; message: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [show, setShow] = useState(false);
  const key = names.join(",");

  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const inputs = key.split(",").map((n) => form.elements.namedItem(n)).filter((el): el is HTMLInputElement => el instanceof HTMLInputElement);
    const first = inputs[0];
    if (!first) return;
    const check = () => {
      const filled = inputs.some((i) => i.value.trim() !== "");
      first.setCustomValidity(filled ? "" : message);
      if (filled) setShow(false);
    };
    // The browser's own bubble is replaced by the line below the fields.
    const onInvalid = (e: Event) => {
      if (inputs.some((i) => i.value.trim() !== "")) return;
      e.preventDefault();
      setShow(true);
    };
    check();
    form.addEventListener("input", check);
    form.addEventListener("reset", () => queueMicrotask(check));
    first.addEventListener("invalid", onInvalid);
    return () => {
      form.removeEventListener("input", check);
      first.removeEventListener("invalid", onInvalid);
      first.setCustomValidity("");
    };
  }, [key, message]);

  return (
    <p ref={ref} role="alert" hidden={!show} className="-mt-1 text-sm text-danger">
      {message}
    </p>
  );
}
