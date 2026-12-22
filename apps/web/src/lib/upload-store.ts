"use client";

import type { UploadFinished, UploadStarted } from "@/lib/uploads";
import type { UploadTarget } from "@asr/core";
import { blockedFileReason, isJunkFile } from "@asr/core/file-types";
import { sendParts, type PartsApi } from "@/lib/parts-upload";

/**
 * Uploads that keep going while people use the CRM (docs/R2.md "Uploading"): one list for the whole tab, outside React,
 * so moving between pages doesn't stop it; the tray (components/uploads/upload-tray.tsx) shows it. Three files at a time,
 * each in 16 MB parts. What a big file has sent is kept in the browser's storage (its ticket and each part's ETag, under
 * the file's fingerprint), so after a dropped connection it carries on by itself, and after a closed or reloaded page
 * choosing the same file again carries on from the last part that arrived.
 */

export type UploadStatus = "waiting" | "uploading" | "offline" | "paused" | "finishing" | "done" | "error" | "skipped" | "choose";
export type UploadRow = {
  id: string;
  sub: string;
  kind: UploadTarget["kind"];
  name: string;
  /** The folder it's in, for a folder upload ("Ads/June"). */
  folder: string;
  size: number;
  sent: number;
  status: UploadStatus;
  error?: string;
};
export type UploadSummary = { rows: UploadRow[]; active: number; done: number; failed: number; size: number; sent: number; percent: number; secondsLeft: number | null; checking: boolean };
export type UploadOutcome = { ok: true; done: UploadFinished } | { ok: false; error: string };

type Job = UploadRow & {
  target: UploadTarget;
  mime: string;
  modified: number;
  file: File | null;
  /** Goes up by one on every pause, cancel or restart: work started before it stops. */
  run: number;
  xhrs: Set<XMLHttpRequest>;
  fingerprint: string | null;
  saved: Saved | null;
  retry?: ReturnType<typeof setTimeout>;
  release?: () => void;
  settle?: (o: UploadOutcome) => void;
};

const FILES_AT_ONCE = 3;
const PARTS_AT_ONCE = 3;
/** Nothing sent for this long: the connection is stuck, so the part is sent again. */
const STALL_MS = 60_000;
const RETRY_MS = 20_000;

let jobs: Job[] = [];
let me: string | null = null;
let checking = 0;
let serial = 0;
const listeners = new Set<() => void>();
const doneListeners = new Set<(sub: string, kind: UploadTarget["kind"], done: UploadFinished) => void>();

// ── What React reads ─────────────────────────────────────────────────────────────────────────────────────────────

const EMPTY: UploadSummary = { rows: [], active: 0, done: 0, failed: 0, size: 0, sent: 0, percent: 0, secondsLeft: null, checking: false };
let summary = EMPTY;
let ticking: ReturnType<typeof setTimeout> | null = null;
/** Bytes sent by the end of each moment, for the speed over the last 20 seconds. */
let moments: { at: number; bytes: number }[] = [];
let bytesSent = 0;

const isActive = (s: UploadStatus) => s === "waiting" || s === "uploading" || s === "finishing" || s === "offline";

function build(): UploadSummary {
  const counted = jobs.filter((j) => j.status !== "skipped" && j.status !== "error" && j.status !== "choose");
  const size = counted.reduce((n, j) => n + j.size, 0);
  const sent = counted.reduce((n, j) => n + (j.status === "done" ? j.size : j.sent), 0);
  const moving = jobs.filter((j) => j.status === "uploading" || j.status === "waiting" || j.status === "finishing");
  const left = moving.reduce((n, j) => n + j.size - j.sent, 0);
  return {
    rows: jobs.map(({ id, sub, kind, name, folder, size, sent, status, error }) => ({ id, sub, kind, name, folder, size, sent, status, error })),
    active: jobs.filter((j) => isActive(j.status)).length,
    done: jobs.filter((j) => j.status === "done").length,
    failed: jobs.filter((j) => j.status === "error").length,
    size,
    sent,
    percent: size ? Math.min(isAllDone() ? 100 : 99, Math.floor((sent / size) * 100)) : 0,
    secondsLeft: secondsLeft(left, moments, Date.now()),
    checking: checking > 0,
  };
}
const isAllDone = () => !jobs.some((j) => isActive(j.status) || j.status === "paused");

/** Seconds left at the speed of the last moments; null until there's enough to go on. */
export function secondsLeft(left: number, list: { at: number; bytes: number }[], now: number): number | null {
  const recent = list.filter((m) => now - m.at <= 20_000);
  const first = recent[0];
  const last = recent.at(-1);
  if (!left || !first || !last || last.at - first.at < 1500 || last.bytes <= first.bytes) return null;
  return Math.ceil(left / ((last.bytes - first.bytes) / ((now - first.at) / 1000)));
}

function changed(now = false) {
  if (now) {
    if (ticking) clearTimeout(ticking);
    ticking = null;
    publish();
  } else ticking ??= setTimeout(() => ((ticking = null), publish()), 250);
}
function publish() {
  const at = Date.now();
  moments = [...moments.filter((m) => at - m.at <= 20_000), { at, bytes: bytesSent }];
  summary = build();
  for (const l of listeners) l();
  // The speed drops to nothing when nothing moves: keep the time left honest while something is going up.
  if (jobs.some((j) => j.status === "uploading")) ticking ??= setTimeout(() => ((ticking = null), publish()), 1000);
}

export const subscribeUploads = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
export const uploadsNow = () => summary;
export const uploadsOnServer = () => EMPTY;
/** Called for every file that lands, wherever it was started. */
export const onUploaded = (l: (sub: string, kind: UploadTarget["kind"], done: UploadFinished) => void) => (doneListeners.add(l), () => void doneListeners.delete(l));

// ── The server ───────────────────────────────────────────────────────────────────────────────────────────────────

/** An answer that says what's wrong (don't try again by itself), rather than a connection that dropped. */
class Refused extends Error {}

async function call<T>(sub: string, input: Record<string, unknown>): Promise<T> {
  const res = await fetch(`/api/uploads/${sub}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input), signal: AbortSignal.timeout(300_000) });
  if (res.redirected) throw new Refused("You're signed out. Sign in again in another tab, then press Try again.");
  const body = (await res.json().catch(() => null)) as { ok?: true; data?: T; error?: string } | null;
  if (res.status >= 500 || !body) {
    if (res.status === 404 || res.status === 403) throw new Refused("You don't have access to this account any more.");
    throw new Error(`server ${res.status}`);
  }
  if (body.error) throw new Refused(body.error);
  return body.data as T;
}

function put(job: Job, url: string, headers: Record<string, string>, part: Blob, onLoaded: (bytes: number) => void): Promise<string | false> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    let stall: ReturnType<typeof setTimeout>;
    let last = 0;
    const alive = () => {
      clearTimeout(stall);
      stall = setTimeout(() => xhr.abort(), STALL_MS);
    };
    const end = (v: string | false) => {
      clearTimeout(stall);
      job.xhrs.delete(xhr);
      if (v === false) bytesSent -= last;
      resolve(v);
    };
    xhr.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      alive();
      bytesSent += e.loaded - last;
      last = e.loaded;
      onLoaded(e.loaded);
    };
    // The bytes are all sent; R2 may take a moment to answer.
    xhr.upload.onload = alive;
    xhr.onload = () => end(xhr.status >= 200 && xhr.status < 300 ? (xhr.getResponseHeader("etag") ?? "") : false);
    xhr.onerror = xhr.onabort = xhr.ontimeout = () => end(false);
    job.xhrs.add(xhr);
    alive();
    xhr.send(part);
  });
}

// ── What's kept across a reload ──────────────────────────────────────────────────────────────────────────────────

type Saved = {
  v: 1;
  me: string;
  sub: string;
  target: UploadTarget;
  name: string;
  folder: string;
  size: number;
  mime: string;
  modified: number;
  /** The file's own mark: name, size, date and a hash of its first and last 64 KB. */
  fingerprint: string;
  /** The server's signed ticket (it holds R2's upload id). */
  token: string;
  partSize: number;
  /** Parts that arrived: number and ETag. */
  parts: [number, string][];
  at: number;
};
const PREFIX = "asr-upload:v2:";
const KEEP_MS = 6 * 86_400_000;

export const savedKey = (sub: string, target: UploadTarget, fingerprint: string) => `${PREFIX}${sub}:${JSON.stringify(target)}:${fingerprint}`;
const keyOf = (j: Pick<Job, "sub" | "target">, fingerprint: string) => savedKey(j.sub, j.target, fingerprint);

function readSaved(key: string): Saved | null {
  try {
    const s = JSON.parse(localStorage.getItem(key) ?? "null") as Saved | null;
    if (!s || s.v !== 1 || typeof s.token !== "string" || !(s.partSize > 0) || !Array.isArray(s.parts)) return null;
    if (Date.now() - s.at > KEEP_MS) {
      localStorage.removeItem(key);
      return null;
    }
    return s.me === me ? s : null;
  } catch {
    return null;
  }
}
function save(job: Job) {
  if (!job.saved) return;
  try {
    localStorage.setItem(keyOf(job, job.saved.fingerprint), JSON.stringify(job.saved));
  } catch {
    // Private mode or a full store: it still uploads, it just can't carry on after a reload.
  }
}
function forget(job: Job) {
  if (!job.saved) return;
  try {
    localStorage.removeItem(keyOf(job, job.saved.fingerprint));
  } catch {
    // ignore
  }
  job.saved = null;
}

export async function fingerprintOf(file: File): Promise<string> {
  const edge = 64 * 1024;
  const bytes = new Uint8Array(await new Blob([file.slice(0, edge), file.slice(Math.max(0, file.size - edge))]).arrayBuffer());
  let hash = "";
  if (globalThis.crypto?.subtle) hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).slice(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${file.name}:${file.size}:${file.lastModified}:${hash}`;
}

/** Another tab sending the same file holds its lock, so this one doesn't offer (or start) it too. */
const hasLocks = () => typeof navigator !== "undefined" && !!navigator.locks;
function hold(job: Job, key: string): Promise<boolean> {
  if (!hasLocks() || job.release) return Promise.resolve(true);
  return new Promise((resolve) => {
    void navigator.locks
      .request(key, { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        return lock ? new Promise<void>((free) => (job.release = free)) : undefined;
      })
      .catch(() => resolve(true));
  });
}
function letGo(job: Job) {
  job.release?.();
  job.release = undefined;
}

let restored = "";
/** Who's signed in (the tray says so). Uploads they left unfinished show in the tray, waiting for the same file. */
export async function startUploads(userId: string) {
  if (me && me !== userId) {
    // Someone else signed in in this tab: nothing of the last person's goes on.
    for (const j of jobs) stop(j);
    jobs = [];
  }
  me = userId;
  if (restored === userId) return;
  restored = userId;
  window.addEventListener("online", backOnline);
  window.addEventListener("beforeunload", warn);
  const held = new Set(hasLocks() ? ((await navigator.locks.query().catch(() => null))?.held ?? []).map((l) => l.name) : []);
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(PREFIX) || held.has(key)) continue;
      const s = readSaved(key);
      if (!s || jobs.some((j) => j.saved && keyOf(j, j.saved.fingerprint) === key)) continue;
      jobs.push({ ...row(s.sub, s.target, s.name, s.folder, s.size), sent: arrivedBytes(s), status: "choose", mime: s.mime, modified: s.modified, file: null, fingerprint: s.fingerprint, saved: s });
    }
  } catch {
    // No storage: nothing to carry on.
  }
  if (jobs.length) changed(true);
}
const arrivedBytes = (s: Saved) => Math.min(s.size, s.parts.length * s.partSize);
const row = (sub: string, target: UploadTarget, name: string, folder: string, size: number) => ({ id: `u${++serial}`, sub, kind: target.kind, target, name, folder, size, sent: 0, status: "waiting" as UploadStatus, run: 0, xhrs: new Set<XMLHttpRequest>() });

function backOnline() {
  for (const j of jobs) if (j.status === "offline") begin(j);
}
function warn(e: BeforeUnloadEvent) {
  if (jobs.some((j) => j.status === "uploading" || j.status === "waiting" || j.status === "finishing")) e.preventDefault();
}

// ── Adding ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** A file someone chose, and its folder path for a folder upload ("Ads/June", "" at the top). */
export type PickedFile = { file: File; folder?: string };

/** Puts files in the list. Each `result` settles once: when the file is recorded, or for good when it can't be. */
export function addUploads(sub: string, picked: { file: File; target: UploadTarget; folder?: string }[]): { id: string; name: string; result: Promise<UploadOutcome> }[] {
  // A finished list starts afresh, so the totals are about what's going on now.
  if (!jobs.some((j) => isActive(j.status) || j.status === "paused" || j.status === "error")) jobs = jobs.filter((j) => j.status === "choose");
  const out = picked.map(({ file, target, folder = "" }) => {
    // The same file someone was asked to choose again: that row goes on.
    const waiting = jobs.find((j) => j.status === "choose" && j.sub === sub && j.name === file.name && j.size === file.size && j.modified === file.lastModified && JSON.stringify(j.target) === JSON.stringify(target));
    const job: Job = waiting ?? { ...row(sub, target, file.name, folder, file.size), mime: file.type, modified: file.lastModified, file, fingerprint: null, saved: null };
    job.file = file;
    const result = new Promise<UploadOutcome>((resolve) => (job.settle = resolve));
    if (!waiting) jobs.push(job);
    const blocked = blockedFileReason(file.name);
    if (blocked || !file.size) fail(job, blocked ?? "This file is empty.");
    else job.status = "waiting";
    return { id: job.id, name: file.name, result };
  });
  changed(true);
  next();
  return out;
}

/** Files (and folders with what's in them) for the Library: makes the same folders there and leaves out what's already there. */
export async function addLibraryFiles(sub: string, parentId: string | null, picked: PickedFile[]): Promise<{ added: number; skipped: number }> {
  const files = picked.filter((p) => !isJunkFile(p.file.name));
  const paths = folderPaths(files.map((p) => p.folder ?? ""));
  if (!paths.length) {
    addUploads(sub, files.map(({ file }) => ({ file, target: { kind: "library", folderId: parentId, category: null } })));
    return { added: files.length, skipped: picked.length - files.length };
  }
  checking++;
  changed(true);
  try {
    const ids = await call<Record<string, string>>(sub, { op: "folders", parentId, paths });
    const at = (p: PickedFile) => (p.folder ? (ids[p.folder] ?? parentId) : parentId);
    let added = 0;
    for (let i = 0; i < files.length; i += 200) {
      const batch = files.slice(i, i + 200);
      const have = await call<boolean[]>(sub, { op: "have", files: batch.map((p) => ({ folderId: at(p), name: p.file.name, size: p.file.size })) });
      const fresh = batch.filter((_, n) => !have[n]);
      added += fresh.length;
      addUploads(sub, fresh.map((p) => ({ file: p.file, folder: p.folder, target: { kind: "library", folderId: at(p), category: null } })));
    }
    return { added, skipped: picked.length - added };
  } finally {
    checking--;
    changed(true);
  }
}

/** Every folder on the way to these ("a/b/c" → a, a/b, a/b/c), once each. */
export function folderPaths(paths: string[]): string[] {
  const all = new Set<string>();
  for (const p of paths) {
    const parts = p.split("/").filter(Boolean);
    for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join("/"));
  }
  return [...all];
}

// ── Going up ─────────────────────────────────────────────────────────────────────────────────────────────────────

function next() {
  let room = FILES_AT_ONCE - jobs.filter((j) => j.status === "uploading" || j.status === "finishing").length;
  for (const j of jobs) {
    if (room <= 0) return;
    if (j.status !== "waiting" || !j.file) continue;
    room--;
    j.status = "uploading";
    void go(j, ++j.run);
  }
}
function begin(job: Job) {
  clearTimeout(job.retry);
  job.error = undefined;
  job.status = "waiting";
  changed(true);
  next();
}
function fail(job: Job, error: string) {
  job.status = "error";
  job.error = error;
  letGo(job);
  job.settle?.({ ok: false, error });
  job.settle = undefined;
}

async function go(job: Job, run: number) {
  const mine = () => job.run === run;
  const file = job.file!;
  try {
    let urls: Record<number, string> | undefined;
    let start: UploadStarted | null = null;
    // Only a file of several parts is worth remembering across a reload.
    const fingerprint = (job.fingerprint ??= await fingerprintOf(file).catch(() => {
      throw new Refused("This file can't be read. It may have been moved, renamed or changed since you chose it: choose it again.");
    }));
    if (!mine()) return;
    const key = keyOf(job, fingerprint);
    job.saved ??= readSaved(key);
    if (!(await hold(job, key))) throw new Refused("This file is already uploading in another tab.");
    if (!mine()) return;
    const resuming = !!job.saved;
    if (!job.saved) {
      start = await call<UploadStarted>(job.sub, { op: "start", target: job.target, file: { name: file.name, mime: file.type, size: file.size } });
      if (!mine()) return void call(job.sub, { op: "cancel", kind: job.kind, token: start.token }).catch(() => undefined);
      if (start.mode === "parts") {
        urls = start.urls;
        job.saved = { v: 1, me: me ?? "", sub: job.sub, target: job.target, name: file.name, folder: job.folder, size: file.size, mime: file.type, modified: file.lastModified, fingerprint, token: start.token, partSize: start.partSize, parts: [], at: Date.now() };
        if (file.size > start.partSize) save(job);
      }
    }
    const token = job.saved?.token ?? start!.token;
    if (job.saved) {
      const saved = job.saved;
      const parts = (partNumbers: number[]) => call<{ urls: Record<number, string>; done: { partNumber: number; size: number; etag: string }[] | null }>(job.sub, { op: "parts", kind: job.kind, token, partNumbers });
      let refused: Refused | null = null;
      const orRefused = async <T,>(p: Promise<T>) => {
        try {
          return await p;
        } catch (e) {
          if (e instanceof Refused) refused = e;
          throw e;
        }
      };
      const api: PartsApi = {
        urls: async (n) => (await orRefused(parts(n))).urls,
        done: async () => (await parts([])).done,
        put: (url, part, onLoaded) => put(job, url, {}, part, onLoaded),
        wait: (ms) => new Promise((r) => setTimeout(r, ms)),
      };
      const sent = await sendParts(file, saved.partSize, api, {
        resume: resuming,
        remembered: new Map(saved.parts),
        urls,
        concurrency: PARTS_AT_ONCE,
        stopped: () => !mine() || !!refused,
        onProgress: (_, bytes) => {
          if (!mine()) return;
          job.sent = bytes;
          changed();
        },
        onPart: (n, etag) => {
          if (!mine() || job.saved !== saved) return;
          saved.parts = [...saved.parts.filter(([m]) => m !== n), [n, etag]];
          if (file.size > saved.partSize) save(job);
        },
      });
      if (!mine()) return;
      if (refused) throw refused;
      if (sent === "gone") {
        // Dropped by storage after a week: start again from the beginning.
        forget(job);
        return begin(job);
      }
      if (sent !== "ok") {
        // A file that changed or went away on the computer looks like a dropped connection.
        await file.slice(0, 1).arrayBuffer().catch(() => {
          throw new Refused("This file can't be read. It may have been moved, renamed or changed since you chose it: choose it again.");
        });
        throw new Error("connection");
      }
    } else if (start?.mode === "put") {
      const ok = await put(job, start.url, start.headers, file, (bytes) => {
        if (!mine()) return;
        job.sent = Math.min(bytes, job.size);
        changed();
      });
      if (!mine()) return;
      if (ok === false) throw new Error("connection");
    }
    job.sent = job.size;
    job.status = "finishing";
    changed(true);
    const done = await call<UploadFinished>(job.sub, { op: "finish", kind: job.kind, token });
    if (!mine()) return;
    forget(job);
    letGo(job);
    job.file = null;
    job.status = "done";
    job.settle?.({ ok: true, done });
    job.settle = undefined;
    for (const l of doneListeners) l(job.sub, job.kind, done);
  } catch (error) {
    if (!mine()) return;
    if (error instanceof Refused) {
      // Refused for good (the wrong kind, no room, no access): the server removed it, so trying again starts afresh.
      if (!/send the rest/.test(error.message) && (job.status === "finishing" || /valid any more|expired/.test(error.message))) forget(job);
      fail(job, error.message);
    } else {
      job.status = "offline";
      letGo(job);
      job.retry = setTimeout(() => job.status === "offline" && begin(job), RETRY_MS);
    }
  } finally {
    if (mine()) {
      changed(true);
      next();
    }
  }
}

function stop(job: Job) {
  job.run++;
  clearTimeout(job.retry);
  for (const x of [...job.xhrs]) x.abort();
  letGo(job);
}

// ── The tray's buttons ───────────────────────────────────────────────────────────────────────────────────────────

const find = (id: string) => jobs.find((j) => j.id === id);

export function pauseUpload(id: string) {
  const j = find(id);
  if (!j || !(j.status === "uploading" || j.status === "waiting" || j.status === "offline")) return;
  stop(j);
  j.status = "paused";
  changed(true);
  next();
}
export function resumeUpload(id: string) {
  const j = find(id);
  if (j?.file && (j.status === "paused" || j.status === "error" || j.status === "offline")) begin(j);
}
/** Stops a file and removes what it sent. */
export function cancelUploadRow(id: string) {
  const j = find(id);
  if (!j) return;
  stop(j);
  const token = j.status !== "done" ? j.saved?.token : null;
  if (token) void call(j.sub, { op: "cancel", kind: j.kind, token }).catch(() => undefined);
  forget(j);
  j.settle?.({ ok: false, error: "Cancelled." });
  jobs = jobs.filter((x) => x !== j);
  changed(true);
  next();
}
export function pauseAll() {
  for (const j of jobs) if (j.status === "uploading" || j.status === "waiting" || j.status === "offline") {
    stop(j);
    j.status = "paused";
  }
  changed(true);
}
export function resumeAll() {
  for (const j of jobs) if (j.status === "paused" && j.file) j.status = "waiting";
  changed(true);
  next();
}
/** Clears the finished and failed ones out of the tray. */
export function clearUploads() {
  jobs = jobs.filter((j) => isActive(j.status) || j.status === "paused" || j.status === "choose");
  changed(true);
}
/** Files chosen again for uploads a reload stopped. Returns the names that aren't one of them. */
export async function chooseAgain(files: File[]): Promise<string[]> {
  const others: string[] = [];
  for (const file of files) {
    const mark = await fingerprintOf(file).catch(() => null);
    const job = jobs.find((j) => j.status === "choose" && j.saved && j.saved.fingerprint === mark);
    if (!job) {
      others.push(file.name);
      continue;
    }
    job.file = file;
    begin(job);
  }
  return others;
}
