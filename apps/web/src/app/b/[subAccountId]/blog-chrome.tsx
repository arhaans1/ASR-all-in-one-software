import Link from "next/link";
import type { ReactNode } from "react";

/** The public blog's frame: the business name (to the site's home on its own domain) and the blog's home. */
export function BlogChrome({ business, base, own, children }: { business: string; base: string; own: boolean; children: ReactNode }) {
  return (
    <main data-light-page="" className="min-h-screen bg-canvas text-ink">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          {own ? (
            <a href="/" className="truncate text-lg font-semibold tracking-tight">
              {business}
            </a>
          ) : (
            <span className="truncate text-lg font-semibold tracking-tight">{business}</span>
          )}
          <nav className="flex items-center gap-4 text-sm">
            <Link href={base} className="font-medium text-muted hover:text-ink">
              Blog
            </Link>
            <a href={`${base}/rss.xml`} className="text-muted hover:text-ink">
              RSS
            </a>
          </nav>
        </div>
      </header>
      <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14">{children}</div>
      <footer className="border-t border-line py-6 text-center text-xs text-muted">© {new Date().getFullYear()} {business}</footer>
    </main>
  );
}

export function PostCard({ href, title, excerpt, cover, date, categories }: { href: string; title: string; excerpt: string; cover: string | null; date: string; categories?: string[] }) {
  return (
    <article className="group flex flex-col overflow-hidden rounded-2xl border border-line bg-surface">
      <Link href={href} className="flex flex-1 flex-col">
        {cover ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cover} alt="" loading="lazy" className="aspect-[1.91/1] w-full object-cover" />
        ) : (
          <div aria-hidden className="aspect-[1.91/1] w-full bg-brand-soft" />
        )}
        <div className="flex flex-1 flex-col p-5">
          <p className="text-xs text-muted">
            {date}
            {categories?.length ? ` · ${categories.slice(0, 2).join(", ")}` : ""}
          </p>
          <h2 className="mt-1.5 text-lg font-semibold leading-snug tracking-tight group-hover:underline">{title}</h2>
          {excerpt ? <p className="mt-2 line-clamp-3 text-sm text-muted">{excerpt}</p> : null}
        </div>
      </Link>
    </article>
  );
}
