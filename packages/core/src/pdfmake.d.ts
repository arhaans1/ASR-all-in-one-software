// Just what doc-export.ts uses of pdfmake (server build). @types/pdfmake isn't used: it pulls the browser's DOM types
// into the whole package.
declare module "pdfmake" {
  type Pdf = { getBuffer(): Promise<Buffer> };
  const pdfmake: {
    setFonts(fonts: Record<string, Record<"normal" | "bold" | "italics" | "bolditalics", string | Buffer>>): void;
    setUrlAccessPolicy(policy: (url: string) => boolean): void;
    setLocalAccessPolicy(policy: (path: string) => boolean): void;
    createPdf(definition: Record<string, unknown>): Pdf;
  };
  export default pdfmake;
}

declare module "pdfmake/build/vfs_fonts.js" {
  const vfs: Record<string, string>;
  export default vfs;
}
