/** A doc's text as a one-line preview (the docs list). Its own module so the list doesn't load doc-format. */
export function docSnippet(text: string, max = 160): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}
