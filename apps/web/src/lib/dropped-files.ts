import type { PickedFile } from "@/lib/upload-store";

/** Files from a file or folder input: a folder's files know their path ("Ads/June/a.mp4"). */
export const inputFiles = (list: FileList | null): PickedFile[] =>
  Array.from(list ?? []).map((file) => ({ file, folder: (file.webkitRelativePath ?? "").split("/").slice(0, -1).join("/") }));

/**
 * Files and folders dropped on the page, with everything inside the folders. Call it straight from the drop event: the
 * browser only hands out the dropped things while the event runs.
 */
export async function droppedFiles(data: DataTransfer): Promise<PickedFile[]> {
  const plain = Array.from(data.files);
  const entries = Array.from(data.items ?? [])
    .filter((i) => i.kind === "file")
    .map((i) => i.webkitGetAsEntry?.() ?? null);
  if (!entries.some((e) => e?.isDirectory)) return plain.map((file) => ({ file }));
  const out: PickedFile[] = [];
  const walk = async (entry: FileSystemEntry, folder: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File | null>((resolve) => (entry as FileSystemFileEntry).file(resolve, () => resolve(null)));
      if (file) out.push({ file, folder });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    // A reader gives at most 100 at a time, and an empty list once it's through.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve) => reader.readEntries(resolve, () => resolve([])));
      if (!batch.length) return;
      for (const e of batch) await walk(e, path);
    }
  };
  for (const e of entries) if (e) await walk(e, "");
  return out;
}
