import { icons, type LucideIcon } from "lucide-react";

const pascal = (name: string) => name.replace(/(^|-)([a-z0-9])/g, (_m, _d, c: string) => c.toUpperCase());

/** A Lucide icon by its kebab-case name (as on lucide.dev), or null when there's no such icon. Server components only. */
export function lucideIcon(name: string | null | undefined): LucideIcon | null {
  if (!name || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return null;
  return (icons as Record<string, LucideIcon>)[pascal(name)] ?? null;
}

/**
 * A channel's, link's or tier's icon: a Lucide name, else an emoji (or any short text), else the fallback (the # sign
 * for channels).
 */
export function NamedIcon({ name, emoji, fallback = null, className = "size-4" }: { name?: string | null; emoji?: string | null; fallback?: React.ReactNode; className?: string }) {
  const Icon = lucideIcon(name);
  if (Icon) return <Icon className={`shrink-0 ${className}`} aria-hidden="true" />;
  const text = (name && !/^[a-z0-9-]+$/.test(name) ? name : emoji)?.trim();
  if (text) return <span aria-hidden="true" className="inline-flex shrink-0 justify-center text-[0.95em] leading-none">{text}</span>;
  return <>{fallback}</>;
}
