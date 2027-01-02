// Draws the app's icons, splash screens, call ring and sale sound from the web app's ASR Media Pro logo (pnpm --filter @asr/mobile assets).
// The results are committed; run it again after the logo changes. The source is a 512 px picture: with a vector logo,
// point SOURCE at a larger export and the icons come out sharper.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = join(ROOT, "../web/public/icon-512.png"); // a white mark on a near-black disc
const BADGE = join(ROOT, "../web/public/brand/push-badge.png"); // the white mark for the status bar
const INK = "#111111";
const RES = join(ROOT, "android/app/src/main/res");
const IOS = join(ROOT, "ios/App/App");

/** The white mark alone, transparent around it: how light the disc's picture is becomes how solid the mark is. */
async function markOnly() {
  const { data, info } = await sharp(SOURCE).flatten({ background: "#ffffff" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.alloc(info.width * info.height * 4, 255);
  const c = info.width / 2;
  const reach = info.width * 0.3; // inside the disc, past the mark
  for (let y = 0; y < info.height; y++)
    for (let x = 0; x < info.width; x++) {
      const i = y * info.width + x;
      const light = data[i * info.channels];
      out[i * 4 + 3] = Math.hypot(x - c, y - c) < reach ? Math.max(0, Math.min(255, Math.round(((light - 24) / (245 - 24)) * 255))) : 0;
    }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer().then((b) => sharp(b).trim().png().toBuffer());
}

const mark = await markOnly();
/** The mark at `share` of the picture's shorter side, centred on `background`. */
async function draw(file, width, height, share, background, { round = false, flat = false } = {}) {
  const size = Math.round(Math.min(width, height) * share);
  const inner = await sharp(mark).resize({ width: size, height: size, fit: "inside", kernel: "lanczos3" }).toBuffer();
  let img = sharp({ create: { width, height, channels: 4, background } }).composite([{ input: inner }]);
  if (round) img = sharp(await img.png().toBuffer()).composite([{ input: Buffer.from(`<svg width="${width}" height="${height}"><circle cx="${width / 2}" cy="${height / 2}" r="${width / 2}"/></svg>`), blend: "dest-in" }]);
  if (flat) img = sharp(await img.png().toBuffer()).flatten({ background }).removeAlpha(); // the App Store refuses icons with transparency
  await mkdir(dirname(file), { recursive: true });
  await img.png({ compressionLevel: 9, palette: true }).toFile(file);
}

const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };
const jobs = [draw(join(IOS, "Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png"), 1024, 1024, 0.66, INK, { flat: true })];
for (const n of ["", "-1", "-2"]) jobs.push(draw(join(IOS, `Assets.xcassets/Splash.imageset/splash-2732x2732${n}.png`), 2732, 2732, 0.16, INK, { flat: true }));
for (const [name, k] of [["mdpi", 1], ["hdpi", 1.5], ["xhdpi", 2], ["xxhdpi", 3], ["xxxhdpi", 4]]) {
  jobs.push(
    draw(join(RES, `mipmap-${name}/ic_launcher.png`), 48 * k, 48 * k, 0.72, INK),
    draw(join(RES, `mipmap-${name}/ic_launcher_round.png`), 48 * k, 48 * k, 0.7, INK, { round: true }),
    // Adaptive icon: 108 dp with only the middle 66 dp always shown.
    draw(join(RES, `mipmap-${name}/ic_launcher_foreground.png`), 108 * k, 108 * k, 0.48, CLEAR),
    draw(join(RES, `drawable-port-${name}/splash.png`), 320 * k, 480 * k, 0.45, INK),
    draw(join(RES, `drawable-land-${name}/splash.png`), 480 * k, 320 * k, 0.45, INK),
    sharp(BADGE).resize(24 * k, 24 * k, { fit: "contain", background: CLEAR }).png().toBuffer().then(async (b) => {
      await mkdir(join(RES, `drawable-${name}`), { recursive: true });
      await writeFile(join(RES, `drawable-${name}/ic_stat_asr.png`), b);
    }),
  );
}
// The app's button on the iPhone's call screen (CallKit): the white mark, 40 points.
jobs.push(
  sharp(BADGE).resize(120, 120, { fit: "contain", background: CLEAR }).png().toBuffer().then(async (b) => {
    const dir = join(IOS, "Assets.xcassets/CallIcon.imageset");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "call-icon@3x.png"), b);
    await writeFile(join(dir, "Contents.json"), JSON.stringify({ images: [{ idiom: "universal", filename: "call-icon@3x.png", scale: "3x" }], info: { version: 1, author: "xcode" }, properties: { "template-rendering-intent": "template" } }, null, 2) + "\n");
  }),
);
jobs.push(draw(join(RES, "drawable/splash.png"), 480, 320, 0.45, INK));
await Promise.all(jobs);

/** A two-tone phone ring made here (no licence needed): 28 s, as iOS stops at 30 and plays its default sound past that. */
function ring() {
  const rate = 11_025;
  const seconds = 28;
  const samples = Buffer.alloc(rate * seconds * 2);
  for (let i = 0; i < rate * seconds; i++) {
    const t = i / rate;
    const beat = t % 3; // two rings, then a pause
    const ringing = beat < 0.8 ? beat : beat >= 1 && beat < 1.8 ? beat - 1 : -1;
    if (ringing < 0) continue;
    const edge = Math.min(1, ringing / 0.02, (0.8 - ringing) / 0.08);
    const wobble = Math.floor(ringing / 0.05) % 2 ? 1 : 0.8;
    const tone = (wobble === 1 ? Math.sin(2 * Math.PI * 1046.5 * t) : Math.sin(2 * Math.PI * 880 * t)) * 0.6 + Math.sin(2 * Math.PI * 1318.5 * t) * 0.25;
    samples.writeInt16LE(Math.round(tone * edge * 0.75 * 32_767), i * 2);
  }
  return wav(samples, rate);
}
/** 16-bit mono PCM with its header. */
function wav(samples, rate) {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + samples.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(samples.length, 40);
  return Buffer.concat([head, samples]);
}
/** A sale's "cha-ching", made here too: a drawer's two quick clicks, then two bright bells that fade out (1.3 s). */
function sale() {
  const rate = 22_050;
  const seconds = 1.3;
  const samples = Buffer.alloc(Math.floor(rate * seconds) * 2);
  let seed = 7; // the same noise every time, so the file doesn't change between runs
  const noise = () => ((seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647) * 2 - 1;
  const bell = (t, start, hz) => {
    const x = t - start;
    if (x < 0) return 0;
    const ring = [[1, 0.5, 4], [2.76, 0.28, 7], [5.4, 0.14, 11]].reduce((sum, [k, level, fade]) => sum + Math.sin(2 * Math.PI * hz * k * x) * level * Math.exp(-fade * x), 0);
    return ring * Math.min(1, x / 0.002);
  };
  for (let i = 0; i < samples.length / 2; i++) {
    const t = i / rate;
    const click = [0, 0.07].reduce((sum, at) => sum + (t >= at ? noise() * Math.exp(-90 * (t - at)) * 0.45 : 0), 0);
    const end = Math.min(1, (seconds - t) / 0.1);
    const value = (click + bell(t, 0.14, 1_568) * 0.8 + bell(t, 0.24, 2_093)) * 0.7 * end;
    samples.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32_767), i * 2);
  }
  return wav(samples, rate);
}
await mkdir(join(RES, "raw"), { recursive: true });
await Promise.all([writeFile(join(IOS, "ring.wav"), ring()), writeFile(join(RES, "raw/ring.wav"), ring()), writeFile(join(IOS, "sale.wav"), sale()), writeFile(join(RES, "raw/sale.wav"), sale())]);
console.log("Icons, splash screens, ring and sale sound written.");
