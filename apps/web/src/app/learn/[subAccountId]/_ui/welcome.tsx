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
    <section data-testid="portal-welcome" aria-label="Welcome" className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
      {banner ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={banner} alt="" className="aspect-[14/5] w-full object-cover" />
      ) : null}
      {message ? (
        <p className="border-l-4 px-4 py-3 text-[15px] whitespace-pre-wrap text-black/80" style={{ borderColor: color }}>
          {message}
        </p>
      ) : null}
    </section>
  );
}
