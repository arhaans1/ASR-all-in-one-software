import type { StudentHome } from "@asr/core";

/**
 * The top of the Community tab (Branding → Welcome banner and Welcome message, docs/COURSES.md "Portal branding").
 * Nothing when neither is set. {first_name} in the message becomes the member's first name.
 */
export function WelcomeCard({ branding, name, color }: { branding: StudentHome["branding"]; name: string | null; color: string }) {
  const banner = branding?.welcomeBannerUrl;
  const message = branding?.welcomeMessage?.replace(/\{\s*first_name\s*\}/gi, name?.trim() || "there");
  if (!banner && !message) return null;
  return (
    <section data-testid="portal-welcome" aria-label="Welcome" className="overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
      {banner ? (
        // Shown whole, at its own shape (any size works; 1680×600 fills the width without much height). Cropping it to a
        // fixed shape cut off text near the edges of other images.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={banner} alt="" data-testid="portal-welcome-banner" className="block h-auto max-h-[36rem] w-full bg-black/[0.03] object-contain" />
      ) : null}
      {message ? (
        <div className="flex gap-3 p-4 sm:p-5">
          <span aria-hidden="true" className="mt-1 w-1 shrink-0 self-stretch rounded-full" style={{ backgroundColor: color }} />
          <p className="min-w-0 text-[15px] leading-relaxed whitespace-pre-wrap text-[var(--text-soft)]">{message}</p>
        </div>
      ) : null}
    </section>
  );
}
