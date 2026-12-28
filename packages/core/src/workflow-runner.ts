import type { UserTx } from "@asr/db";
import { smtpTransport, type SmtpSettings, type TransportFactory } from "./messaging-providers";
import { OutboundTimeout, withTimeout } from "./timeout";

/**
 * What lets the automations runner (runDueWorkflows in automations.ts) work on several runs at once safely: how many at
 * a time, how many database connections, and how long anything outside may take (docs/ARCHITECTURE.md "Runner").
 */

export type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** Runs worked on at the same time. WORKFLOW_CONCURRENCY (1–10) changes it without a deploy of new code; 1 is one by one. */
export const DEFAULT_WORKFLOW_CONCURRENCY = 8;

export function workflowConcurrency(env: string | undefined = process.env.WORKFLOW_CONCURRENCY): number {
  const n = Number.parseInt(env ?? "", 10);
  return Number.isFinite(n) && n >= 1 && n <= 10 ? n : DEFAULT_WORKFLOW_CONCURRENCY;
}

/** The longest each kind of outside call may take (milliseconds). */
export const WORKFLOW_TIMEOUTS = {
  /** "Webhook" and "Custom webhook": looking the address up, connecting and reading the answer, all together. */
  webhook: 10_000,
  /** One call to an email, WhatsApp, Meta or calendar service. */
  send: 20_000,
  /** "Ask AI". */
  ai: 30_000,
};

/** After this long, a run with more steps gives its place to others and goes on in the next batch. */
export const RUN_BUDGET_MS = 15_000;

const hostOf = (input: Parameters<typeof fetch>[0]) => {
  try {
    return new URL(input instanceof Request ? input.url : String(input)).host;
  } catch {
    return "";
  }
};

/**
 * `fetch` for one step, where every call is over within `ms`, its body included. Once a host didn't answer in time, the
 * step's further calls to it fail at once: a step with many recipients can't wait for each, and a WhatsApp (QR) message
 * that may have gone out isn't sent again from the default number.
 */
export function timedFetch(base: typeof fetch | undefined, ms: number): typeof fetch {
  const silent = new Set<string>();
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const host = hostOf(input);
    if (silent.has(host)) throw new OutboundTimeout(ms);
    const controller = new AbortController();
    const until = Date.now() + ms;
    const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    const res = await withTimeout((base ?? fetch)(input, { ...init, signal }), ms, () => {
      silent.add(host);
      controller.abort(new OutboundTimeout(ms));
    });
    // The answer has begun; what's left of the time is for its body.
    setTimeout(() => controller.abort(new OutboundTimeout(ms)), Math.max(0, until - Date.now())).unref?.();
    return res;
  }) as typeof fetch;
}

/** SMTP with a limit on the whole send (nodemailer's own covers only connecting and the greeting). */
export function timedTransport(base: TransportFactory | undefined, ms: number): TransportFactory {
  return (settings: SmtpSettings, password: string) => {
    const t = (base ?? smtpTransport)(settings, password);
    return { verify: () => t.verify(), sendMail: (m) => withTimeout(t.sendMail(m), ms) };
  };
}

/** At most `max` holders per key at a time, first come first served. `acquire` resolves to the release function. */
export function keyedLimit() {
  const lanes = new Map<string, { busy: number; waiting: (() => void)[] }>();
  return {
    async acquire(key: string, max: number): Promise<() => void> {
      let lane = lanes.get(key);
      if (!lane) lanes.set(key, (lane = { busy: 0, waiting: [] }));
      if (lane.busy >= max) await new Promise<void>((go) => lane.waiting.push(go)); // the one leaving hands its place on
      else lane.busy += 1;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const next = lane.waiting.shift();
        if (next) next();
        else if (--lane.busy === 0) lanes.delete(key);
      };
    },
  };
}

/**
 * The same runner with at most `max` transactions open at once; the rest wait here, not at the pooler. The app's pool is
 * small (poolMax) and also serves pages, so the automations never take all of it. Transactions must not be nested.
 */
export function limitTransactions(run: Runner, max: number): Runner {
  const gate = keyedLimit();
  return async (fn) => {
    const release = await gate.acquire("db", max);
    try {
      return await run(fn);
    } finally {
      release();
    }
  };
}

/**
 * A stand-in for a transaction where each statement is a short transaction of its own, for code that asks the database,
 * then calls an outside service, then writes down what happened (deliverMessage, pushAppointment): no connection is held
 * while a mail server or WhatsApp answers. `transaction` (a savepoint there) is a transaction of its own.
 */
export function statementByStatement(run: Runner): UserTx {
  return {
    execute: (query: Parameters<UserTx["execute"]>[0]) => run((tx) => tx.execute(query)),
    transaction: <T>(fn: (tx: UserTx) => Promise<T>) => run(fn),
  } as unknown as UserTx;
}

/** Works through the groups, `size` at a time; the items of one group go one after another, in order. `work` must not throw. */
export async function inParallel<T>(groups: T[][], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < groups.length) for (const item of groups[next++]!) await work(item);
  };
  await Promise.all(Array.from({ length: Math.min(size, groups.length) }, worker));
}
