// The icon element's and bullet lists' larger icon set (icon-set.ts), drawn as CSS masks: an empty <svg class="asr-svg
// asr-i-<name>"> painted in the text colour through the icon's shape. treeCss writes the mask of each icon a page uses,
// on the server for live pages, so only those reach the visitor. The 16 first icons (ICONS) stay components.

import { ICON_SET } from "./icon-set";
import { ICONS } from "./icons";
import type { PageNode } from "./types";
import { walkTree } from "./walk";

/** Every icon the icon element and lists can show: the first 16, then the set in its order. */
export const ELEMENT_ICONS = [...ICONS, ...Object.keys(ICON_SET).filter((n) => !(ICONS as readonly string[]).includes(n))] as [string, ...string[]];

const KNOWN = new Set(ELEMENT_ICONS);
export const isElementIcon = (name: unknown): name is string => typeof name === "string" && KNOWN.has(name);

/** The set's SVG for the builder's picker (trusted, generated markup). */
export const iconSvg = (name: string): string | null => {
  const inner = ICON_SET[name];
  return inner ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>` : null;
};

/** The mask rule of one set icon. */
export function iconMaskRule(name: string): string {
  const inner = ICON_SET[name];
  if (!inner || !/^[a-z0-9-]+$/.test(name)) return "";
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'>${inner.replace(/"/g, "'")}</svg>`;
  const data = svg.replace(/%/g, "%25").replace(/#/g, "%23").replace(/</g, "%3C").replace(/>/g, "%3E");
  return `.asr-i-${name}{--asr-i:url("data:image/svg+xml,${data}")}`;
}

/** The set icons a tree shows (icon elements, buttons' icons and list markers), for treeCss. */
export function treeSetIcons(root: readonly PageNode[]): string[] {
  const used = new Set<string>();
  const first = new Set<string>(ICONS);
  const take = (v: unknown) => {
    if (typeof v === "string" && ICON_SET[v] && !first.has(v)) used.add(v);
  };
  walkTree(root, (n) => {
    const key = n.type === "icon" || n.type === "button" ? "icon" : n.type === "list" ? "marker" : null;
    if (!key) return;
    take(n.props[key]);
    for (const r of Object.values(n.responsive ?? {})) take((r as Record<string, unknown> | undefined)?.[key]);
  });
  return [...used].sort();
}

/** The base rule: the icon's shape filled with the text colour. */
export const ICON_MASK_BASE =
  ".asr-svg{display:inline-block;flex:none;background-color:currentColor;-webkit-mask:var(--asr-i) center/contain no-repeat;mask:var(--asr-i) center/contain no-repeat}";
