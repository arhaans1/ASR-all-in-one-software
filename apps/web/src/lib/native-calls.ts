/**
 * Calls that ring by themselves in the phone app (docs/MOBILE-APP.md "Calls"): CallKit on iPhones, ConnectionService on
 * Android. The app's `AsrCalls` plugin shows the ringing and says when the person answered or hung up there; the page
 * still carries the call (the call dock) and says how it's going. In a browser, and in app versions without the plugin,
 * everything here does nothing. Browser-only.
 */
import { nativeBridge, type NativeCallInfo, type NativeCallsPlugin } from "./native-bridge";

export function nativeCalls(): NativeCallsPlugin | null {
  return nativeBridge()?.plugins.AsrCalls ?? null;
}

/** How this app rings and, on an iPhone, its PushKit token. Null when it shows ordinary call notifications. */
export async function nativeCallInfo(): Promise<NativeCallInfo | null> {
  const info = await nativeCalls()?.info().catch(() => null);
  return info && info.version >= 1 ? info : null;
}

const quietly = (p: Promise<unknown> | undefined) => void p?.catch(() => undefined);

export const nativeCall = {
  /** The page took the call (`active`), its sound is up (`connected`), or it's over here. */
  update: (callId: string, state: "active" | "connected" | "ended") => quietly(nativeCalls()?.update({ callId, state })),
  /** A fresh page has no call: one the page before it carried is over. */
  idle: () => quietly(nativeCalls()?.idle()),
  setMuted: (callId: string, muted: boolean) => quietly(nativeCalls()?.setMuted({ callId, muted })),
  setSpeaker: (on: boolean) => quietly(nativeCalls()?.setSpeaker({ on })),
};

/** Listens to one of the plugin's events; the function returned stops it. */
export function onNativeCall<T>(event: "ringing" | "answered" | "ended" | "muted" | "audio" | "voipToken", cb: (data: T) => void): () => void {
  const handle = nativeCalls()?.addListener(event, cb as (data: never) => void);
  return () => quietly(Promise.resolve(handle).then((h) => h?.remove()));
}

/**
 * The microphone. A call answered on a locked phone runs in a page nobody sees, where the system can refuse it: then it
 * waits for the page to come on screen and asks again.
 */
export async function callMicrophone(constraints: MediaStreamConstraints): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia(constraints);
  } catch (error) {
    if (!nativeCalls() || document.visibilityState === "visible") throw error;
    await new Promise<void>((resolve) => {
      const look = () => {
        if (document.visibilityState !== "visible") return;
        document.removeEventListener("visibilitychange", look);
        resolve();
      };
      document.addEventListener("visibilitychange", look);
    });
    return navigator.mediaDevices.getUserMedia(constraints);
  }
}
