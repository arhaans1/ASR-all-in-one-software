/**
 * "Import from Google Drive" (browser only). The person picks files in Google's own Picker and signs in
 * with Google for a short-lived token with the drive.file scope (only the files they pick, nothing else
 * in their Drive). Files are read here in the browser with that token; the server never sees it.
 * Off until NEXT_PUBLIC_GOOGLE_PICKER_API_KEY, NEXT_PUBLIC_GOOGLE_PICKER_CLIENT_ID and
 * NEXT_PUBLIC_GOOGLE_PICKER_APP_ID are set (docs/AI-GENERATORS.md "Import from Google Drive").
 */

export type DriveFile = { id: string; name: string; mimeType: string; sizeBytes?: number };

export function drivePickerConfig() {
  const apiKey = process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY;
  const clientId = process.env.NEXT_PUBLIC_GOOGLE_PICKER_CLIENT_ID;
  const appId = process.env.NEXT_PUBLIC_GOOGLE_PICKER_APP_ID;
  return apiKey && clientId && appId ? { apiKey, clientId, appId } : null;
}

export const DOC_MIME = {
  doc: "application/vnd.google-apps.document",
  slides: "application/vnd.google-apps.presentation",
  sheet: "application/vnd.google-apps.spreadsheet",
} as const;
export const DOC_PICK_MIMES = [DOC_MIME.doc, DOC_MIME.slides, DOC_MIME.sheet, "text/plain", "text/markdown", "text/csv"];
export const IMAGE_PICK_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const SCOPE = "https://www.googleapis.com/auth/drive.file";

/* Minimal shapes of Google's browser libraries (loaded from Google at click time). */
type TokenClient = { requestAccessToken: (o?: { prompt?: string }) => void };
type PickerDoc = { id: string; name: string; mimeType: string; sizeBytes?: number | string };
type GoogleLibs = {
  accounts: { oauth2: { initTokenClient: (c: { client_id: string; scope: string; callback: (r: { access_token?: string; error?: string }) => void; error_callback?: (e: { type?: string }) => void }) => TokenClient } };
  picker: {
    PickerBuilder: new () => {
      addView: (v: unknown) => unknown;
      enableFeature: (f: unknown) => unknown;
      setOAuthToken: (t: string) => unknown;
      setDeveloperKey: (k: string) => unknown;
      setAppId: (id: string) => unknown;
      setTitle: (t: string) => unknown;
      setCallback: (cb: (d: { action: string; docs?: PickerDoc[] }) => void) => unknown;
      build: () => { setVisible: (v: boolean) => void };
    };
    DocsView: new (viewId?: unknown) => { setMimeTypes: (m: string) => unknown; setIncludeFolders: (b: boolean) => unknown; setSelectFolderEnabled: (b: boolean) => unknown };
    ViewId: Record<string, unknown>;
    Feature: Record<string, unknown>;
    Action: Record<string, string>;
  };
};
declare global {
  interface Window {
    google?: GoogleLibs;
    gapi?: { load: (name: string, cb: () => void) => void };
  }
}

const loaded = new Map<string, Promise<void>>();
function loadScript(src: string): Promise<void> {
  if (!loaded.has(src)) {
    loaded.set(
      src,
      new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = src;
        s.async = true;
        s.onload = () => resolve();
        s.onerror = () => {
          loaded.delete(src);
          reject(new Error("Couldn't load Google's file picker. Check your connection and try again."));
        };
        document.head.appendChild(s);
      }),
    );
  }
  return loaded.get(src)!;
}

let cachedToken: { token: string; at: number } | null = null;

async function accessToken(clientId: string): Promise<string> {
  // Google's tokens last an hour; reuse one for 45 minutes.
  if (cachedToken && Date.now() - cachedToken.at < 45 * 60_000) return cachedToken.token;
  await loadScript("https://accounts.google.com/gsi/client");
  const google = window.google!;
  return new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (r) => {
        if (!r.access_token) return reject(new Error(r.error === "access_denied" ? "Google access wasn't allowed." : "Google sign-in didn't finish."));
        cachedToken = { token: r.access_token, at: Date.now() };
        resolve(r.access_token);
      },
      error_callback: (e) => reject(new Error(e.type === "popup_closed" ? "Google sign-in was closed." : "Google sign-in didn't finish.")),
    });
    client.requestAccessToken({ prompt: "" });
  });
}

/** Opens Google's Picker for documents or images. Resolves with the token and the picked files (empty if cancelled). */
export async function pickDriveFiles(kind: "docs" | "images"): Promise<{ token: string; files: DriveFile[] }> {
  const cfg = drivePickerConfig();
  if (!cfg) throw new Error("Google Drive import isn't set up yet.");
  const token = await accessToken(cfg.clientId);
  await loadScript("https://apis.google.com/js/api.js");
  await new Promise<void>((resolve) => window.gapi!.load("picker", () => resolve()));
  const { picker } = window.google!;
  return new Promise((resolve) => {
    const view = new picker.DocsView(picker.ViewId.DOCS);
    view.setMimeTypes((kind === "docs" ? DOC_PICK_MIMES : IMAGE_PICK_MIMES).join(","));
    view.setIncludeFolders(true);
    view.setSelectFolderEnabled(false);
    const b = new picker.PickerBuilder();
    b.addView(view);
    b.enableFeature(picker.Feature.MULTISELECT_ENABLED);
    b.setOAuthToken(token);
    b.setDeveloperKey(cfg.apiKey);
    b.setAppId(cfg.appId);
    b.setTitle(kind === "docs" ? "Pick documents to import" : "Pick images to import");
    b.setCallback((d) => {
      if (d.action === picker.Action.PICKED) {
        resolve({ token, files: (d.docs ?? []).map((x) => ({ id: x.id, name: x.name, mimeType: x.mimeType, sizeBytes: x.sizeBytes ? Number(x.sizeBytes) : undefined })) });
      } else if (d.action === picker.Action.CANCEL) resolve({ token, files: [] });
    });
    b.build().setVisible(true);
  });
}

const api = (id: string, query: string) => `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}${query}`;

async function get(url: string, token: string, f: typeof fetch): Promise<Response> {
  const res = await f(url, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) cachedToken = null;
  if (!res.ok) throw new Error(res.status === 403 || res.status === 404 ? "Google didn't let us open that file." : `Google Drive answered ${res.status}.`);
  return res;
}

/** A picked document as plain text: Docs and Slides as text, Sheets as CSV, text files as they are. */
export async function driveDocText(token: string, file: DriveFile, f: typeof fetch = fetch): Promise<string> {
  const exportAs = file.mimeType === DOC_MIME.sheet ? "text/csv" : file.mimeType === DOC_MIME.doc || file.mimeType === DOC_MIME.slides ? "text/plain" : null;
  if (exportAs) return (await get(api(file.id, `/export?mimeType=${encodeURIComponent(exportAs)}`), token, f)).text();
  if (file.mimeType.startsWith("text/")) return (await get(api(file.id, "?alt=media"), token, f)).text();
  throw new Error(`"${file.name}" isn't a Google Doc, Slides, Sheet or text file.`);
}

/** A picked image as a File, ready for the media library upload. */
export async function driveImageFile(token: string, file: DriveFile, f: typeof fetch = fetch): Promise<File> {
  if (!IMAGE_PICK_MIMES.includes(file.mimeType)) throw new Error(`"${file.name}" isn't a PNG, JPEG, WebP or GIF image.`);
  if (file.sizeBytes && file.sizeBytes > 10 * 1024 * 1024) throw new Error(`"${file.name}" is over 10 MB.`);
  const blob = await (await get(api(file.id, "?alt=media"), token, f)).blob();
  return new File([blob], file.name, { type: file.mimeType });
}
