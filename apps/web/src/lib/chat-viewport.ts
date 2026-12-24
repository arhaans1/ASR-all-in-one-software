"use client";

import { useEffect, type RefObject } from "react";

/** More than this hidden at the bottom is a keyboard, not a browser bar. */
const KEYBOARD_PX = 120;

/**
 * The part of the screen a chat may fill, from the browser's visual viewport: an iPhone's keyboard covers the page
 * without changing 100dvh, and moves the visible part down. Null while the person is zoomed in (the page keeps its size).
 */
export function chatViewport(vv: { height: number; offsetTop: number; scale: number }, layoutHeight: number): { height: number; top: number; keyboard: boolean } | null {
  if (Math.abs(vv.scale - 1) > 0.01 || vv.height <= 0) return null;
  return { height: Math.round(vv.height), top: Math.max(0, Math.round(vv.offsetTop)), keyboard: layoutHeight - vv.height > KEYBOARD_PX };
}

/** While a chat fills the screen: keeps --chat-height, --chat-top and [data-chat-keyboard] (globals.css) up to date. */
export function useChatViewport(on: boolean) {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!on || !vv) return;
    const root = document.documentElement;
    const clear = () => {
      root.style.removeProperty("--chat-height");
      root.style.removeProperty("--chat-top");
      root.removeAttribute("data-chat-keyboard");
    };
    const update = () => {
      const v = chatViewport(vv, root.clientHeight);
      if (!v) return clear();
      root.style.setProperty("--chat-height", `${v.height}px`);
      root.style.setProperty("--chat-top", `${v.top}px`);
      root.toggleAttribute("data-chat-keyboard", v.keyboard);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      clear();
    };
  }, [on]);
}

/** A message list that was at its newest message stays there when its height changes (the keyboard opens or closes). */
export function useKeepAtBottom(list: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    let atBottom = true;
    const onScroll = () => {
      atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    };
    onScroll();
    const resized = new ResizeObserver(() => {
      if (atBottom) el.scrollTop = el.scrollHeight;
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    resized.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      resized.disconnect();
    };
  }, [list]);
}
