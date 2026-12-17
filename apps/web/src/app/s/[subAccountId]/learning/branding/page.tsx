import { getPortalSettings, portalLook, portalThemeState, setPortalScope } from "@asr/core";
import { parsePortalTheme } from "@asr/core/portal-theme";
import { getDatabase, withService } from "@asr/db";
import { notFound } from "next/navigation";
import { asUser } from "@/lib/session";
import { requireLearning } from "../access";
import { BrandingForm } from "./branding-form";

export const metadata = { title: "Branding · Courses & Community" };

/**
 * The Branding tab (docs/COURSES.md "Portal branding"): the member portal's name, logos, images, colours, font,
 * what members and the team are called, and the welcome message, with a live preview. Account admins.
 */
export default async function LearningBrandingPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireLearning(subAccountId);
  if (!ctx.manager) notFound();
  // The community being worked on (docs/MULTI-PORTAL.md "In the CRM").
  const portalId = ctx.portal.id;
  const [settings, themeState] = await asUser(async (tx) => [await getPortalSettings(tx, subAccountId, portalId), await portalThemeState(tx, subAccountId, portalId)] as const);
  const theme = themeState.live ? (parsePortalTheme(themeState.live).theme ?? null) : null;
  // What each empty field falls back to (brand kit, then agency), for the preview: read only, after the checks above.
  const fallback = await withService(getDatabase(), async (tx) => {
    await setPortalScope(tx, portalId);
    return portalLook(tx, subAccountId, true);
  }).catch(() => null);
  return (
    <BrandingForm
      subAccountId={subAccountId}
      settings={settings}
      theme={theme}
      fallback={{
        name: fallback?.name ?? ctx.subAccount.name,
        tagline: fallback?.tagline ?? null,
        logoUrl: fallback?.logoUrl ?? null,
        logoDarkUrl: fallback?.logoDarkUrl ?? null,
        brandColor: fallback?.brandColor ?? null,
        accentColor: fallback?.accentColor ?? null,
      }}
    />
  );
}
