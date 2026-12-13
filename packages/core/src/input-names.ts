/** Input names from labels and page inputs (browser-safe; shared by headless forms and booking links). */
export const normName = (name: string) => name.trim().toLowerCase().replace(/[\s-]+/g, "_");
export const labelName = (label: string) =>
  label
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
