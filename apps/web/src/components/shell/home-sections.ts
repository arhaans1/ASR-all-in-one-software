import type { NavSection } from "./icons";

/** Sidebar for pages outside any one workspace (home, super admin). */
export function homeSections(superAdmin: boolean): NavSection[] {
  return [
    {
      items: [
        { href: "/", label: "Workspaces", icon: "workspaces", exact: true },
        ...(superAdmin ? [{ href: "/admin", label: "Super admin", icon: "admin" as const }] : []),
      ],
    },
  ];
}
