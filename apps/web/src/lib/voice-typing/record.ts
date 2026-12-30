import { recorderType } from "../recorder-type";
import { VOICE_SAMPLE_RATE } from "./protocol";

/** A recording under way. `stop` gives its sound (null when there's none); `drop` throws it away. Both free the microphone. */
export type Recording = { stop: () => Promise<Blob | null>; drop: () => void };

/**
 * Starts recording. Throws the browser's own error when the microphone is refused, missing or busy. `onEnded`: the
 * microphone went away by itself (unplugged, or a phone call took it).
 */
export async function startRecording(onEnded: () => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const free = () => stream.getTracks().forEach((t) => t.stop());
  try {
    // Safari (and the iPhone app) reads back its own MP4 more reliably than its newer WebM.
    const type = recorderType("GestureEvent" in window ? ["audio/mp4", "audio/webm;codecs=opus"] : undefined);
    const rec = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 64_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => void (e.data.size && chunks.push(e.data));
    const stopped = new Promise<void>((resolve) => {
      rec.onstop = () => resolve();
    });
    stream.getAudioTracks()[0]?.addEventListener("ended", onEnded);
    rec.start(1000);
    const end = () => rec.state !== "inactive" && rec.stop();
    return {
      async stop() {
        end();
        await stopped;
        free();
        return chunks.length ? new Blob(chunks, { type: rec.mimeType || type }) : null;
      },
      drop() {
        end();
        free();
      },
    };
  } catch (e) {
    free();
    throw e;
  }
}

/** The recording as TinyASR hears it: one channel at 16 kHz (the browser decodes and resamples). */
export async function soundOf(blob: Blob): Promise<Float32Array<ArrayBuffer>> {
  const audio = await new OfflineAudioContext(1, 1, VOICE_SAMPLE_RATE).decodeAudioData(await blob.arrayBuffer());
  const out = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const channel = audio.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i]! += channel[i]! / audio.numberOfChannels;
  }
  return out;
}
