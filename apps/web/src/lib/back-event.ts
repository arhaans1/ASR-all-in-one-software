/** Android's Back button in the phone app: something open over the page closes itself and takes it (docs/MOBILE-APP.md). */
export const BACK_EVENT = "asr-app-back";

const open: (() => void)[] = [];

function onBack(e: Event) {
  const close = open.at(-1);
  if (!close || e.defaultPrevented) return;
  e.preventDefault();
  close();
}

/** Back calls `close` instead of leaving the page, until the returned function runs. The one opened last goes first. */
export function takeBack(close: () => void): () => void {
  if (!open.length) window.addEventListener(BACK_EVENT, onBack);
  open.push(close);
  return () => {
    const i = open.lastIndexOf(close);
    if (i >= 0) open.splice(i, 1);
    if (!open.length) window.removeEventListener(BACK_EVENT, onBack);
  };
}
