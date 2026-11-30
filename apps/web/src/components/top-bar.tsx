import Link from "next/link";

export function TopBar({ title, email }: { title?: string; email?: string }) {
  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
        <Link href="/" className="font-semibold">
          {title ?? "ASR All-in-One"}
        </Link>
        <div className="flex items-center gap-3 text-sm text-muted">
          {email ? <span className="hidden sm:inline">{email}</span> : null}
          <form action="/auth/signout" method="post">
            <button className="rounded-md border border-line px-3 py-1.5 hover:bg-canvas">Sign out</button>
          </form>
        </div>
      </div>
    </header>
  );
}
