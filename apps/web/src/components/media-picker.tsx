"use client";

import type { LibraryPickKind } from "@asr/core/library-client";
import { LibraryPicker } from "@/components/library-picker";

/** "Add from Library" for fields that take an address (page and funnel editors, emails, docs): see LibraryPicker. */
export function MediaPicker({ onPick, kind = "image", label }: { onPick: (url: string) => void; kind?: LibraryPickKind; label?: string }) {
  return <LibraryPicker kind={kind} label={label} onPick={(f) => onPick(f.url)} />;
}
