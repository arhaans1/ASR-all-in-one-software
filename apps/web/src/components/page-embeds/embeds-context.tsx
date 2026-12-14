"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, useTransition, type ReactNode } from "react";
import type { PagePopupEntry } from "@asr/core/page-popups";
import { pageEmbedInfoAction, type EmbedInfo } from "./actions";

/**
 * What the page builder's "create in place" drawers need (docs/FUNNELS.md "Create in place"): the page, a way to save
 * the editor's own changes first, and to reload the page afterwards. Mounted by the editor around its panels; the
 * funnel and the account's forms, calendars and products are fetched once when a drawer first needs them.
 */
export type PageEmbeds = {
  subAccountId: string;
  pageId: string;
  /** Saves the editor's pending changes; false when that failed (the drawer then stops). */
  saveFirst: () => Promise<boolean>;
  /** After the server changed the page: reload it in the editor. */
  reload: () => void;
  info: EmbedInfo | null;
  loadInfo: () => void;
  /** The page's pop-ups as the editor has them now (main first). */
  popups: PagePopupEntry[];
  /** The page's sections, for "Scroll to a section". */
  sections: { id: string; type: string }[];
};

const Ctx = createContext<PageEmbeds | null>(null);
const REFRESHING_ATTR = "data-page-refreshing";

export function PageEmbedsProvider({
  subAccountId,
  pageId,
  saveFirst,
  popups,
  sections,
  children,
}: {
  subAccountId: string;
  pageId: string;
  saveFirst: () => Promise<boolean>;
  popups: PagePopupEntry[];
  sections: { id: string; type: string }[];
  children: ReactNode;
}) {
  const router = useRouter();
  const [info, setInfo] = useState<EmbedInfo | null>(null);
  const [asked, setAsked] = useState(false);
  const loadInfo = useCallback(() => setAsked(true), []);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    void pageEmbedInfoAction(subAccountId, pageId).then((r) => {
      if (live && r.ok) setInfo(r.data);
    });
    return () => {
      live = false;
    };
  }, [asked, subAccountId, pageId]);
  // While the editor reloads the page after a server change, <html data-page-refreshing> is set (from the call until the
  // refreshed page is shown), so anything that must wait for the editor to settle can (the e2e tests do).
  const [refreshing, startRefresh] = useTransition();
  useEffect(() => {
    if (!refreshing) document.documentElement.removeAttribute(REFRESHING_ATTR);
  }, [refreshing]);
  useEffect(() => () => document.documentElement.removeAttribute(REFRESHING_ATTR), []);
  const reload = useCallback(() => {
    setAsked(false);
    setInfo(null);
    document.documentElement.setAttribute(REFRESHING_ATTR, "");
    startRefresh(() => router.refresh());
  }, [router]);
  return <Ctx.Provider value={{ subAccountId, pageId, saveFirst, reload, info, loadInfo, popups, sections }}>{children}</Ctx.Provider>;
}

/** The drawers' context (null outside the page builder, where they aren't offered). */
export function usePageEmbeds(): PageEmbeds | null {
  const c = useContext(Ctx);
  useEffect(() => {
    c?.loadInfo();
  }, [c]);
  return c;
}
