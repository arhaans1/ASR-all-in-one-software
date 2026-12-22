import { Eye } from "lucide-react";
import { portalViewer } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { teamPortalLogin } from "@/lib/team-portal";
import { PreviewMenu } from "./preview-menu";

/**
 * "Preview as member" in the portal's header (docs/COURSES.md "Preview as member"), for the team only: someone signed in
 * to the app with Courses or Community in this account. Nothing for members, on the account's own portal domain (the
 * app's session isn't sent there) or during a preview, whose bar has Exit preview.
 */
export async function PreviewAs({ sub, path, className }: { sub: string; path: "" | "/leaderboard"; className: string }) {
  if ((await portalBase(sub)) === "") return null;
  const viewer = await portalViewer(sub);
  if (!viewer || viewer.preview || !(await teamPortalLogin(sub))) return null;
  return (
    <PreviewMenu sub={sub} path={path} className={className}>
      <Eye className="size-[22px]" aria-hidden="true" />
    </PreviewMenu>
  );
}
