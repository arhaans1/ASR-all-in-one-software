/**
 * Puts voice typing's files (TinyASR: the WebAssembly builds and the speech models, docs/COMM-HUB.md "Voice typing")
 * where the browser gets them. src/lib/voice-typing/voice-files.json lists them with their size and SHA-256, at one fixed
 * TinyASR commit; anything that doesn't match is refused.
 *
 * - With the R2 settings (docs/R2.md; Vercel's builds have them): copied from TinyASR's repository into the public bucket,
 *   once. Later builds find them there and copy nothing. Their address has the TinyASR version, so it's cached for good.
 * - On Vercel without a public R2 address, or with `--local`: into public/_asr (not committed, cached for a year).
 * - Otherwise (CI, tests, a developer's build): nothing. Voice typing then says it couldn't be downloaded.
 *
 * Runs after build-form-lite.mjs, which empties public/_asr. A failure never fails the build.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FOREVER = "public, max-age=31536000, immutable";

async function original(manifest, file, get) {
  const res = await get(`${manifest.repo}/${manifest.commit}/${file.source}`, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`${file.source}: ${res.status}`);
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.length !== file.bytes || createHash("sha256").update(data).digest("hex") !== file.sha256) throw new Error(`${file.source}: not the file we expect`);
  return data;
}

/** The public bucket's S3 address and keys, or null while a setting is missing (packages/core/src/r2.ts reads the same). */
export function bucketFromEnv(env) {
  const endpoint = (env.R2_ENDPOINT || (env.R2_ACCOUNT_ID ? `https://${env.R2_ACCOUNT_ID.trim()}.r2.cloudflarestorage.com` : "")).replace(/\/+$/, "");
  const [accessKeyId, secretAccessKey, bucket] = [env.R2_ACCESS_KEY_ID, env.R2_SECRET_ACCESS_KEY, env.R2_PUBLIC_BUCKET].map((v) => v?.trim());
  return endpoint && accessKeyId && secretAccessKey && bucket && env.NEXT_PUBLIC_R2_PUBLIC_URL ? { endpoint, accessKeyId, secretAccessKey, bucket } : null;
}

/** Returns the names of the files it copied. `get`: fetch, `signer`: aws4fetch's AwsClient (tests pass fakes). */
export async function copyToBucket(manifest, bucket, get, signer) {
  const copied = [];
  const send = async (url, init) => {
    const signed = await signer.sign(url, init);
    return get(signed.url, { method: init.method, headers: signed.headers, body: init.body, signal: AbortSignal.timeout(180_000) });
  };
  for (const file of Object.values(manifest.files)) {
    const url = `${bucket.endpoint}/${bucket.bucket}/${manifest.folder}/${file.file}`;
    const there = await send(url, { method: "HEAD" });
    if (there.ok && Number(there.headers.get("content-length")) === file.bytes) continue;
    if (!there.ok && there.status !== 404) throw new Error(`R2 read failed (${there.status})`);
    const res = await send(url, { method: "PUT", headers: { "content-type": file.type, "cache-control": FOREVER }, body: await original(manifest, file, get) });
    if (!res.ok) throw new Error(`R2 upload failed (${res.status})`);
    copied.push(file.file);
  }
  return copied;
}

async function copyToPublic(manifest) {
  const dir = path.join(root, "public/_asr", manifest.folder);
  await mkdir(dir, { recursive: true });
  for (const file of Object.values(manifest.files)) await writeFile(path.join(dir, file.file), await original(manifest, file, fetch));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const manifest = JSON.parse(await readFile(path.join(root, "src/lib/voice-typing/voice-files.json"), "utf8"));
    const bucket = bucketFromEnv(process.env);
    if (process.argv.includes("--local") || (!process.env.NEXT_PUBLIC_R2_PUBLIC_URL && process.env.VERCEL === "1")) {
      await copyToPublic(manifest);
      console.log("Voice typing: files are in public/_asr");
    } else if (bucket) {
      const { AwsClient } = await import(pathToFileURL(createRequire(import.meta.url).resolve("aws4fetch", { paths: [path.join(root, "../../packages/core")] })).href);
      const copied = await copyToBucket(manifest, bucket, fetch, new AwsClient({ ...bucket, service: "s3", region: "auto", retries: 0 }));
      console.log(copied.length ? `Voice typing: copied ${copied.join(", ")} to R2` : "Voice typing: files are in R2 already");
    } else console.log("Voice typing: no R2 settings here, files left as they are");
  } catch (e) {
    console.warn(`Voice typing: its files weren't put in place (${e instanceof Error ? e.message : e}). The rest of the build goes on.`);
  }
}
