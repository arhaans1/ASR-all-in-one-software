"use client";

import { useEffect, useRef } from "react";

/**
 * The contact page's parts talk through one window event (docs/CONTACTS.md "Contact page"): the header's quick
 * actions and the phone's bottom bar open a composer tab, the booking dialog, or the delete / block dialogs, wherever
 * those live on the page.
 */
export type ComposerTab = "note" | "whatsapp" | "email" | "call" | "task" | "meeting";
export type RecordAction = { type: "compose"; tab: ComposerTab } | { type: "book" } | { type: "delete" } | { type: "block" } | { type: "tab"; tab: RecordTab };
export type RecordTab = "activity" | "details" | "overview" | "recordings";

const EVENT = "asr:contact-record";

export function emitRecord(action: RecordAction) {
  window.dispatchEvent(new CustomEvent<RecordAction>(EVENT, { detail: action }));
}

export function useRecordEvent(handler: (action: RecordAction) => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const on = (e: Event) => ref.current((e as CustomEvent<RecordAction>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
}

/** localStorage that never throws (private windows, blocked storage): the page still works, it just won't remember. */
export function readStore<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
export function writeStore(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Nothing to do.
  }
}

/** Typing in a field, a select or an editor: shortcuts and the like leave the keys alone. */
export function isTyping(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}
