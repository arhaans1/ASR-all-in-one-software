import type { Metadata, Viewport } from "next";
import { isSampleMember, PREVIEW_NEW_MEMBER } from "@asr/core";
import { effectiveTheme, isDarkTheme, portalFontHrefs, portalPageCss, themeCssVars } from "@asr/core/portal-theme";
import type { CSSProperties, ReactNode } from "react";
import { previewStudent } from "@/lib/learn";
import { brandFor } from "./_ui/load";
import { exitPreviewAction } from "./actions";
import { portalBase } from "@/lib/portal-base";

// Phones: the portal draws under the notch and home bar, and pads itself with the safe-area insets (shell.tsx).
export const viewport: Viewport = { viewportFit: "cover" };

/**
 * The student portal installs as its own app that opens on this client's course page. Its tab and icon are the
 * business's own (name and logo, signed in or not), never the platform's: the portal is often on the client's own
 * domain (docs/COURSES.md "Portal branding").
 */
export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string }> }): Promise<Metadata> {
  const { subAccountId } = await params;
  const brand = await brandFor(subAccountId);
  const name = brand?.businessName ?? null;
  // The square app icon first (Branding), else the logo.
  const icon = brand?.iconUrl ?? brand?.logoUrl ?? null;
  const description = brand?.tagline ?? undefined;
  return {
    title: name ? { default: name, template: `%s · ${name}` } : { default: "Courses", template: "%s" },
    description,
    manifest: `${await portalBase(subAccountId)}/app.webmanifest`,
    icons: icon ? { icon, apple: icon } : { icon: "/learn-192.png", apple: "/learn-apple-touch-icon.png" },
    appleWebApp: { capable: true, title: name ?? "Courses", statusBarStyle: "default" },
    // Link previews: the business's own name and image, never the platform's.
    openGraph: name ? { title: name, description, siteName: name, images: brand?.ogImageUrl ? [{ url: brand.ogImageUrl, width: 1200, height: 630 }] : undefined } : undefined,
    twitter: name ? { card: brand?.ogImageUrl ? "summary_large_image" : "summary", title: name, description, images: brand?.ogImageUrl ? [brand.ogImageUrl] : undefined } : undefined,
  };
}

export default async function LearnLayout({ children, params }: { children: ReactNode; params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  // "Preview as member": a team member sees the portal as one student, read only (docs/COURSES.md).
  const [previewing, brand] = await Promise.all([previewStudent(subAccountId), brandFor(subAccountId)]);
  // The portal's one theme (docs/PORTAL-THEME.md): every portal page, signed in or not. No light/dark switch; a portal
  // without a saved theme gets one drawn from its brand colour, theme and font as before.
  const theme = effectiveTheme(brand?.theme, brand ?? {});
  const vars = themeCssVars(theme);
  const themed = (
    <div
      data-portal-theme="custom"
      data-portal-dark={isDarkTheme(theme) ? "" : undefined}
      className="contents"
      style={{ ...vars, fontFamily: "var(--font-portal)" } as CSSProperties}
    >
      <style data-portal-page="" dangerouslySetInnerHTML={{ __html: portalPageCss(theme) }} />
      {portalFontHrefs(theme.font).map((href) => (
        <link key={href} rel="stylesheet" href={href} precedence="default" />
      ))}
      {children}
    </div>
  );
  if (!previewing) return themed;
  const blank = previewing === PREVIEW_NEW_MEMBER;
  const sample = isSampleMember(previewing);
  return (
    <>
      {themed}
      <div role="status" className="fixed inset-x-0 bottom-0 z-50 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 bg-[#0b0b10] px-4 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] text-sm text-white shadow-lg">
        <span>
          {blank ? (
            <><strong>Preview as a new member.</strong> You see what someone signed in with nothing bought yet sees. Nothing you do here is saved or sent.</>
          ) : sample ? (
            <><strong>Preview as a sample member.</strong> No members yet, so you see what a buyer of your lowest paid tier would, with made-up points, level and badges. Nothing is saved or counted.</>
          ) : (
            <><strong>Preview as member.</strong> You see what this student sees. Nothing you do here is saved or sent.</>
          )}
        </span>
        <form action={exitPreviewAction.bind(null, subAccountId)}>
          <button type="submit" className="rounded-lg bg-white px-3 py-1 font-medium text-[#0b0b10] hover:bg-white/90">Exit preview</button>
        </form>
      </div>
      <div aria-hidden="true" className="h-14" />
    </>
  );
}
