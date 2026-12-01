import {
  Braces,
  Gauge,
  History,
  Building2,
  CalendarDays,
  CreditCard,
  MessagesSquare,
  ClipboardList,
  FileText,
  Contact,
  KanbanSquare,
  LayoutGrid,
  Settings,
  ShieldCheck,
  Users,
  Workflow,
  Zap,
  Megaphone,
  GraduationCap,
  UsersRound,
  Presentation,
  ChartColumn,
  FolderKanban,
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
  pages: FileText,
  forms: ClipboardList,
  calendars: CalendarDays,
  payments: CreditCard,
  conversations: MessagesSquare,
  automations: Zap,
  broadcasts: Megaphone,
  courses: GraduationCap,
  community: UsersRound,
  webinars: Presentation,
  reporting: ChartColumn,
  projects: FolderKanban,
} satisfies Record<string, LucideIcon>;

export type NavIcon = keyof typeof NAV_ICONS;

export type NavItem = { href: string; label: string; icon: NavIcon; exact?: boolean };
export type NavSection = { label?: string; items: NavItem[] };
