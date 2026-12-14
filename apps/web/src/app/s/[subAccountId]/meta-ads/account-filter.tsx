import { IntentLink as Link } from "@/components/intent-link";
import { cn } from "@/components/ui";

/** "All accounts" plus one pill per linked ad account (only shown with more than one). */
export function AccountFilter({ accounts, selected, href }: { accounts: { id: string; name: string }[]; selected: string | null; href: (id: string | null) => string }) {
  if (accounts.length < 2) return null;
  const pill = (on: boolean) => cn("rounded-full border px-3 py-1 text-xs font-medium", on ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink");
  return (
    <nav className="mb-3 flex flex-wrap gap-1.5" aria-label="Ad account">
      <Link href={href(null)} aria-current={!selected ? "page" : undefined} className={pill(!selected)}>
        All accounts
      </Link>
      {accounts.map((a) => (
        <Link key={a.id} href={href(a.id)} aria-current={selected === a.id ? "page" : undefined} className={pill(selected === a.id)}>
          {a.name}
        </Link>
      ))}
    </nav>
  );
}
