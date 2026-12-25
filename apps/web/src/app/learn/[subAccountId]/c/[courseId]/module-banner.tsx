"use client";

import { IntentLink as Link } from "@/components/intent-link";

/**
 * A module's image in the course outline, above its lessons (docs/COURSES.md "Module images"). With a lesson the member
 * can open it's a link to it (Space opens it too, as on a button); without one it's only a picture.
 */
export function ModuleBanner({ image, href, label, current }: { image: string; href: string | null; label: string; /** Its lesson is the one on the page. */ current: boolean }) {
  const style = { backgroundImage: `url(${JSON.stringify(image)})` };
  const look = "mx-4 mb-2 block aspect-[16/6] rounded-lg bg-black/[0.04] bg-cover bg-center ring-1 ring-black/5";
  if (!href) return <span data-module-header aria-hidden="true" className={look} style={style} />;
  return (
    <Link
      href={href}
      data-module-header
      aria-label={label}
      onClick={(e) => {
        // The lesson is already open, so the page stays where it is: on a phone, where the outline is below the lesson,
        // the click would seem to do nothing. Not for a click that opens a new tab.
        if (current && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) document.getElementById("course-lesson")?.scrollIntoView();
      }}
      onKeyDown={(e) => {
        if (e.key !== " ") return;
        e.preventDefault(); // no page scroll
        if (!e.repeat) e.currentTarget.click();
      }}
      className={`${look} cursor-pointer transition hover:shadow-md hover:ring-black/20 hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] active:brightness-90 motion-reduce:transition-none`}
      style={style}
    />
  );
}
