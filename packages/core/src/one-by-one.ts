/**
 * Runs queries one after another inside a transaction and returns their results like Promise.all.
 * Statements inside one transaction share one connection, and sending them together (Promise.all)
 * was slower than one by one (TCP delayed acks behind the pooler); use separate transactions to run
 * work side by side.
 */
export async function oneByOne<T extends readonly (() => unknown)[]>(...steps: T): Promise<{ -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  const out: unknown[] = [];
  for (const step of steps) out.push(await step());
  return out as { -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> };
}
