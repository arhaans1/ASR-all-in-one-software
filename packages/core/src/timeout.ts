/** Something outside took too long. Its name and words are what the senders' "couldn't reach" messages look for. */
export class OutboundTimeout extends Error {
  override name = "TimeoutError";
  constructor(ms: number) {
    super(`No answer within ${Math.round(ms / 1000)} seconds (timeout)`);
  }
}

/** The promise's result, or OutboundTimeout after `ms` (the work itself isn't stopped: pass a signal for that). */
export async function withTimeout<T>(work: Promise<T>, ms: number, onTimeout?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout?.();
      reject(new OutboundTimeout(ms));
    }, ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
