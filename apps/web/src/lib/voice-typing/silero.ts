/**
 * Silero VAD (MIT, https://github.com/snakers4/silero-vad): how likely each 32 ms of a recording is speech. TinyASR has it
 * inside, but its WebAssembly doesn't say what it heard, so this runs the same model file (silero_vad.onnx, v6, its 16 kHz
 * half) again: magnitudes of a short Fourier transform, 4 convolutions, an LSTM cell and a sigmoid, as in TinyASR's src/vad.rs.
 */
/** Samples per answer. */
export const SILERO_CHUNK = 512;
const BEFORE = 64; // samples of the chunk before that the model hears again
const H = 128;
const BINS = 129;

export type Silero = {
  basis: Float32Array; // 258 x 256: real rows, then imaginary ones
  convs: { w: Float32Array; b: Float32Array; stride: number }[]; // w: out x in x 3
  ih: Float32Array; // 512 x 128
  hh: Float32Array;
  b: Float32Array;
  out: Float32Array;
  outB: number;
};

/** Every weight in an ONNX file by name, also those in its branches: just enough of protobuf for that. */
function weights(file: Uint8Array): Map<string, Uint8Array> {
  const found = new Map<string, Uint8Array>();
  const fields = function* (b: Uint8Array): Generator<[number, Uint8Array]> {
    let at = 0;
    const varint = () => {
      let [n, shift] = [0, 1];
      for (;;) {
        const c = b[at++];
        if (c === undefined) throw new Error("silero_vad.onnx: cut off");
        n += (c & 127) * shift;
        if (c < 128) return n;
        shift *= 128;
      }
    };
    while (at < b.length) {
      const key = varint();
      const [num, wire] = [Math.floor(key / 8), key & 7];
      if (wire === 0) varint();
      else if (wire === 1) at += 8;
      else if (wire === 5) at += 4;
      else if (wire === 2) {
        const n = varint();
        yield [num, b.subarray(at, (at += n))];
      } else throw new Error("silero_vad.onnx: not an ONNX file");
    }
  };
  const text = (b: Uint8Array) => new TextDecoder().decode(b);
  const tensor = (b: Uint8Array) => {
    let [name, raw] = ["", new Uint8Array()];
    for (const [n, v] of fields(b)) {
      if (n === 8) name = text(v);
      else if (n === 9) raw = v as Uint8Array<ArrayBuffer>;
    }
    return { name, raw };
  };
  const graph = (b: Uint8Array) => {
    for (const [n, v] of fields(b)) {
      if (n === 5) {
        const t = tensor(v);
        found.set(t.name, t.raw);
      }
      if (n !== 1) continue;
      // A node: a constant's value goes by the name of its output; "If" nodes hold graphs of their own.
      let output = "";
      let value: Uint8Array | null = null;
      for (const [m, w] of fields(v)) {
        if (m === 2) output ||= text(w);
        if (m !== 5) continue;
        for (const [a, u] of fields(w)) {
          if (a === 5) value = tensor(u).raw;
          else if (a === 6) graph(u);
        }
      }
      if (value) found.set(output, value);
    }
  };
  for (const [n, v] of fields(file)) if (n === 7) graph(v);
  return found;
}

export function loadSilero(file: Uint8Array): Silero {
  const all = weights(file);
  const w = (name: string, length: number) => {
    const raw = all.get(`16k/${name}`);
    if (raw?.length !== length * 4) throw new Error(`silero_vad.onnx: no ${name}`);
    return new Float32Array(new Uint8Array(raw).buffer);
  };
  const [bi, bh] = [w("decoder.rnn.bias_ih", 4 * H), w("decoder.rnn.bias_hh", 4 * H)];
  return {
    basis: w("stft.forward_basis_buffer", 258 * 256),
    convs: ([[BINS, 128, 1], [128, 64, 2], [64, 64, 2], [64, 128, 1]] as const).map(([from, to, stride], i) => ({
      w: w(`encoder.${i}.reparam_conv.weight`, to * from * 3),
      b: w(`encoder.${i}.reparam_conv.bias`, to),
      stride,
    })),
    ih: w("decoder.rnn.weight_ih", 4 * H * H),
    hh: w("decoder.rnn.weight_hh", 4 * H * H),
    b: bi.map((v, i) => v + bh[i]!),
    out: w("decoder.decoder.2.weight", H),
    outB: w("decoder.decoder.2.bias", 1)[0]!,
  };
}

/** One row of `m` (from `row`) times `n` values of `x` (from `at`). */
function dot(m: Float32Array, row: number, x: Float32Array, at: number, n: number): number {
  let a = 0;
  let b = 0;
  let c = 0;
  let d = 0;
  for (let i = 0; i < n; i += 4) {
    a += m[row + i]! * x[at + i]!;
    b += m[row + i + 1]! * x[at + i + 1]!;
    c += m[row + i + 2]! * x[at + i + 2]!;
    d += m[row + i + 3]! * x[at + i + 3]!;
  }
  return a + b + c + d;
}

const sigmoid = (v: number) => 1 / (1 + Math.exp(-v));

/** How likely each whole 32 ms of `sound` (one channel, 16 kHz) is speech, 0 to 1. */
export function speechOdds(m: Silero, sound: Float32Array): Float32Array {
  const odds = new Float32Array(Math.floor(sound.length / SILERO_CHUNK));
  const heard = new Float32Array(BEFORE + SILERO_CHUNK + 64);
  const [even, odd] = [new Float32Array(128), new Float32Array(128)];
  let [h, c] = [new Float32Array(H), new Float32Array(H)];
  for (let k = 0; k < odds.length; k++) {
    const at = k * SILERO_CHUNK;
    heard.fill(0, 0, BEFORE);
    if (k) heard.set(sound.subarray(at - BEFORE, at));
    heard.set(sound.subarray(at, at + SILERO_CHUNK), BEFORE);
    const end = BEFORE + SILERO_CHUNK;
    for (let i = 0; i < 64; i++) heard[end + i] = heard[end - 2 - i]!;
    // 4 moments of 129 frequencies
    let frames = 4;
    let size = BINS;
    let x = new Float32Array(frames * size);
    for (let t = 0; t < frames; t++) {
      // The basis is even (real) and odd (imaginary) around its middle, so each half is heard once.
      const mid = t * 128 + 128;
      for (let i = 1; i < 128; i++) {
        even[i] = heard[mid - 128 + i]! + heard[mid + 128 - i]!;
        odd[i] = heard[mid - 128 + i]! - heard[mid + 128 - i]!;
      }
      for (let f = 0; f < BINS; f++) {
        const re = dot(m.basis, f * 256, even, 0, 128) + m.basis[f * 256 + 128]! * heard[mid]!;
        const im = dot(m.basis, (BINS + f) * 256, odd, 0, 128);
        x[t * BINS + f] = Math.sqrt(re * re + im * im);
      }
    }
    for (const { w, b, stride } of m.convs) {
      const steps = Math.floor((frames - 1) / stride) + 1;
      // The 3 moments around each step, as the weights lie: 3 in a row for each input. A multiple of 4 long, for `dot`.
      const width = Math.ceil((size * 3) / 4) * 4;
      const near = new Float32Array(width);
      const y = new Float32Array(steps * b.length);
      for (let t = 0; t < steps; t++) {
        near.fill(0);
        for (let j = 0; j < 3; j++) {
          const from = t * stride + j - 1;
          if (from >= 0 && from < frames) for (let i = 0; i < size; i++) near[i * 3 + j] = x[from * size + i]!;
        }
        for (let o = 0; o < b.length; o++) {
          const row = o * size * 3;
          let v = b[o]! + dot(w, row, near, 0, width - 4);
          for (let i = width - 4; i < size * 3; i++) v += w[row + i]! * near[i]!;
          y[t * b.length + o] = v > 0 ? v : 0;
        }
      }
      [x, frames, size] = [y, steps, b.length];
    }
    const [nh, nc] = [new Float32Array(H), new Float32Array(H)];
    let z = m.outB;
    for (let j = 0; j < H; j++) {
      const g = (gate: number) => m.b[gate * H + j]! + dot(m.ih, (gate * H + j) * H, x, 0, H) + dot(m.hh, (gate * H + j) * H, h, 0, H);
      nc[j] = sigmoid(g(1)) * c[j]! + sigmoid(g(0)) * Math.tanh(g(2));
      nh[j] = sigmoid(g(3)) * Math.tanh(nc[j]!);
      if (nh[j]! > 0) z += nh[j]! * m.out[j]!;
    }
    [h, c] = [nh, nc];
    odds[k] = sigmoid(z);
  }
  return odds;
}
