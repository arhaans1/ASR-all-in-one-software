import { manifest, manifestResponse } from "@/lib/pwa";

export async function GET(_req: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return new Response("Not found", { status: 404 });
  const base = `/learn/${subAccountId}`;
  return manifestResponse(
    manifest({ id: base, name: "My courses", shortName: "Courses", description: "Your courses and communities", startUrl: base, scope: base, icon: "learn" }),
  );
}
