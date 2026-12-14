// "Show or hide parts" on a button (docs/FUNNELS.md "Show and hide on click"): a click hides some of the page's parts
// and shows others, like GoHighLevel's "Hide & Show Elements" action. A part to show starts hidden (Advanced → Show on).
// The button carries the parts' ids; a tiny delegated script (only on pages that use it) adds `asr-hid` / `asr-shown`.
// No zod: style.ts and the light page use this.

import type { PageNode } from "./types";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_TOGGLE_PARTS = 30;

const ids = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && ID.test(x)))].slice(0, MAX_TOGGLE_PARTS) : []);

/** A button's parts to show and hide, or null when it has none. */
export function nodeToggle(node: Pick<PageNode, "type" | "props">): { show: string[]; hide: string[] } | null {
  if (node.type !== "button") return null;
  const t = node.props.toggle;
  if (!t || typeof t !== "object") return null;
  const show = ids((t as Record<string, unknown>).show);
  const hide = ids((t as Record<string, unknown>).hide);
  return show.length || hide.length ? { show, hide } : null;
}

/** Ids of every part some button shows: their per-device hiding gives way once a click shows them. */
export function toggleTargets(root: readonly PageNode[]): Set<string> {
  const out = new Set<string>();
  const walk = (nodes: readonly PageNode[]) => {
    for (const n of nodes) {
      for (const id of nodeToggle(n)?.show ?? []) out.add(id);
      if (n.children) walk(n.children);
    }
  };
  walk(root);
  return out;
}

export function treeHasToggle(root: readonly PageNode[]): boolean {
  const walk = (nodes: readonly PageNode[]): boolean => nodes.some((n) => nodeToggle(n) !== null || (n.children ? walk(n.children) : false));
  return walk(root);
}

/** One listener for the whole page: a click on a show / hide button hides, then shows, the parts it names. */
export const TOGGLE_SCRIPT =
  "document.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-asr-show],[data-asr-hide]');if(!b)return;e.preventDefault();" +
  "function each(a,f){(b.getAttribute(a)||'').split(' ').forEach(function(id){if(/^[A-Za-z0-9_-]+$/.test(id))document.querySelectorAll('.n-'+id).forEach(f)})}" +
  "each('data-asr-hide',function(el){el.classList.add('asr-hid');el.classList.remove('asr-shown')});" +
  "each('data-asr-show',function(el){el.classList.remove('asr-hid');el.classList.add('asr-shown')})});";
