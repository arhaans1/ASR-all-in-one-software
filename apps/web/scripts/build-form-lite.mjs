/**
 * Builds the light pop-up / embed form (docs/FUNNELS.md "Speed"; src/form-lite) and the light section pages
 * (src/page-lite): the app's own form and page components compiled with Preact (react → preact/compat) instead of the
 * whole Next.js app.
 *
 * - public/_asr/form-lite.<hash>.js: the browser script (it takes over the server's HTML).
 * - public/_asr/phone-meta.<hash>.json: libphonenumber's metadata, fetched once a phone field gets focus.
 * - public/_asr/page/page-lite.<hash>.js and its chunks: the section pages' browser script (an ES module; booking,
 *   forms and the pop-up are chunks loaded when a page shows them).
 * - src/page-lite/generated/: the pages' server half, stylesheet (Tailwind from the files the page script is built
 *   from) and script addresses, for lib/page-lite-document.ts.
 * - src/form-lite/generated/: the server half (renders the form to HTML), the stylesheet (Tailwind, from the form's own
 *   files only) and the script's address, for app/cdn/form.
 *
 * Runs before `next dev`, `next build`, typecheck and the tests (package.json); the outputs aren't committed.
 * `--check` prints the sizes and fails above the budgets (50 KB gzipped for the form's script, 60 KB for the page
 * script with the chunks it imports up front).
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build, transform } from "esbuild";
import { compile } from "tailwindcss";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "src");
const outPublic = path.join(root, "public/_asr");
const outGen = path.join(src, "form-lite/generated");
const require = createRequire(import.meta.url);
const BUDGET_GZ = 50 * 1024;
const PAGE_BUDGET_GZ = 60 * 1024;

const hash = (data) => createHash("sha256").update(data).digest("hex").slice(0, 12);

// libphonenumber's metadata: the dial codes go into the script, the rest is fetched later.
const metaPath = require.resolve("libphonenumber-js/metadata.min.json", { paths: [path.join(root, "../../packages/core")] });
const metaText = await readFile(metaPath, "utf8");
const meta = JSON.parse(metaText);
const dial = Object.fromEntries(Object.entries(meta.countries).map(([code, c]) => [code, c[0]]));
const metaFile = `phone-meta.${hash(metaText)}.json`;

const shim = path.join(src, "form-lite/phone-shim.ts");
const aliases = (server) => ({
  react: "preact/compat",
  "react-dom": "preact/compat",
  "react-dom/client": "preact/compat/client",
  "react-dom/server": server ? "preact-render-to-string" : "preact/compat",
  "react/jsx-runtime": "preact/jsx-runtime",
  "react/jsx-dev-runtime": "preact/jsx-runtime",
});
const plugin = {
  name: "asr-form-lite",
  setup(b) {
    // Only the core phone helpers get the shim (the shim itself uses libphonenumber-js/core).
    b.onResolve({ filter: /^libphonenumber-js\/min$/ }, () => ({ path: shim }));
    b.onResolve({ filter: /^asr:dial-codes$/ }, () => ({ path: "dial-codes", namespace: "asr" }));
    b.onLoad({ filter: /.*/, namespace: "asr" }, () => ({ contents: JSON.stringify(dial), loader: "json" }));
    // The form never needs the server-only marker's guard; nothing server-only may end up here.
    b.onResolve({ filter: /^server-only$/ }, () => ({ errors: [{ text: "server-only module imported into the light form" }] }));
  },
};
// The light section pages (src/page-lite): next/dynamic becomes the page-lite shim, each call with a stable id (the same
// in the server and browser builds), and react-dom gets React 19's resource hints.
const dynamicShim = path.join(src, "page-lite/dynamic-shim.tsx");
const reactDomShim = path.join(src, "page-lite/react-dom-shim.ts");
const pagePlugin = {
  name: "asr-page-lite",
  setup(b) {
    b.onResolve({ filter: /^next\/dynamic$/ }, () => ({ path: dynamicShim }));
    b.onResolve({ filter: /^react-dom$/ }, (args) => (args.importer === reactDomShim ? undefined : { path: reactDomShim }));
    b.onResolve({ filter: /^next\// }, (args) => ({ errors: [{ text: `${args.path} imported into the light section page (from ${path.relative(src, args.importer)})` }] }));
    b.onLoad({ filter: /components\/.*\.tsx$/ }, async (args) => {
      const text = await readFile(args.path, "utf8");
      if (!text.includes('from "next/dynamic"')) return undefined;
      let n = 0;
      const rel = path.relative(src, args.path).replace(/\\/g, "/");
      return { contents: text.replace(/\bdynamic\(\s*\(\)\s*=>/g, () => `dynamic(${JSON.stringify(`${rel}#${n++}`)}, () =>`), loader: "tsx" };
    });
  },
};
const common = (server) => ({
  bundle: true,
  minify: true,
  legalComments: "none",
  target: ["es2020", "safari14"],
  jsx: "automatic",
  jsxImportSource: "react",
  alias: aliases(server),
  tsconfig: path.join(root, "tsconfig.json"),
  define: { "process.env.NODE_ENV": '"production"', __ASR_PHONE_META__: JSON.stringify(`/_asr/${metaFile}`) },
  plugins: [plugin],
  logLevel: "warning",
  logOverride: { "unsupported-jsx-comment": "silent" },
  write: false,
  metafile: true,
});

const [client, server] = await Promise.all([
  build({ ...common(false), entryPoints: [path.join(src, "form-lite/entry.tsx")], format: "iife", platform: "browser" }),
  build({ ...common(true), entryPoints: [path.join(src, "form-lite/server.tsx")], format: "esm", platform: "neutral", mainFields: ["module", "main"], minify: false }),
]);
const js = client.outputFiles[0].contents;

// The light section pages: the browser script splits off the lazy parts (booking, forms, the pop-up) into chunks.
const pageAliases = (server) => ({ ...aliases(server), "react-dom": reactDomShim });
// NEXT_PUBLIC_* settings are written into the script at build time, as Next.js does (the server half too, so both match).
const publicEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("NEXT_PUBLIC_")).map(([k, v]) => [`process.env.${k}`, JSON.stringify(v)]));
const pageDefine = {
  ...common(false).define,
  ...publicEnv,
  "process.env.NEXT_PUBLIC_SUPABASE_URL": JSON.stringify(process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""),
  // Library files in Cloudflare R2 (docs/R2.md; lib/thumb.ts): "" while it isn't set up.
  "process.env.NEXT_PUBLIC_R2_PUBLIC_URL": JSON.stringify(process.env.NEXT_PUBLIC_R2_PUBLIC_URL ?? ""),
  // The isolated host for custom pages (docs/FUNNELS.md "The pages host"): "" while it isn't set up.
  "process.env.NEXT_PUBLIC_PAGES_ORIGIN": JSON.stringify(process.env.PUBLIC_PAGES_ORIGIN || process.env.NEXT_PUBLIC_PAGES_ORIGIN || ""),
};
const [pageClient, pageServer] = await Promise.all([
  build({ ...common(false), define: pageDefine, alias: pageAliases(false), plugins: [plugin, pagePlugin], entryPoints: { "page-lite": path.join(src, "page-lite/entry.tsx") }, format: "esm", splitting: true, platform: "browser", outdir: path.join(outPublic, "page"), entryNames: "[name].[hash]", chunkNames: "c.[hash]" }),
  build({ ...common(true), define: pageDefine, alias: pageAliases(true), plugins: [plugin, pagePlugin], entryPoints: [path.join(src, "page-lite/server.tsx")], format: "esm", platform: "neutral", mainFields: ["module", "main"], minify: false }),
]);
const pageEntry = pageClient.outputFiles.find((f) => /\/page-lite\.[A-Z0-9]+\.js$/i.test(f.path));
const pageEntryGz = gzipSync(pageEntry.contents).length;
// Browsers have no `process`: anything left reading it would stop the page script.
for (const f of pageClient.outputFiles) {
  const left = /\bprocess\.(?:env|argv|cwd)\b[.\w]*/.exec(new TextDecoder().decode(f.contents));
  if (left) throw new Error(`page-lite: ${path.basename(f.path)} still reads ${left[0]} (only NODE_ENV and NEXT_PUBLIC_* are written in)`);
}
const jsFile = `form-lite.${hash(js)}.js`;

// Tailwind: only the classes in the form's own files (and the route's wrapper).
const tw = path.dirname(require.resolve("tailwindcss/package.json"));
async function tailwind(stylesheet, files) {
  const candidates = new Set();
  for (const f of files) for (const word of (await readFile(f, "utf8")).split(/[\s"'`]+/)) if (word) candidates.add(word);
  const compiler = await compile(await readFile(stylesheet, "utf8"), {
    base: path.dirname(stylesheet),
    async loadStylesheet(id, base) {
      const file = id === "tailwindcss" ? path.join(tw, "index.css") : id.startsWith("tailwindcss/") ? path.join(tw, id.slice(12)) : path.resolve(base, id);
      return { path: file, base: path.dirname(file), content: await readFile(file, "utf8") };
    },
    async loadModule() {
      throw new Error("The light pages' stylesheets load no plugins");
    },
  });
  return (await transform(compiler.build([...candidates]), { loader: "css", minify: true, target: ["chrome90", "safari14", "firefox90"] })).code.trim();
}
const sources = ["components/forms/public-form.tsx", "components/forms/phone-input.tsx", "components/forms/signature-pad.tsx", "app/cdn/form/[formId]/[mode]/[style]/route.ts"];
const css = await tailwind(path.join(src, "form-lite/styles.css"), sources.map((f) => path.join(src, f)));
// The section pages': every file of the app (and core) the page script is built from, and the document's wrapper.
const pageInputs = new Set([path.join(src, "lib/page-lite-document.ts")]);
for (const out of Object.values(pageClient.metafile.outputs)) for (const f of Object.keys(out.inputs)) if (!f.includes("node_modules") && /\.(tsx?|mjs)$/.test(f)) pageInputs.add(path.resolve(root, f));
const pageCss = await tailwind(path.join(src, "page-lite/styles.css"), [...pageInputs]);
// The chunks the page script imports up front (preloaded with it, so they don't wait for it).
const outName = (f) => path.basename(f);
const entryOut = Object.entries(pageClient.metafile.outputs).find(([, o]) => o.entryPoint)?.[0];
const upFront = new Set();
const walk = (o) => {
  for (const imp of pageClient.metafile.outputs[o]?.imports ?? []) if (imp.kind === "import-statement" && !upFront.has(imp.path)) (upFront.add(imp.path), walk(imp.path));
};
walk(entryOut);

await rm(outPublic, { recursive: true, force: true });
await mkdir(outPublic, { recursive: true });
await mkdir(outGen, { recursive: true });
await writeFile(path.join(outPublic, jsFile), js);
await writeFile(path.join(outPublic, metaFile), metaText);
await writeFile(path.join(outGen, "server.mjs"), server.outputFiles[0].contents);
await mkdir(path.join(outPublic, "page"), { recursive: true });
for (const f of pageClient.outputFiles) await writeFile(f.path, f.contents);
const outPageGen = path.join(src, "page-lite/generated");
await mkdir(outPageGen, { recursive: true });
await writeFile(path.join(outPageGen, "server.mjs"), pageServer.outputFiles[0].contents);
const upFrontGz = [...upFront].reduce((n, o) => n + gzipSync(pageClient.outputFiles.find((f) => f.path.endsWith(outName(o))).contents).length, 0);
await writeFile(
  path.join(outPageGen, "index.ts"),
  `// Generated by scripts/build-form-lite.mjs; not committed.
// @ts-ignore -- plain JavaScript (Preact and the page renderer, bundled)
import * as server from "./server.mjs";
import type { LitePageData } from "../app";

export const renderLitePage: (data: LitePageData) => Promise<{ html: string; dynamic: string[]; hints: string[] }> = server.renderLitePage;
export const PAGE_LITE_SCRIPT = ${JSON.stringify(`/_asr/page/${outName(pageEntry.path)}`)};
export const PAGE_LITE_PRELOAD: string[] = ${JSON.stringify([...upFront].map((o) => `/_asr/page/${outName(o)}`))};
export const PAGE_LITE_CSS = ${JSON.stringify(pageCss)};
export const PAGE_LITE_SIZES = ${JSON.stringify({ js: pageEntry.contents.length, jsGzip: pageEntryGz, upFrontGzip: upFrontGz, css: pageCss.length, cssGzip: gzipSync(pageCss).length })};
`,
);
await writeFile(
  path.join(outGen, "index.ts"),
  `// Generated by scripts/build-form-lite.mjs; not committed.
// @ts-ignore -- plain JavaScript (Preact and the form, bundled)
import * as server from "./server.mjs";
import type { LiteFormData } from "../app";

export const renderLiteForm: (data: LiteFormData) => string = server.renderLiteForm;
export const FORM_LITE_SCRIPT = ${JSON.stringify(`/_asr/${jsFile}`)};
export const FORM_LITE_CSS = ${JSON.stringify(css)};
export const FORM_LITE_SIZES = ${JSON.stringify({ js: js.length, jsGzip: gzipSync(js).length, css: css.length, cssGzip: gzipSync(css).length, phoneMetaGzip: gzipSync(metaText).length })};
`,
);

const gz = gzipSync(js).length;
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`page-lite: script ${kb(pageEntryGz)} gzipped (+ ${kb(upFrontGz)} shared), css ${kb(pageCss.length)} (${kb(gzipSync(pageCss).length)} gzipped)`);
console.log(`form-lite: script ${kb(js.length)} (${kb(gz)} gzipped), css ${kb(css.length)} (${kb(gzipSync(css).length)} gzipped), phone metadata ${kb(gzipSync(metaText).length)} gzipped, later`);
if (process.argv.includes("--check")) {
  const inputs = Object.entries(client.metafile.outputs[Object.keys(client.metafile.outputs)[0]].inputs).sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput);
  for (const [file, v] of inputs.slice(0, 15)) console.log(`  ${String(v.bytesInOutput).padStart(7)}  ${file.replace(/.*node_modules\/\.pnpm\/[^/]+\/node_modules\//, "")}`);
  if (pageEntryGz + upFrontGz > PAGE_BUDGET_GZ) {
    console.error(`page-lite: the page script is ${kb(pageEntryGz + upFrontGz)} gzipped with its shared chunks, over the ${kb(PAGE_BUDGET_GZ)} budget`);
    process.exit(1);
  }
  if (gz > BUDGET_GZ) {
    console.error(`form-lite: the script is ${kb(gz)} gzipped, over the ${kb(BUDGET_GZ)} budget`);
    process.exit(1);
  }
}
