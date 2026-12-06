/** Lesson attachments that are pictures (shown in the lesson instead of as a download). Browser-safe. */
export function isImageUrl(url: string): boolean {
  try {
    return /\.(png|jpe?g|gif|webp|avif)$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}
