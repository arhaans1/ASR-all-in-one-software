import {
  Braces,
  Gauge,
  History,
  Building2,
  Contact,
  KanbanSquare,
  LayoutGrid,
  Settings,
  ShieldCheck,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";

/** Icons by name, so server components can choose an icon for client nav components. */
export const NAV_ICONS = {
  contacts: Contact,
  opportunities: KanbanSquare,
  team: Users,
  settings: Settings,
  clients: Building2,
  workspaces: LayoutGrid,
  admin: ShieldCheck,
  pipelines: Workflow,
  values: Braces,
  activity: History,
  usage: Gauge,
} satisfies Record<string, LucideIcon>;

export type NavIcon = keyof typeof NAV_ICONS;

export type NavItem = { href: string; label: string; icon: NavIcon; exact?: boolean };
export type NavSection = { label?: string; items: NavItem[] };
