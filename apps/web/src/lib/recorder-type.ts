/** The kind of recording this browser makes, or "" when it can't record (voice notes and voice typing). */
export function recorderType(types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]): string {
  if (typeof MediaRecorder === "undefined") return "";
  return types.find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
}
