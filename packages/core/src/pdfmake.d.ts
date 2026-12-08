// Just what doc-export.ts uses of pdfmake 0.2 (server build). @types/pdfmake isn't used: it pulls the browser's DOM
// types into the whole package.
declare module "pdfmake" {
  type FontFiles = Record<"normal" | "bold" | "italics" | "bolditalics", Buffer>;
  type PdfDocument = { on(event: string, listener: (...args: never[]) => void): void; end(): void };
  export class Printer {
    constructor(fonts: Record<string, FontFiles>);
    createPdfKitDocument(definition: Record<string, unknown>): PdfDocument;
  }
  export default Printer;
}

declare module "pdfmake/build/vfs_fonts.js" {
  const vfs: Record<string, string>;
  export default vfs;
}
