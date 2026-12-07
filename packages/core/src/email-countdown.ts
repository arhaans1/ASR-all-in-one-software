/**
 * The email countdown timer's picture (server only): an animated GIF of the days, hours, minutes and seconds
 * left until a moment, drawn fresh each time the email is opened. It plays the next 60 seconds once and stops,
 * then shows the ended message once the time has passed. Drawn with a built-in pixel font, so it looks the same
 * everywhere and needs no fonts on the server. Public (GET /api/email/countdown): no account data, only what's
 * in its link.
 */
import sharp from "sharp";

const GLYPHS: Record<string, string> = {
  "0": ".###.#...##..###.#.###..##...#.###.",
  "1": "..#...##....#....#....#....#...###.",
  "2": ".###.#...#....#...#...#...#...#####",
  "3": "#####...#...#.....#.....##...#.###.",
  "4": "...#...##..#.#.#..#.#####...#....#.",
  "5": "######....####.....#....##...#.###.",
  "6": "..##..#...#....####.#...##...#.###.",
  "7": "#####....#...#...#...#....#....#...",
  "8": ".###.#...##...#.###.#...##...#.###.",
  "9": ".###.#...##...#.####....#...#..##..",
  A: ".###.#...##...#######...##...##...#",
  B: "####.#...##...#####.#...##...#####.",
  C: ".###.#...##....#....#....#...#.###.",
  D: "###..#..#.#...##...##...##..#.###..",
  E: "######....#....####.#....#....#####",
  F: "######....#....####.#....#....#....",
  G: ".###.#...##....#.####...##...#.####",
  H: "#...##...##...#######...##...##...#",
  I: ".###...#....#....#....#....#...###.",
  J: "..###...#....#....#....#.#..#..##..",
  K: "#...##..#.#.#..##...#.#..#..#.#...#",
  L: "#....#....#....#....#....#....#####",
  M: "#...###.###.#.##.#.##...##...##...#",
  N: "#...##...###..##.#.##..###...##...#",
  O: ".###.#...##...##...##...##...#.###.",
  P: "####.#...##...#####.#....#....#....",
  Q: ".###.#...##...##...##.#.##..#..##.#",
  R: "####.#...##...#####.#.#..#..#.#...#",
  S: ".#####....#.....###.....#....#####.",
  T: "#####..#....#....#....#....#....#..",
  U: "#...##...##...##...##...##...#.###.",
  V: "#...##...##...##...##...#.#.#...#..",
  W: "#...##...##...##.#.##.#.##.#.#.#.#.",
  X: "#...##...#.#.#...#...#.#.#...##...#",
  Y: "#...##...#.#.#...#....#....#....#..",
  Z: "#####....#...#...#...#...#....#####",
  " ": "...................................",
  ".": "..........................##...##..",
  ",": "....................##....#...#....",
  "!": "..#....#....#....#....#.........#..",
  "?": ".###.#...#....#...#...#.........#..",
  "'": "..#....#...#.......................",
  "-": "................###................",
  ":": ".....##...##.........##...##.......",
  "&": ".##..#..#.#.#...#...#.#.##..#..##.#",
  "%": "##..###.#....#...#...#....#.###..##",
  "/": "....#...#....#...#...#....#...#....",
  "+": ".......#....#..#####..#....#.......",
};

const W = 480;
const H = 100;
const LABELS = ["DAYS", "HOURS", "MINUTES", "SECONDS"];

type Rgb = [number, number, number];
const hex = (h: string): Rgb => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const luminance = ([r, g, b]: Rgb) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/** Only what the pixel font can draw, upper case, up to 40 characters. */
export function countdownText(s: string) {
  return s
    .toUpperCase()
    .replace(/[^A-Z0-9 .,!?'\-:&%/+]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

/** Days (up to 999), hours, minutes and seconds in `seconds`. */
export function countdownParts(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  return { days: Math.min(999, Math.floor(s / 86400)), hours: Math.floor((s % 86400) / 3600), minutes: Math.floor((s % 3600) / 60), seconds: s % 60 };
}

class Canvas {
  buf = Buffer.alloc(W * H * 4, 255);
  rect(x: number, y: number, w: number, h: number, c: Rgb, corner = 0) {
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const cut = Math.min(j, h - 1 - j) < corner && Math.min(i, w - 1 - i) < corner - Math.min(j, h - 1 - j);
        if (!cut) this.px(x + i, y + j, c);
      }
  }
  px(x: number, y: number, c: Rgb) {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const o = (y * W + x) * 4;
    this.buf[o] = c[0];
    this.buf[o + 1] = c[1];
    this.buf[o + 2] = c[2];
    this.buf[o + 3] = 255;
  }
  /** Text centred on cx, top at y, each font pixel `scale` pixels. */
  text(s: string, cx: number, y: number, scale: number, c: Rgb) {
    const adv = 6 * scale;
    let x = Math.round(cx - (s.length * adv - scale) / 2);
    for (const ch of s) {
      const g = GLYPHS[ch] ?? GLYPHS[" "]!;
      for (let r = 0; r < 7; r++) for (let col = 0; col < 5; col++) if (g[r * 5 + col] === "#") this.rect(x + col * scale, y + r * scale, scale, scale, c);
      x += adv;
    }
  }
}

function frame(seconds: number, box: Rgb): Buffer {
  const cv = new Canvas();
  const digit: Rgb = luminance(box) > 0.6 ? [17, 17, 17] : [255, 255, 255];
  const p = countdownParts(seconds);
  const values = [p.days, p.hours, p.minutes, p.seconds];
  values.forEach((v, i) => {
    const x = 16 + i * 116;
    cv.rect(x, 4, 100, 64, box, 5);
    cv.text(String(v).padStart(2, "0"), x + 50, 4 + 15, 5, digit);
    cv.text(LABELS[i]!, x + 50, 76, 2, [107, 107, 118]);
  });
  return cv.buf;
}

function endedFrame(text: string, color: Rgb): Buffer {
  const cv = new Canvas();
  const ink: Rgb = luminance(color) > 0.6 ? [17, 17, 17] : color;
  const scale = text.length * 18 <= W - 24 ? 3 : 2;
  cv.text(text, W / 2, Math.round((H - 7 * scale) / 2), scale, ink);
  return cv.buf;
}

export type CountdownImage = { endsAt: number; color: string; endedText: string };

/** Reads the picture's link: `to` (Unix seconds), `c` (colour, 6 hex digits), `x` (ended message). */
export function parseCountdownQuery(q: URLSearchParams): CountdownImage | null {
  const to = Number(q.get("to"));
  if (!Number.isInteger(to) || to < 0 || to > 4102444800) return null;
  const c = q.get("c") ?? "";
  return { endsAt: to, color: /^[0-9a-f]{6}$/i.test(c) ? `#${c}` : "#4f46e5", endedText: countdownText(q.get("x") ?? "") || "THIS OFFER HAS ENDED" };
}

/** The GIF at `now` (ms): the next 60 seconds, played once, or the ended message. */
export async function countdownGif(img: CountdownImage, now = Date.now()): Promise<Buffer> {
  const left = img.endsAt - Math.floor(now / 1000);
  const color = hex(img.color);
  const raw = (b: Buffer) => sharp(b, { raw: { width: W, height: H, channels: 4 } });
  if (left <= 0) return raw(endedFrame(img.endedText, color)).gif({ colours: 8, dither: 0 }).toBuffer();
  const n = Math.min(60, left + 1);
  const frames = await Promise.all(Array.from({ length: n }, (_, i) => raw(frame(left - i, color)).png({ compressionLevel: 1 }).toBuffer()));
  return sharp(frames, { join: { animated: true } }).gif({ delay: Array(n).fill(1000), loop: 1, colours: 8, dither: 0, effort: 1 }).toBuffer();
}

export const COUNTDOWN_SIZE = { width: W, height: H };
