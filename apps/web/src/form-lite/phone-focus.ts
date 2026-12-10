/**
 * Runs `load` once, the first time a phone field (`<input type="tel">`) gets focus: libphonenumber's metadata (about 21KB)
 * is fetched only by visitors who type a number. Until then numbers get the shim's rough check (the server checks again).
 */
export function whenPhoneFocused(load: () => void): void {
  const onFocus = (event: FocusEvent) => {
    const target = event.target as Element | null;
    if (!target?.matches?.('input[type="tel"]')) return;
    document.removeEventListener("focusin", onFocus, true);
    load();
  };
  document.addEventListener("focusin", onFocus, true);
  // A phone field that already has focus (autofocus before this script ran).
  if (document.activeElement?.matches?.('input[type="tel"]')) {
    document.removeEventListener("focusin", onFocus, true);
    load();
  }
}
