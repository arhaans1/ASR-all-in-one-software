import { execFile, spawn } from "node:child_process";
import { rename, stat } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

/** A silent speaker of its own for one meeting (PulseAudio), so that calls going on at once never mix. */
export async function makeSink(name: string): Promise<{ name: string; remove: () => Promise<void> }> {
  const { stdout } = await run("pactl", ["load-module", "module-null-sink", `sink_name=${name}`, "rate=48000", "channels=2"], { timeout: 10_000 });
  const module = stdout.trim();
  return { name, remove: async () => void (await run("pactl", ["unload-module", module], { timeout: 10_000 }).catch(() => undefined)) };
}

/** ffmpeg's settings: mono speech, small, and written every few seconds so that a crash loses next to nothing. */
export function recordArgs(sink: string, file: string, format: "webm" | "mp3", kbps: number): string[] {
  const codec =
    format === "mp3"
      ? ["-ar", "24000", "-c:a", "libmp3lame", "-b:a", `${kbps}k`, "-f", "mp3"]
      : ["-ar", "48000", "-c:a", "libopus", "-b:a", `${kbps}k`, "-application", "voip", "-frame_duration", "60", "-cluster_time_limit", "5000", "-f", "webm"];
  return ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "pulse", "-i", `${sink}.monitor`, "-ac", "1", ...codec, "-flush_packets", "1", file];
}

export type Recorder = { stop: () => Promise<void>; ended: () => boolean };

export function startRecorder(sink: string, file: string, format: "webm" | "mp3", kbps: number): Recorder {
  const p = spawn("ffmpeg", recordArgs(sink, file, format, kbps), { stdio: ["ignore", "ignore", "pipe"] });
  let ended = false;
  let asked = false;
  let said = "";
  p.stderr.on("data", (d: Buffer) => (said = (said + d.toString()).slice(-500)));
  const closed = new Promise<void>((resolve) => {
    const end = (code: number | null) => {
      if (!ended && !asked && code) console.error(`[bot] ffmpeg stopped (${code}): ${said.trim()}`);
      ended = true;
      resolve();
    };
    p.on("close", end);
    p.on("error", (e) => (console.error(`[bot] ffmpeg: ${e.message}`), end(1)));
  });
  return {
    ended: () => ended,
    // SIGINT lets it write the file's end; if it hangs, the file is still good up to its last seconds.
    stop: async () => {
      if (ended) return;
      asked = true;
      p.kill("SIGINT");
      const t = setTimeout(() => p.kill("SIGKILL"), 15_000);
      await closed;
      clearTimeout(t);
    },
  };
}

/** Writes a file again with its length and index, which one cut short by a crash lacks. */
export async function mend(file: string): Promise<void> {
  const to = file.replace(/(\.\w+)$/, ".mended$1");
  const ok = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", file, "-c", "copy", to], { timeout: 120_000 }).then(() => true, () => false);
  if (ok) await rename(to, file);
}

/** How long it is, in milliseconds; 0 when there's nothing to play. */
export async function lengthOf(file: string): Promise<number> {
  if (!(await stat(file).then((s) => s.size, () => 0))) return 0;
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { timeout: 60_000 }).catch(() => ({ stdout: "" }));
  const s = Number(stdout.trim());
  return Number.isFinite(s) && s > 0 ? Math.round(s * 1000) : 0;
}
