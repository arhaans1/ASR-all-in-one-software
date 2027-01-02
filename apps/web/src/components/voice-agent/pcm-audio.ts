"use client";

/** Plain PCM sound for providers that talk over a WebSocket: the microphone out as 16-bit samples, the agent's voice in. */

const WORKLET = `
class PcmTap extends AudioWorkletProcessor {
  constructor(o) { super(); this.step = sampleRate / o.processorOptions.rate; this.size = Math.round(o.processorOptions.rate / 20); this.out = new Int16Array(this.size); this.n = 0; this.sum = 0; this.count = 0; this.left = this.step; }
  process(inputs) {
    const ch = inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.count++; this.left -= 1;
      if (this.left > 0) continue;
      this.left += this.step;
      const v = Math.max(-1, Math.min(1, this.sum / this.count));
      this.sum = 0; this.count = 0;
      this.out[this.n++] = v < 0 ? v * 32768 : v * 32767;
      if (this.n === this.size) { const b = this.out.slice().buffer; this.port.postMessage(b, [b]); this.n = 0; }
    }
    return true;
  }
}
registerProcessor("pcm-tap", PcmTap);`;

export const toBase64 = (buffer: ArrayBuffer) => {
  const bytes = new Uint8Array(buffer);
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
};

/** The microphone as 16-bit samples at `rate`, twenty times a second, until the returned function is called. */
export async function tapMicrophone(ctx: AudioContext, mic: MediaStream, rate: number, onChunk: (samples: ArrayBuffer) => void): Promise<() => void> {
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
  try {
    // Registering the same name again in the shared context throws: it's there already.
    await ctx.audioWorklet.addModule(url).catch((e: unknown) => {
      if (!(e instanceof DOMException && e.name === "NotSupportedError")) throw e;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
  const source = ctx.createMediaStreamSource(mic);
  const tap = new AudioWorkletNode(ctx, "pcm-tap", { numberOfOutputs: 0, processorOptions: { rate } });
  tap.port.onmessage = (e: MessageEvent<ArrayBuffer>) => onChunk(e.data);
  source.connect(tap);
  return () => {
    source.disconnect();
    tap.port.close();
    tap.disconnect();
  };
}

/** The agent's voice, played in the order it arrives; `stream` is the same sound for the recording. */
export class PcmPlayer {
  readonly stream: MediaStream;
  private readonly out: MediaStreamAudioDestinationNode;
  private readonly playing = new Set<AudioBufferSourceNode>();
  private next = 0;
  constructor(private readonly ctx: AudioContext, public rate: number) {
    this.out = ctx.createMediaStreamDestination();
    this.stream = this.out.stream;
  }
  /** When sound pushed now would be heard, on the audio clock. */
  get nextAt() {
    return Math.max(this.next, this.ctx.currentTime);
  }
  get speaking() {
    return this.next > this.ctx.currentTime + 0.05;
  }
  push(base64: string) {
    const raw = atob(base64);
    const samples = new Float32Array(raw.length >> 1);
    for (let i = 0; i < samples.length; i++) {
      const v = raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8);
      samples[i] = (v > 32767 ? v - 65536 : v) / 32768;
    }
    if (!samples.length) return;
    const buffer = this.ctx.createBuffer(1, samples.length, this.rate);
    buffer.copyToChannel(samples, 0);
    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(this.out);
    // A little room, so uneven arrival doesn't break words.
    this.next = Math.max(this.next, this.ctx.currentTime + 0.08);
    node.start(this.next);
    this.next += buffer.duration;
    this.playing.add(node);
    node.onended = () => this.playing.delete(node);
  }
  /** They started talking over it: what's left isn't said. */
  flush() {
    for (const n of this.playing) n.stop();
    this.playing.clear();
    this.next = 0;
  }
}
