import { ExternalLink } from "lucide-react";
import { buttonClass } from "@/components/ui";

/**
 * "Open member portal" (docs/COURSES.md "Team in the portal"): opens this account's member portal in a new tab, signed
 * in as the team member themselves, with every course and the community. A plain link: the route signs them in.
 */
export function OpenPortalButton({ subAccountId }: { subAccountId: string }) {
  return (
    <a href={`/s/${subAccountId}/open-portal`} target="_blank" rel="noopener" className={buttonClass("secondary")} data-testid="open-member-portal">
      <ExternalLink aria-hidden />
      Open member portal
    </a>
  );
}
