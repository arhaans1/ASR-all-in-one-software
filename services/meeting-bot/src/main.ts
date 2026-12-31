/** The meeting notetaker's server (docs/NOTETAKER.md). Settings: deploy/meeting-bot/README.md. */
import { appApi } from "./api";
import { openCall } from "./browser";
import { googleAccount } from "./google";
import { readSettings } from "./settings";
import { startWorker } from "./worker";

const { settings: s, missing } = readSettings();
if (!s) {
  console.error(`[bot] missing setting: ${missing}`);
  process.exit(1);
}
const google = googleAccount({ file: s.googleState, dataDir: s.dataDir, name: s.googleName, path: s.chromium, log: (m) => console.log(`[bot] ${m}`) });

const worker = startWorker(s, appApi(s), (job, file, save) =>
  openCall({
    url: job.url,
    name: job.botName,
    file,
    sink: `meet_${job.id.replace(/-/g, "")}`,
    format: s.format,
    kbps: s.kbps,
    notice: s.chatNotice ? `${job.botName} is recording and transcribing this meeting.` : null,
    google,
    chromium: s.chromium,
    save,
  }),
);
console.log(`[bot] ready: up to ${s.capacity} meetings at once, for ${s.api}`);

// Says whose sign-in it has, and keeps it alive on days without meetings.
void google.check();
setInterval(() => void google.check(), 12 * 3600_000).unref();

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  console.log("[bot] shutting down: handing in what was recorded");
  // Docker waits two minutes; what isn't handed in by then is still on the volume and goes after the restart.
  setTimeout(() => process.exit(0), 110_000).unref();
  void worker.stop().finally(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
