import { manifest, manifestResponse } from "@/lib/pwa";

export function GET() {
  return manifestResponse(
    manifest({
      id: "/",
      name: "ASR All-in-One",
      shortName: "ASR",
      description: "CRM, pipelines and client workspaces for agencies",
      startUrl: "/",
      scope: "/",
      icon: "icon",
    }),
  );
}
