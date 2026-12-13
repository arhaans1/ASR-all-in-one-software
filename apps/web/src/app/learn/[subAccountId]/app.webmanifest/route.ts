import { manifest, manifestResponse } from "@/lib/pwa";
import { brandFor } from "../_ui/load";
import { portalBase, portalHome } from "@/lib/portal-base";

export async function GET(_req: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return new Response("Not found", { status: 404 });
  // On the account's portal domain the installed app is the whole domain (docs/COURSES.md "Portal domain").
  const base = portalHome(await portalBase(subAccountId));
  // The business's own name, app icon (Branding, square 512×512) and colour on the installed app (docs/COURSES.md "Portal branding").
  const brand = await brandFor(subAccountId);
  const name = brand?.businessName?.trim() || "My courses";
  const body = manifest({ id: base, name, shortName: name.length <= 12 ? name : "Courses", description: brand?.tagline || "Your courses and communities", startUrl: base, scope: base, icon: "learn" });
  return manifestResponse({
    ...body,
    ...(brand?.brandColor ? { theme_color: brand.brandColor } : {}),
    ...(brand?.defaultTheme === "dark" ? { background_color: "#0e0f13" } : {}),
    ...(brand?.iconUrl ? { icons: [{ src: brand.iconUrl, sizes: "512x512", purpose: "any" }, { src: brand.iconUrl, sizes: "192x192", purpose: "any" }] } : {}),
  });
}
