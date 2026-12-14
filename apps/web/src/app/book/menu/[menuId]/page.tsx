import { bookingPrice, formatMoney, getPublicBookingMenu, menuLengthLabel } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache, type CSSProperties } from "react";
import { TrackerScript } from "@/components/tracker-script";
import { cn } from "@/components/ui/cn";

export const dynamic = "force-dynamic";

const load = cache(async (id: string) => {
  const menu = await withAnon(getDatabase(), (tx) => getPublicBookingMenu(tx, id));
  if (!menu) return null;
  // Paid calendars show their price, as their own booking page does (null for free ones or when it can't be paid now).
  const prices = await Promise.all(
    menu.calendars.map((c) =>
      withService(getDatabase(), (tx) => bookingPrice(tx, c.id))
        .then((p) => (p ? formatMoney(p.amount, p.currency) : null))
        .catch(() => null),
    ),
  );
  return { ...menu, calendars: menu.calendars.map((c, i) => ({ ...c, price: prices[i] ?? null })) };
});

export async function generateMetadata({ params }: { params: Promise<{ menuId: string }> }): Promise<Metadata> {
  const menu = await load((await params).menuId);
  return menu ? { title: { absolute: `${menu.name} · ${menu.businessName}` } } : {};
}

/**
 * A booking menu (docs/CALENDARS.md "Booking menus"): the business's logo (else its name), the menu's name and
 * description, and one card per calendar that opens its booking page. `?embed=1` for an iframe keeps the cards'
 * links in the embed too.
 */
export default async function BookingMenuPage({ params, searchParams }: { params: Promise<{ menuId: string }>; searchParams: Promise<{ embed?: string }> }) {
  const menu = await load((await params).menuId);
  if (!menu) notFound();
  const embed = (await searchParams).embed === "1";
  const color = menu.branding.primaryColor && /^#[0-9a-f]{6}$/i.test(menu.branding.primaryColor) ? menu.branding.primaryColor : "#4f46e5";
  return (
    <main
      data-light-page=""
      data-embed={embed ? "" : undefined}
      className={cn("text-[#0b0b10]", embed ? "bg-transparent p-1" : "flex min-h-dvh flex-col px-3 py-6 sm:px-6 sm:py-12")}
      style={{ "--p-text": color, ...(embed ? {} : { background: `linear-gradient(180deg, color-mix(in srgb, ${color} 7%, #f7f7f9) 0, #f7f7f9 22rem)` }) } as CSSProperties}
    >
      <TrackerScript />
      <div className="mx-auto w-full max-w-3xl">
        {embed ? null : (
          <div className="mb-6 flex justify-center">
            {menu.branding.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={menu.branding.logoUrl} alt={menu.businessName} className="h-12 w-auto max-w-[220px] object-contain" />
            ) : (
              <p className="text-lg font-semibold">{menu.businessName}</p>
            )}
          </div>
        )}
        <header className="mb-6 text-center">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{menu.name}</h1>
          {menu.description ? <p className="mx-auto mt-2 max-w-xl whitespace-pre-line text-[15px] text-[#4b4b57]">{menu.description}</p> : null}
        </header>
        {menu.calendars.length ? (
          <ul className="grid gap-3 sm:grid-cols-2">
            {menu.calendars.map((c) => (
              <li key={c.id}>
                <a
                  href={`/book/${c.id}${embed ? "?embed=1" : ""}`}
                  className="flex h-full flex-col gap-2 rounded-2xl bg-white p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_-12px_rgba(0,0,0,0.12)] ring-1 ring-black/5 transition hover:ring-2 hover:ring-[var(--p-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-text)]"
                >
                  <span className="flex items-start gap-3">
                    {c.hostPhotoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={c.hostPhotoUrl} alt="" className="size-10 shrink-0 rounded-full object-cover" />
                    ) : null}
                    <span className="min-w-0">
                      <span className="block text-base font-semibold">{c.name}</span>
                      <span className="block text-sm text-[#4b4b57]">
                        {[menuLengthLabel(c), c.price, c.seatsPerSlot > 1 ? `Up to ${c.seatsPerSlot} people` : null, c.hostName ? `with ${c.hostName}` : null].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </span>
                  {c.description ? <span className="line-clamp-3 text-sm text-[#4b4b57]">{c.description}</span> : null}
                  <span className="mt-auto pt-1 text-sm font-medium" style={{ color }}>
                    Pick a time →
                  </span>
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-center text-[15px] text-[#4b4b57]">There's nothing to book here right now.</p>
        )}
      </div>
    </main>
  );
}
