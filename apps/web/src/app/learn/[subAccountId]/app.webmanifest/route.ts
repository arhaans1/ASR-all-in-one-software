import { manifest, manifestResponse } from "@/lib/pwa";
import { brandFor } from "../_ui/load";

export async function GET(_req: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return new Response("Not found", { status: 404 });
  const base = `/learn/${subAccountId}`;
  // The business's own name on the installed app (docs/COURSES.md "Portal branding").
  const name = (await brandFor(subAccountId))?.businessName?.trim() || "My courses";
  return manifestResponse(
    manifest({ id: base, name, shortName: name.length <= 12 ? name : "Courses", description: "Your courses and communities", startUrl: base, scope: base, icon: "learn" }),
  );
}
