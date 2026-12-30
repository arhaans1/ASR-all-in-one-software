/**
 * A stand-in for TinyASR's WebAssembly (apps/web/src/lib/voice-typing/voice-worker.ts): the same functions, but whatever it
 * hears, it answers `words`, as the Hindi pack does with a noise. The app's own worker then runs for real around it.
 */
export function chattyRecogniser(words: string[]): Uint8Array {
  const json = [...new TextEncoder().encode(`${JSON.stringify(words.map((text) => ({ text })))}\0`)];
  const uint = (n: number): number[] => (n < 128 ? [n] : [(n & 127) | 128, ...uint(n >>> 7)]);
  const list = (items: number[][]) => [...uint(items.length), ...items.flat()];
  const section = (id: number, body: number[]) => [id, ...uint(body.length), ...body];
  const name = (s: string) => [...uint(s.length), ...new TextEncoder().encode(s)];
  const [I32, F32, END] = [0x7f, 0x7d, 0x0b];
  const one = [0x41, 1];
  // Globals: 0 is where free memory starts, 1 is whether there's an answer to give.
  const functions: [string, number, number[], number[]][] = [
    // Gives out memory in steps of 16 bytes, and never takes it back.
    ["tinyasr_alloc", 1, [I32], [0x23, 0, 0x23, 0, 0x20, 0, 0x41, 15, 0x6a, 0x41, 0x70, 0x71, 0x6a, 0x24, 0]],
    ["tinyasr_dealloc", 2, [], []],
    ["tinyasr_load", 6, [I32], one],
    ["tinyasr_free", 1, [], []],
    ["tinyasr_file_new", 5, [I32], one],
    ["tinyasr_file_push", 3, [], []],
    ["tinyasr_file_finish", 1, [], [...one, 0x24, 1]],
    // 16 (where the answer is) once, then 0.
    ["tinyasr_file_next", 1, [I32], [0x23, 1, 0x41, 4, 0x74, 0x41, 0, 0x24, 1]],
    ["tinyasr_file_position", 1, [F32], [0x43, 0, 0, 0, 0]],
    ["tinyasr_file_free", 1, [], []],
  ];
  return new Uint8Array([
    ...[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    ...section(1, list(functions.map(([, takes, gives]) => [0x60, ...list(Array<number[]>(takes).fill([I32])), ...list(gives.map((g) => [g]))]))),
    ...section(3, list(functions.map((_, i) => uint(i)))),
    ...section(5, list([[0, ...uint(1600)]])), // 100 MB
    ...section(6, list([[I32, 1, 0x41, ...[0x80, 0x80, 4], END], [I32, 1, 0x41, 0, END]])), // from 65536 on
    ...section(7, list([[...name("memory"), 2, 0], ...functions.map(([n], i) => [...name(n), 0, ...uint(i)])])),
    ...section(10, list(functions.map(([, , , code]) => [...uint(code.length + 2), 0, ...code, END]))),
    ...section(11, list([[0, 0x41, 16, END, ...uint(json.length), ...json]])),
  ]);
}
