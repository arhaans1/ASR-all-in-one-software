/** The Google Drive import worker (docs/DRIVE-IMPORT.md). Settings: deploy/drive-worker/README.md. */
import { missingSettings, startDriveWorker } from "./worker";

const missing = missingSettings();
if (missing) {
  console.error(`[drive] missing settings: ${missing}`);
  process.exit(1);
}
const stopWorker = startDriveWorker();
console.log("[drive] waiting for imports");

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  console.log("[drive] shutting down");
  // Docker waits 20 seconds; whatever is on its way is sent again by the next worker.
  setTimeout(() => process.exit(0), 15_000).unref();
  void stopWorker().finally(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
