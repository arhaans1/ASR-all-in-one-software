/** A community's or group's banner across the top (docs/COMMUNITY.md "Banner"); nothing without one. */
export function CommunityBanner({ url, name }: { url: string | null | undefined; name: string }) {
  if (!url || !url.startsWith("https://")) return null;
  return (
    <div
      data-testid="community-banner"
      role="img"
      aria-label={`${name} banner`}
      className="aspect-[3/1] w-full overflow-hidden rounded-2xl bg-black/[0.04] bg-cover bg-center shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] sm:aspect-[4/1]"
      style={{ backgroundImage: `url(${JSON.stringify(url)})` }}
    />
  );
}
