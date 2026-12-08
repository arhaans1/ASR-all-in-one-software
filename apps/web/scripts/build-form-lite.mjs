/**
 * Builds the light pop-up / embed form (docs/FUNNELS.md "Speed"; src/form-lite): the app's own form components compiled
 * with Preact (react → preact/compat) instead of the whole Next.js app.
 *
 * - public/_asr/form-lite.<hash>.js: the browser script (it takes over the server's HTML).
 * - public/_asr/phone-meta.<hash>.json: libphonenumber's metadata, fetched once a form with a phone field shows.
 * - src/form-lite/generated/: the server half (renders the form to HTML), the stylesheet (Tailwind, from the form's own
 *   files only) and the script's address, for app/cdn/form.
 *
 * Runs before `next dev`, `next build`, typecheck and the tests (package.json); the outputs aren't committed.
 * `--check` prints the sizes and fails above the budget (50 KB gzipped for the script).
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
const jsFile = `form-lite.${hash(js)}.js`;

// Tailwind: only the classes in the form's own files (and the route's wrapper).
const tw = path.dirname(require.resolve("tailwindcss/package.json"));
const sources = ["components/forms/public-form.tsx", "components/forms/phone-input.tsx", "components/forms/signature-pad.tsx", "app/cdn/form/[formId]/[mode]/[style]/route.ts"];
const candidates = new Set();
for (const f of sources) for (const word of (await readFile(path.join(src, f), "utf8")).split(/[\s"'`]+/)) if (word) candidates.add(word);
const compiler = await compile(await readFile(path.join(src, "form-lite/styles.css"), "utf8"), {
  base: path.join(src, "form-lite"),
  async loadStylesheet(id, base) {
    const file = id === "tailwindcss" ? path.join(tw, "index.css") : id.startsWith("tailwindcss/") ? path.join(tw, id.slice(12)) : path.resolve(base, id);
    return { path: file, base: path.dirname(file), content: await readFile(file, "utf8") };
  },
  async loadModule() {
    throw new Error("The light form's stylesheet loads no plugins");
  },
});
const css = (await transform(compiler.build([...candidates]), { loader: "css", minify: true, target: ["chrome90", "safari14", "firefox90"] })).code.trim();

await rm(outPublic, { recursive: true, force: true });
await mkdir(outPublic, { recursive: true });
await mkdir(outGen, { recursive: true });
await writeFile(path.join(outPublic, jsFile), js);
await writeFile(path.join(outPublic, metaFile), metaText);
await writeFile(path.join(outGen, "server.mjs"), server.outputFiles[0].contents);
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
console.log(`form-lite: script ${kb(js.length)} (${kb(gz)} gzipped), css ${kb(css.length)} (${kb(gzipSync(css).length)} gzipped), phone metadata ${kb(gzipSync(metaText).length)} gzipped, later`);
if (process.argv.includes("--check")) {
  const inputs = Object.entries(client.metafile.outputs[Object.keys(client.metafile.outputs)[0]].inputs).sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput);
  for (const [file, v] of inputs.slice(0, 15)) console.log(`  ${String(v.bytesInOutput).padStart(7)}  ${file.replace(/.*node_modules\/\.pnpm\/[^/]+\/node_modules\//, "")}`);
  if (gz > BUDGET_GZ) {
    console.error(`form-lite: the script is ${kb(gz)} gzipped, over the ${kb(BUDGET_GZ)} budget`);
    process.exit(1);
  }
}
