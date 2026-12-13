"use client";

import { FORM_FONTS } from "@asr/core/form-theme";
import { AI_SECTION_TYPES, blankSection, POPUP_HREF, SECTION_LABELS, SECTION_TYPES, type PageContent, type SectionType, type StoredSection } from "@asr/core/page-schema";
import {
  ArrowDown, ArrowUp, Check, ClipboardCopy, Copy, ExternalLink, Eye, Globe, Layers, Loader2, Monitor, MoreHorizontal, PanelTop, Plus, Settings2, Smartphone, Code2, Sparkles, Trash2, FlaskConical, Unlink, Undo2, Redo2, History, LayoutTemplate, Megaphone, AlignLeft, LayoutGrid, Columns2, ListOrdered, PanelsTopLeft, Hash, CircleHelp, Users, ImageIcon, Video, Images, GalleryHorizontal, Music, Award, MapPin, Quote, Star, MousePointerClick, ClipboardList, CalendarDays, ShoppingCart, BadgeIndianRupee, Timer, Gauge, Receipt, Lock, SeparatorHorizontal, Share2, PanelBottom, Code } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { EditContext, type FieldPath } from "@/components/page/editable";
import type { BookingCalendarData } from "@/components/booking/booking-widget";
import type { PublicFormData } from "@/components/forms/public-form";
import { treeCss } from "@asr/core/page-tree/style";
import { PageRenderer, type PageReviews } from "@/components/page/page-renderer";
import { MediaPicker } from "@/components/media-picker";
import { Button, Checkbox, Input, Label, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { changeKey, emptyHistory, isTextTarget, recordChange, redoStep, undoStep } from "@/lib/edit-history";
import { Dialog, DropdownItem, DropdownMenu, DropdownSeparator, Sheet } from "@/components/ui/overlay";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { addPopupFormAction, copySectionAction, copyTargetsAction, deletePageAction, duplicatePageAction, newSectionAction, publishPageAction, rewriteSectionAction, savePageAction, setFunnelBookDelayAction, updatePageDetailsAction, type GlobalSectionItem } from "../actions";
import { GlobalSectionsDialog, MakeGlobalDialog } from "./global-sections";
import { SectionSettings } from "./section-settings";

type SaveState = "saved" | "dirty" | "saving" | "error";

function setIn(obj: unknown, path: FieldPath, value: unknown): unknown {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  if (Array.isArray(obj)) return obj.map((v, i) => (i === head ? setIn(v, rest, value) : v));
  const o = obj as Record<string, unknown>;
  return { ...o, [head as string]: setIn(o[head as string], rest, value) };
}

const newId = () => Math.random().toString(16).slice(2, 10);
const REWRITE_CHIPS = ["Make it shorter", "More persuasive", "Friendlier tone", "More professional", "Translate to Hindi"];

export function PageEditor({
  subAccountId,
  pageId,
  initial,
  businessName,
  published,
  liveUrl,
  title,
  slug,
  forms,
  formOptions,
  calendars,
  reviews,
  calendarOptions,
  checkouts = {},
  productOptions = [],
  brandColors = [],
  globals: initialGlobals = [],
  bookDelay: initialBookDelay = null,
}: {
  subAccountId: string;
  pageId: string;
  initial: PageContent;
  businessName: string;
  published: { at: string | null; inSync: boolean };
  liveUrl: string;
  title: string;
  slug: string;
  forms: Record<string, PublicFormData>;
  formOptions: { id: string; name: string }[];
  calendars: Record<string, BookingCalendarData>;
  reviews: PageReviews;
  calendarOptions: { id: string; name: string }[];
  /** "Order form" sections: each product's checkout, rendered on the server, and the products to choose from. */
  checkouts?: Record<string, ReactNode>;
  productOptions?: { id: string; name: string }[];
  /** The account's brand kit colours (docs/BRAND-KIT.md), offered next to the colour picker. */
  brandColors?: string[];
  /** The account's global sections (docs/FUNNELS.md "Global sections"). */
  globals?: GlobalSectionItem[];
  /** On a funnel's watch page: the funnel's "Book your call" delay, the one stored value its video section edits. */
  bookDelay?: { funnelId: string; funnelName: string; minutes: number } | null;
}) {
  const [bookDelay, setBookDelay] = useState(initialBookDelay);
  const [content, setContent] = useState(initial);
  const [save, setSave] = useState<SaveState>("saved");
  const [live, setLive] = useState(published);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const [rewriteFor, setRewriteFor] = useState<string | null>(null);
  // "Copy to another page" (docs/FUNNELS.md): the section, and the account's other section pages once loaded.
  const [copyFor, setCopyFor] = useState<string | null>(null);
  const [copyTargets, setCopyTargets] = useState<{ id: string; title: string; slug: string }[] | null>(null);
  const [copying, startCopying] = useTransition();
  const [addAt, setAddAt] = useState<number | null>(null);
  const [details, setDetails] = useState(false);
  const [popupOpen, setPopupOpen] = useState(false);
  // "Phone preview" (docs/FUNNELS.md "Undo and redo, phone preview"): the saved draft in a phone-sized frame.
  const [phoneAt, setPhoneAt] = useState<number | null>(null);
  const [creatingPopup, startCreatingPopup] = useTransition();
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [aiBusy, startAi] = useTransition();
  const [publishing, startPublish] = useTransition();
  const latest = useRef(content);
  const [globals, setGlobals] = useState(initialGlobals);
  const [makeGlobalFor, setMakeGlobalFor] = useState<string | null>(null);
  const [manageGlobals, setManageGlobals] = useState(false);
  // Global sections changed in this editor: only these copies update the global section when saved.
  const editedGlobals = useRef(new Set<string>());
  const markEdited = (s: StoredSection | undefined) => {
    if (s?.globalId) editedGlobals.current.add(s.globalId);
  };
  // Changes the editor's copy without saving (the server already holds it).
  const setQuietly = (next: PageContent) => {
    latest.current = next;
    setContent(next);
  };
  // "Duplicate" (docs/DUPLICATE.md): a draft copy of the saved page, opened in the editor.
  const duplicate = async () => {
    if ((save === "dirty" || save === "saving") && !window.confirm("Your unsaved changes won't be in the copy. Duplicate the last saved version?")) return;
    const res = await duplicatePageAction(subAccountId, pageId);
    if (!res.ok) return void toast.error(res.error);
    toast.success("Copy made. It's a draft until you publish it.");
    router.push(`/s/${subAccountId}/pages/${res.data}`);
  };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setSave("saving");
    const res = await savePageAction(subAccountId, pageId, latest.current, [...editedGlobals.current]);
    if (res.ok) {
      setSave((s) => (s === "saving" ? "saved" : s));
      // Copies of global sections someone changed on another page: show the current version.
      const fresh = res.data?.sections;
      if (fresh) {
        const byId = new Map(fresh.map((x) => [x.id, x]));
        setQuietly({
          ...latest.current,
          sections: latest.current.sections.map((x) => (x.globalId && !editedGlobals.current.has(x.globalId) && byId.has(x.id) ? byId.get(x.id)! : x)),
        });
      }
    } else {
      setSave("error");
      toast.error(res.error);
    }
    return res.ok === true;
  }, [subAccountId, pageId]);

  // Shows a value and saves it shortly after (every edit, undo and redo goes through here).
  const apply = useCallback(
    (next: PageContent) => {
      latest.current = next;
      setContent(next);
      setSave("dirty");
      setLive((l) => ({ ...l, inSync: false }));
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, 900);
    },
    [flush],
  );

  // Undo / redo (docs/FUNNELS.md "Undo and redo, phone preview"): this visit's edits, typing in one field merged into one step.
  const history = useRef(emptyHistory<PageContent>());
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const syncHistory = () => {
    setCanUndo(history.current.past.length > 0);
    setCanRedo(history.current.future.length > 0);
  };
  const change = useCallback(
    (next: PageContent) => {
      history.current = recordChange(history.current, latest.current, changeKey(latest.current, next), Date.now());
      syncHistory();
      apply(next);
    },
    [apply],
  );
  const step = useCallback(
    (dir: "undo" | "redo") => {
      const res = (dir === "undo" ? undoStep : redoStep)(history.current, latest.current);
      if (!res) return;
      history.current = res.history;
      syncHistory();
      // Global sections whose copy this brings back count as edited, so saving updates them too.
      for (const s of res.value.sections) markEdited(s);
      apply(res.value);
    },
    // markEdited only touches a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [apply],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || isTextTarget(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) step("undo");
      else if ((k === "z" && e.shiftKey) || k === "y") step("redo");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);

  // Warn before leaving with unsaved edits.
  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => {
      if (save === "dirty" || save === "saving") e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [save]);

  const editApi = {
    update: (sectionId: string, path: FieldPath, value: unknown) => {
      markEdited(latest.current.sections.find((s) => s.id === sectionId));
      const sections = latest.current.sections.map((s) => (s.id === sectionId ? (setIn(s, path, value) as StoredSection) : s));
      change({ ...latest.current, sections });
    },
  };

  const sections = content.sections;
  const replace = (id: string, s: StoredSection) => {
    const old = latest.current.sections.find((x) => x.id === id);
    markEdited(old);
    // Rewrites and settings keep the section's link to its global section.
    change({ ...latest.current, sections: latest.current.sections.map((x) => (x.id === id ? { ...s, id, ...(old?.globalId ? { globalId: old.globalId } : {}), ...(old?.hideOn ? { hideOn: old.hideOn } : {}), ...(old?.tone ? { tone: old.tone } : {}) } : x)) });
  };
  const globalOf = (s: StoredSection) => (s.globalId ? globals.find((g) => g.id === s.globalId) : undefined);
  const detach = (id: string) =>
    change({ ...latest.current, sections: latest.current.sections.map((x) => (x.id === id ? (({ globalId: _g, ...rest }) => rest as StoredSection)(x) : x)) });
  const move = (i: number, d: -1 | 1) => {
    const next = [...sections];
    const [s] = next.splice(i, 1);
    next.splice(i + d, 0, s!);
    change({ ...content, sections: next });
  };
  const insert = (at: number, s: StoredSection) => {
    const next = [...latest.current.sections];
    next.splice(at, 0, s);
    change({ ...latest.current, sections: next });
  };

  const publish = (on: boolean) =>
    startPublish(async () => {
      if (save !== "saved" && !(await flush())) return;
      const res = await publishPageAction(subAccountId, pageId, on);
      if (!res.ok) return void toast.error(res.error);
      setLive({ at: on ? new Date().toISOString() : null, inSync: on });
      toast.success(on ? "Your page is live." : "Page unpublished.");
    });

  const frame = (s: StoredSection, i: number, children: ReactNode) => (
    <div className="group/section relative">
      <div className="pointer-events-none absolute inset-0 z-10 ring-2 ring-transparent ring-inset transition group-hover/section:ring-brand/50" />
      {s.hideOn ? (
        <span className="pointer-events-none absolute top-3 left-3 z-20 inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-xs font-medium text-muted shadow-sm" data-device-badge>
          {s.hideOn === "mobile" ? <Monitor className="size-3" /> : <Smartphone className="size-3" />}
          {s.hideOn === "mobile" ? "Computers only" : "Phones only"}
        </span>
      ) : null}
      <div className="absolute top-3 right-3 z-20 flex items-center gap-0.5 rounded-lg border border-line bg-surface p-0.5 text-ink opacity-0 shadow-md transition group-focus-within/section:opacity-100 group-hover/section:opacity-100">
        <span className="px-2 text-xs font-medium text-muted">{SECTION_LABELS[s.type]}</span>
        {globalOf(s) ? (
          <span className="inline-flex items-center gap-1 rounded bg-brand-soft px-1.5 py-0.5 text-xs font-medium text-brand" data-global-badge title="Changes here change every page that uses this section">
            <Layers className="size-3" /> Global: {globalOf(s)!.name}
          </span>
        ) : null}
        <ToolButton label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></ToolButton>
        <ToolButton label="Move down" disabled={i === sections.length - 1} onClick={() => move(i, 1)}><ArrowDown /></ToolButton>
        {AI_SECTION_TYPES.includes(s.type) ? <ToolButton label="Rewrite with AI" onClick={() => setRewriteFor(s.id)}><Sparkles /></ToolButton> : null}
        <ToolButton label="Links, images & items" onClick={() => setSettingsFor(s.id)}><Settings2 /></ToolButton>
        {globalOf(s) ? (
          <ToolButton label="Detach from the global section" onClick={() => detach(s.id)}><Unlink /></ToolButton>
        ) : (
          <ToolButton label="Make global" onClick={() => setMakeGlobalFor(s.id)}><Layers /></ToolButton>
        )}
        <ToolButton label="Duplicate" onClick={() => insert(i + 1, { ...structuredClone(s), id: newId() })}><Copy /></ToolButton>
        <ToolButton label="Copy to another page" onClick={() => void openCopy(s.id)}><ClipboardCopy /></ToolButton>
        <ToolButton label="Delete section" disabled={sections.length <= 1} onClick={() => change({ ...content, sections: sections.filter((x) => x.id !== s.id) })}><Trash2 /></ToolButton>
      </div>
      {children}
      <div className="absolute inset-x-0 -bottom-4 z-20 flex justify-center opacity-0 transition group-hover/section:opacity-100">
        <button type="button" onClick={() => setAddAt(i + 1)} className="inline-flex items-center gap-1 rounded-full bg-brand px-3 py-1 text-xs font-medium text-on-brand shadow-md hover:bg-brand/90">
          <Plus className="size-3.5" /> Add section
        </button>
      </div>
    </div>
  );

  const openCopy = async (sectionId: string) => {
    setCopyFor(sectionId);
    setCopyTargets(null);
    const res = await copyTargetsAction(subAccountId, pageId);
    if (!res.ok) {
      setCopyFor(null);
      return void toast.error(res.error);
    }
    setCopyTargets(res.data);
  };
  const copySection = sections.find((s) => s.id === copyFor);

  const settingsSection = sections.find((s) => s.id === settingsFor);
  const rewriteSection = sections.find((s) => s.id === rewriteFor);

  return (
    <div>
      <div className="sticky top-14 z-30 -mx-4 mb-4 flex flex-wrap items-center gap-2 border-b border-line bg-canvas/90 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6 lg:top-0 lg:-mx-8 lg:px-8">
        <SaveBadge state={save} />
        <div className="flex items-center" data-undo-redo>
          <ToolButton label="Undo" hint="Undo (Ctrl+Z)" disabled={!canUndo} onClick={() => step("undo")}><Undo2 /></ToolButton>
          <ToolButton label="Redo" hint="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={() => step("redo")}><Redo2 /></ToolButton>
        </div>
        <div className="mx-1 h-5 w-px bg-line" />
        <label className="flex items-center gap-1.5 text-xs text-muted">
          Colour
          <input
            type="color"
            value={content.theme.primaryColor}
            onChange={(e) => change({ ...content, theme: { ...content.theme, primaryColor: e.target.value } })}
            className="h-7 w-9 cursor-pointer rounded border border-line bg-transparent"
            aria-label="Brand colour"
          />
        </label>
        {brandColors.length ? (
          <div className="flex items-center gap-1" data-brand-colors>
            {brandColors.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => change({ ...content, theme: { ...content.theme, primaryColor: c } })}
                className={`size-5 rounded-full border border-line ${content.theme.primaryColor.toLowerCase() === c ? "ring-2 ring-ink ring-offset-1" : ""}`}
                style={{ background: c }}
                aria-label={`Use brand colour ${c}`}
                aria-pressed={content.theme.primaryColor.toLowerCase() === c}
                title={c}
              />
            ))}
          </div>
        ) : null}
        <Select aria-label="Page style" value={content.theme.style} onChange={(e) => change({ ...content, theme: { ...content.theme, style: e.target.value as "light" | "dark" } })} className="h-8 w-auto py-0 text-xs">
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </Select>
        <Select aria-label="Font" value={content.theme.font} onChange={(e) => change({ ...content, theme: { ...content.theme, font: e.target.value as "sans" | "serif" } })} className="h-8 w-auto py-0 text-xs">
          <option value="sans">Modern font</option>
          <option value="serif">Classic font</option>
        </Select>
        <Dialog
          trigger={
            <Button type="button" size="sm" variant="secondary" className="h-8 text-xs">
              {content.theme.headingFont || content.theme.bodyFont ? [content.theme.headingFont, content.theme.bodyFont].filter(Boolean).join(" / ") : "Google fonts"}
            </Button>
          }
          title="Page fonts"
          description="Any Google font (fonts.google.com), loaded on the page. Leave a box empty to use the Modern or Classic font."
        >
          <div className="space-y-3">
            {(["headingFont", "bodyFont"] as const).map((key) => (
              <div key={key}>
                <Label htmlFor={`page-${key}`}>{key === "headingFont" ? "Headings" : "Text, buttons and forms"}</Label>
                <Input
                  id={`page-${key}`}
                  list="page-font-list"
                  value={content.theme[key] ?? ""}
                  placeholder={key === "headingFont" ? "e.g. Playfair Display" : "e.g. Poppins"}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^A-Za-z0-9 ]/g, "").slice(0, 40);
                    const theme = { ...content.theme };
                    if (v.trim()) theme[key] = v;
                    else delete theme[key];
                    change({ ...content, theme });
                  }}
                />
              </div>
            ))}
            <datalist id="page-font-list">
              {FORM_FONTS.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </div>
        </Dialog>
        <div className="ml-auto flex items-center gap-2">
          <a
            href={`/preview/${subAccountId}/${pageId}`}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              if (save === "saved") return;
              // Save the last edits first, so the preview shows them (the tab opens now, before the await, so it isn't blocked).
              e.preventDefault();
              const tab = window.open("about:blank", "_blank");
              void flush().then(() => {
                if (tab) tab.location.href = `/preview/${subAccountId}/${pageId}`;
              });
            }}
            className="inline-flex items-center gap-1 text-sm text-muted hover:text-ink"
          >
            <Eye className="size-3.5" /> Preview
          </a>
          <button
            type="button"
            onClick={async () => {
              if (save !== "saved" && !(await flush())) return;
              setPhoneAt(Date.now());
            }}
            className="inline-flex items-center gap-1 text-sm text-muted hover:text-ink"
          >
            <Smartphone className="size-3.5" /> Phone preview
          </button>
          {live.at ? (
            <a href={liveUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
              View live <ExternalLink className="size-3.5" />
            </a>
          ) : null}
          <Button size="sm" onClick={() => publish(true)} disabled={publishing || (live.at !== null && live.inSync && save === "saved")}>
            {publishing ? <Loader2 className="animate-spin" /> : <Globe />}
            {live.at ? (live.inSync && save === "saved" ? "Live" : "Update live page") : "Publish"}
          </Button>
          <DropdownMenu trigger={<Button size="sm" variant="secondary" aria-label="More"><MoreHorizontal /></Button>}>
            <DropdownItem onSelect={() => setDetails(true)}>
              <Settings2 /> Page details & SEO
            </DropdownItem>
            <DropdownItem asChild>
              <Link href={`/s/${subAccountId}/pages/${pageId}/tracking`}>
                <Code2 /> Tracking code
              </Link>
            </DropdownItem>
            <DropdownItem onSelect={() => void duplicate()}>
              <Copy /> Duplicate
            </DropdownItem>
            <DropdownItem asChild>
              <Link href={`/s/${subAccountId}/pages/${pageId}/history`}>
                <History /> Version history
              </Link>
            </DropdownItem>
            <DropdownItem asChild>
              <Link href={`/s/${subAccountId}/pages/${pageId}/split-test`}>
                <FlaskConical /> A/B test
              </Link>
            </DropdownItem>
            <DropdownItem onSelect={() => setPopupOpen(true)}>
              <PanelTop /> Popup form
            </DropdownItem>
            <DropdownItem onSelect={() => setManageGlobals(true)}>
              <Layers /> Global sections
            </DropdownItem>
            {live.at ? (
              <DropdownItem onSelect={() => publish(false)}>
                <Globe /> Unpublish
              </DropdownItem>
            ) : null}
            <DropdownSeparator />
            <DropdownItem danger onSelect={() => setConfirmDelete(true)}>
              <Trash2 /> Delete page
            </DropdownItem>
          </DropdownMenu>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-line shadow-sm">
        <EditContext.Provider value={editApi}>
          <PageRenderer content={content} businessName={businessName} frame={frame} forms={forms} calendars={calendars} checkouts={checkouts} reviews={reviews} treeStyle={content.root ? treeCss(content.root) : null} />
        </EditContext.Provider>
      </div>

      <Sheet open={settingsSection !== undefined} onOpenChange={(o) => !o && setSettingsFor(null)} title={settingsSection ? `${SECTION_LABELS[settingsSection.type]} settings` : ""} description="Links, images, layout and list items.">
        {settingsSection ? <SectionSettings
            section={settingsSection}
            formOptions={formOptions}
            calendarOptions={calendarOptions}
            productOptions={productOptions}
            onChange={(s) => replace(settingsSection.id, s)}
            bookDelay={
              bookDelay
                ? {
                    funnelName: bookDelay.funnelName,
                    minutes: bookDelay.minutes,
                    save: async (m) => {
                      const res = await setFunnelBookDelayAction(subAccountId, bookDelay.funnelId, m);
                      if (!res.ok) return res.error;
                      setBookDelay({ ...bookDelay, minutes: res.data });
                      return null;
                    },
                  }
                : null
            }
          /> : null}
      </Sheet>

      <Dialog
        open={copySection !== undefined}
        onOpenChange={(o) => !o && !copying && setCopyFor(null)}
        title="Copy to another page"
        description={copySection ? `A copy of this ${SECTION_LABELS[copySection.type].toLowerCase()} section goes into the other page's draft. Publish that page to put it live.` : ""}
      >
        {copyTargets === null ? (
          <p className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" /> Loading your pages…</p>
        ) : copyTargets.length === 0 ? (
          <p className="text-sm text-muted">There's no other page to copy to yet. Create one under Pages first (website pages made of HTML can't take sections).</p>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const toPageId = String(f.get("toPage") ?? "");
              const where = f.get("where") === "top" ? "top" : "end";
              const target = copySection!;
              const to = copyTargets.find((p) => p.id === toPageId);
              startCopying(async () => {
                // The copy is made from the saved page, so save the latest edits first.
                if (save !== "saved" && !(await flush())) return;
                const res = await copySectionAction(subAccountId, pageId, target.id, toPageId, where);
                if (!res.ok) return void toast.error(res.error);
                setCopyFor(null);
                toast.success(`Section copied to "${to?.title ?? "the page"}".`, {
                  action: { label: "Open it", onClick: () => router.push(`/s/${subAccountId}/pages/${toPageId}`) },
                });
              });
            }}
            className="space-y-3"
          >
            <div>
              <Label htmlFor="copy-to-page">Page</Label>
              <Select id="copy-to-page" name="toPage" required defaultValue="">
                <option value="" disabled>Choose a page</option>
                {copyTargets.map((p) => (
                  <option key={p.id} value={p.id}>{p.title} (/{p.slug})</option>
                ))}
              </Select>
            </div>
            <fieldset className="flex gap-4 text-sm">
              <legend className="sr-only">Where on the page</legend>
              <label className="flex items-center gap-1.5"><input type="radio" name="where" value="end" defaultChecked /> At the end</label>
              <label className="flex items-center gap-1.5"><input type="radio" name="where" value="top" /> At the top</label>
            </fieldset>
            <div className="flex justify-end">
              <Button type="submit" disabled={copying}>
                {copying ? <Loader2 className="animate-spin" /> : <ClipboardCopy />} Copy section
              </Button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog open={rewriteSection !== undefined} onOpenChange={(o) => !o && !aiBusy && setRewriteFor(null)} title="Rewrite with AI" description="Say what to change. Your AI key is used.">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const instruction = String(new FormData(e.currentTarget).get("instruction") ?? "");
            const target = rewriteSection!;
            startAi(async () => {
              const res = await rewriteSectionAction(subAccountId, pageId, target.id, instruction);
              if (!res.ok) return void toast.error(res.error);
              replace(target.id, res.data);
              setRewriteFor(null);
              toast.success("Section rewritten.");
            });
          }}
          className="space-y-3"
        >
          <Textarea name="instruction" id="instruction" rows={3} required minLength={5} placeholder="e.g. Focus on families with kids, and mention free parking" autoFocus />
          <div className="flex flex-wrap gap-1.5">
            {REWRITE_CHIPS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={(e) => {
                  const ta = e.currentTarget.form?.elements.namedItem("instruction") as HTMLTextAreaElement | null;
                  if (ta) ta.value = c;
                }}
                className="rounded-full bg-surface-muted px-2.5 py-1 text-xs text-muted hover:text-ink"
              >
                {c}
              </button>
            ))}
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={aiBusy}>
              {aiBusy ? <Loader2 className="animate-spin" /> : <Sparkles />} {aiBusy ? "Writing…" : "Rewrite"}
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog open={details} onOpenChange={setDetails} title="Page details" description="Name, web address and how the page appears in Google." wide>
        <ActionForm action={updatePageDetailsAction.bind(null, subAccountId, pageId)} successMessage="Page details saved." className="space-y-3">
          <div>
            <Label htmlFor="page-title">Page name</Label>
            <Input id="page-title" name="title" defaultValue={title} required />
          </div>
          <div>
            <Label htmlFor="page-slug">Web address</Label>
            <div className="flex items-center gap-1 text-sm text-muted">
              <span className="shrink-0">…/{liveUrl.split("/").slice(-2, -1)[0]?.slice(0, 8)}…/</span>
              <Input id="page-slug" name="slug" defaultValue={slug} required pattern="[a-z0-9]([a-z0-9\-]{0,62}[a-z0-9])?" title="Lowercase letters, numbers and dashes" />
            </div>
          </div>
          <div className="flex justify-end">
            <SubmitButton size="sm">Save details</SubmitButton>
          </div>
        </ActionForm>
        <div className="mt-6 space-y-3 border-t border-line pt-5">
          <div>
            <Label htmlFor="seo-title">Search title</Label>
            <Input id="seo-title" value={content.seo.title} onChange={(e) => change({ ...content, seo: { ...content.seo, title: e.target.value } })} />
          </div>
          <div>
            <Label htmlFor="seo-desc">Search description</Label>
            <Textarea id="seo-desc" rows={2} value={content.seo.description} onChange={(e) => change({ ...content, seo: { ...content.seo, description: e.target.value } })} />
          </div>
          <div>
            <Label htmlFor="seo-image" hint="Shown when the link is shared on WhatsApp, Facebook or LinkedIn. 1200 × 630 works best.">Share image</Label>
            <div className="flex items-center gap-1">
              <Input id="seo-image" type="url" placeholder="https://…" value={content.seo.image ?? ""} onChange={(e) => change({ ...content, seo: { ...content.seo, image: e.target.value } })} />
              <MediaPicker onPick={(url) => change({ ...content, seo: { ...content.seo, image: url } })} />
            </div>
          </div>
          <Checkbox
            label="Hide from search engines (left out of the sitemap too)"
            checked={!!content.seo.noindex}
            onChange={(e) => change({ ...content, seo: { ...content.seo, noindex: e.target.checked } })}
          />
          <p className="text-xs text-muted">Search details save automatically with the page and go live when you publish.</p>
        </div>
      </Dialog>

      <Dialog open={popupOpen} onOpenChange={setPopupOpen} title="Popup form" description={`Buttons linking to ${POPUP_HREF} open this form: a dialog on computers, a sheet from the bottom on phones.`}>
        <div className="space-y-4">
          <div>
            <Label htmlFor="popup-form">Form</Label>
            <Select
              id="popup-form"
              value={content.popup?.formId ?? ""}
              onChange={(e) => {
                const formId = e.target.value || null;
                change({ ...content, popup: formId ? { heading: "Reserve your spot", subheading: null, ...content.popup, formId } : null });
              }}
            >
              <option value="">No popup</option>
              {formOptions.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
            <p className="mt-1 text-xs text-muted">
              Tags and where visitors go after submitting (e.g. the thank-you page) are set on the form itself.
              {content.popup?.formId ? (
                <>
                  {" "}
                  <Link href={`/s/${subAccountId}/forms/${content.popup.formId}`} className="font-medium text-brand hover:underline">
                    Edit this form
                  </Link>
                </>
              ) : null}
            </p>
          </div>
          {content.popup?.formId ? (
            <>
              <div>
                <Label htmlFor="popup-heading" hint="the program's title">Heading</Label>
                <Input id="popup-heading" value={content.popup.heading ?? ""} onChange={(e) => change({ ...content, popup: { ...content.popup!, heading: e.target.value || null } })} />
              </div>
              <div>
                <Label htmlFor="popup-image" hint="https link, a transparent PNG works best">Image (bundle or collage)</Label>
                <div className="flex items-center gap-1">
                  <Input id="popup-image" type="url" placeholder="https://…" value={content.popup.image ?? ""} onChange={(e) => change({ ...content, popup: { ...content.popup!, image: e.target.value.trim() || null } })} />
                  <MediaPicker onPick={(url) => change({ ...content, popup: { ...content.popup!, image: url } })} />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="popup-kicker">Line above the offer</Label>
                  <Input id="popup-kicker" placeholder="Take your next step" value={content.popup.kicker ?? ""} onChange={(e) => change({ ...content, popup: { ...content.popup!, kicker: e.target.value || null } })} />
                </div>
                <div>
                  <Label htmlFor="popup-price" hint="e.g. 1999">Price</Label>
                  <Input id="popup-price" placeholder="1999" value={content.popup.price ?? ""} onChange={(e) => change({ ...content, popup: { ...content.popup!, price: e.target.value || null } })} />
                </div>
              </div>
              <div>
                <Label htmlFor="popup-offer" hint="instead of “Get <heading> for ₹<price>”">Offer line</Label>
                <Input id="popup-offer" value={content.popup.offer ?? ""} onChange={(e) => change({ ...content, popup: { ...content.popup!, offer: e.target.value || null } })} />
              </div>
              <div>
                <Label htmlFor="popup-sub">Text under the heading</Label>
                <Input id="popup-sub" value={content.popup.subheading ?? ""} onChange={(e) => change({ ...content, popup: { ...content.popup!, subheading: e.target.value || null } })} />
              </div>
              <p className="text-xs text-muted">Empty fields use the form&apos;s own pop-up header (Forms → the form → Pop-up header).</p>
              <div className="space-y-3 rounded-lg border border-line p-3" data-popup-auto>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="popup-auto">Open by itself</Label>
                    <Select
                      id="popup-auto"
                      value={content.popup.autoOpen ?? "off"}
                      onChange={(e) => change({ ...content, popup: { ...content.popup!, autoOpen: e.target.value as "off" | "delay" | "scroll" | "exit" } })}
                    >
                      <option value="off">No, only from buttons</option>
                      <option value="delay">After some seconds</option>
                      <option value="scroll">After scrolling down</option>
                      <option value="exit">When they&apos;re about to leave (computers)</option>
                    </Select>
                  </div>
                  {content.popup.autoOpen === "delay" ? (
                    <div>
                      <Label htmlFor="popup-delay" hint="1 to 300">Seconds on the page</Label>
                      <Input id="popup-delay" type="number" min={1} max={300} value={content.popup.autoDelay ?? 10} onChange={(e) => change({ ...content, popup: { ...content.popup!, autoDelay: Math.min(300, Math.max(1, Math.round(Number(e.target.value) || 10))) } })} />
                    </div>
                  ) : content.popup.autoOpen === "scroll" ? (
                    <div>
                      <Label htmlFor="popup-scroll" hint="10 to 100">How far down (%)</Label>
                      <Input id="popup-scroll" type="number" min={10} max={100} step={5} value={content.popup.autoScroll ?? 50} onChange={(e) => change({ ...content, popup: { ...content.popup!, autoScroll: Math.min(100, Math.max(10, Math.round(Number(e.target.value) || 50))) } })} />
                    </div>
                  ) : null}
                </div>
                {content.popup.autoOpen && content.popup.autoOpen !== "off" ? (
                  <div>
                    <Label htmlFor="popup-repeat">How often</Label>
                    <Select id="popup-repeat" value={content.popup.autoRepeat ?? "visit"} onChange={(e) => change({ ...content, popup: { ...content.popup!, autoRepeat: e.target.value as "visit" | "week" | "always" } })}>
                      <option value="visit">Once per visit</option>
                      <option value="week">Once a week</option>
                      <option value="always">Every time the page opens</option>
                    </Select>
                    <p className="mt-1 text-xs text-muted">It doesn&apos;t open by itself again for someone who has sent the form.</p>
                  </div>
                ) : null}
              </div>
              {!sections.some((s) => ("ctaHref" in s && s.ctaHref === POPUP_HREF) || (s.type === "pricing" && s.plans.some((p) => p.ctaHref === POPUP_HREF))) ? (
                <p className="rounded-lg bg-surface-muted p-3 text-xs text-muted">No button opens it yet. Set a button&apos;s link to {POPUP_HREF} in its section settings.</p>
              ) : null}
            </>
          ) : (
            <Button
              variant="secondary"
              disabled={creatingPopup}
              onClick={() =>
                startCreatingPopup(async () => {
                  if (save !== "saved" && !(await flush())) return;
                  const res = await addPopupFormAction(subAccountId, pageId);
                  if (!res.ok) return void toast.error(res.error);
                  toast.success("Popup form created: name, WhatsApp number, email and consent.");
                  setPopupOpen(false);
                  router.refresh();
                })
              }
            >
              {creatingPopup ? <Loader2 className="animate-spin" /> : <Plus />} Create a popup form for me
            </Button>
          )}
        </div>
      </Dialog>

      <Dialog open={phoneAt !== null} onOpenChange={(o) => !o && setPhoneAt(null)} title="Phone preview" description="Your saved draft at phone width (390 px). Links and forms work as on the live page.">
        {phoneAt !== null ? (
          <div className="flex flex-col items-center gap-2">
            <iframe
              key={phoneAt}
              title="Phone preview"
              src={`/preview/${subAccountId}/${pageId}?t=${phoneAt}`}
              className="h-[min(70vh,740px)] w-[390px] max-w-full rounded-2xl border-4 border-ink/80 bg-white"
            />
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                if (save !== "saved" && !(await flush())) return;
                setPhoneAt(Date.now());
              }}
            >
              Reload
            </Button>
          </div>
        ) : null}
      </Dialog>
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete} title="Delete this page?" description="It goes offline immediately. This can't be undone.">
        <ActionForm action={deletePageAction.bind(null, subAccountId, pageId)}>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <SubmitButton variant="danger">Delete page</SubmitButton>
          </div>
        </ActionForm>
      </Dialog>

      <MakeGlobalDialog
        subAccountId={subAccountId}
        pageId={pageId}
        section={sections.find((s) => s.id === makeGlobalFor) ?? null}
        saveFirst={async () => save === "saved" || (await flush())}
        onClose={() => setMakeGlobalFor(null)}
        onCreated={(g, sectionId) => {
          setGlobals((list) => [...list, g].sort((a, b) => a.name.localeCompare(b.name)));
          setQuietly({ ...latest.current, sections: latest.current.sections.map((x) => (x.id === sectionId ? { ...x, globalId: g.id } : x)) });
        }}
      />
      <GlobalSectionsDialog
        subAccountId={subAccountId}
        open={manageGlobals}
        onOpenChange={setManageGlobals}
        onChanged={setGlobals}
        onDeleted={(id) => setQuietly({ ...latest.current, sections: latest.current.sections.map((x) => (x.globalId === id ? (({ globalId: _g, ...rest }) => rest as StoredSection)(x) : x)) })}
      />

      <Dialog open={addAt !== null} onOpenChange={(o) => !o && !aiBusy && setAddAt(null)} title="Add a section" wide>
        <AddSection
          busy={aiBusy}
          globals={globals}
          onGlobal={(g) => {
            insert(addAt!, { ...structuredClone(g.section), id: newId(), globalId: g.id } as StoredSection);
            setAddAt(null);
          }}
          onBlank={(type) => {
            insert(addAt!, { ...blankSection(type), id: newId() });
            setAddAt(null);
          }}
          onAi={(instruction, type) =>
            startAi(async () => {
              const res = await newSectionAction(subAccountId, pageId, instruction, type);
              if (!res.ok) return void toast.error(res.error);
              insert(addAt!, res.data);
              setAddAt(null);
              toast.success("Section added.");
            })
          }
        />
      </Dialog>
    </div>
  );
}

function ToolButton({ label, hint, onClick, disabled, children }: { label: string; hint?: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" title={hint ?? label} aria-label={label} disabled={disabled} onClick={onClick} className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-30 [&_svg]:size-4">
      {children}
    </button>
  );
}

function SaveBadge({ state }: { state: SaveState }) {
  const map = {
    saved: { text: "Saved", icon: <Check className="size-3.5" />, cls: "text-success" },
    dirty: { text: "Editing…", icon: null, cls: "text-muted" },
    saving: { text: "Saving…", icon: <Loader2 className="size-3.5 animate-spin" />, cls: "text-muted" },
    error: { text: "Not saved", icon: null, cls: "text-danger" },
  }[state];
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-medium", map.cls)} role="status">
      {map.icon} {map.text}
    </span>
  );
}

/** The blank sections, grouped like a page reads from top to bottom; a type missing here lands in "Other". */
const SECTION_GROUP_LIST: { label: string; types: SectionType[] }[] = [
  { label: "Top of the page", types: ["hero", "header", "bar"] },
  { label: "Content", types: ["text", "features", "split", "steps", "tabs", "stats", "faq", "team"] },
  { label: "Pictures and media", types: ["image", "video", "gallery", "slider", "audio", "logos", "map"] },
  { label: "Proof", types: ["testimonials", "reviews"] },
  { label: "Sell and capture", types: ["cta", "form", "booking", "checkout", "pricing", "countdown", "progress", "orderConfirmation", "vsl_watch"] },
  { label: "Layout and more", types: ["divider", "social", "footer", "code"] },
];
function sectionGroups() {
  const known = new Set(SECTION_GROUP_LIST.flatMap((g) => g.types));
  const groups = SECTION_GROUP_LIST.map((g) => ({ ...g, types: g.types.filter((t) => SECTION_TYPES.includes(t)) }));
  const other = SECTION_TYPES.filter((t) => !known.has(t));
  return other.length ? [...groups, { label: "Other", types: other }] : groups;
}
const SECTION_ICONS: Partial<Record<SectionType, typeof LayoutTemplate>> = {
  hero: LayoutTemplate,
  header: PanelTop,
  bar: Megaphone,
  text: AlignLeft,
  features: LayoutGrid,
  split: Columns2,
  steps: ListOrdered,
  tabs: PanelsTopLeft,
  stats: Hash,
  faq: CircleHelp,
  team: Users,
  image: ImageIcon,
  video: Video,
  gallery: Images,
  slider: GalleryHorizontal,
  audio: Music,
  logos: Award,
  map: MapPin,
  testimonials: Quote,
  reviews: Star,
  cta: MousePointerClick,
  form: ClipboardList,
  booking: CalendarDays,
  checkout: ShoppingCart,
  pricing: BadgeIndianRupee,
  countdown: Timer,
  progress: Gauge,
  orderConfirmation: Receipt,
  vsl_watch: Lock,
  divider: SeparatorHorizontal,
  social: Share2,
  footer: PanelBottom,
  code: Code,
};

function AddSection({
  busy,
  globals,
  onGlobal,
  onBlank,
  onAi,
}: {
  busy: boolean;
  globals: GlobalSectionItem[];
  onGlobal: (g: GlobalSectionItem) => void;
  onBlank: (t: SectionType) => void;
  onAi: (instruction: string, type: SectionType | null) => void;
}) {
  const [type, setType] = useState<SectionType | "">("");
  const [find, setFind] = useState("");
  const q = find.trim().toLowerCase();
  const blankGroups = sectionGroups()
    .map((g) => ({ ...g, types: g.types.filter((t) => !q || SECTION_LABELS[t].toLowerCase().includes(q)) }))
    .filter((g) => g.types.length);
  return (
    <div className="space-y-5">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onAi(String(new FormData(e.currentTarget).get("instruction") ?? ""), type || null);
        }}
        className="space-y-2"
      >
        <Label htmlFor="new-section">Describe it for AI</Label>
        <Textarea id="new-section" name="instruction" rows={2} required minLength={5} placeholder="e.g. Three reasons parents choose us, with icons" />
        <div className="flex gap-2">
          <Select aria-label="Section type" value={type} onChange={(e) => setType(e.target.value as SectionType | "")} className="w-auto">
            <option value="">Any type</option>
            {AI_SECTION_TYPES.map((t) => (
              <option key={t} value={t}>
                {SECTION_LABELS[t]}
              </option>
            ))}
          </Select>
          <Button type="submit" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <Sparkles />} {busy ? "Writing…" : "Write section"}
          </Button>
        </div>
      </form>
      {globals.length ? (
        <div data-global-sections>
          <p className="mb-2 text-sm font-medium text-ink">Global sections</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {globals.map((g) => (
              <button key={g.id} type="button" onClick={() => onGlobal(g)} className="rounded-lg border border-line px-3 py-2 text-left text-sm text-ink hover:border-brand hover:bg-brand-soft">
                <span className="flex items-center gap-1.5 font-medium"><Layers className="size-3.5 shrink-0 text-brand" /> {g.name}</span>
                <span className="text-xs text-muted">{g.label}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium text-ink">Or add a blank one</p>
          <Input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a section" aria-label="Find a section" className="h-8 w-48 text-sm" />
        </div>
        <div className="space-y-4">
          {blankGroups.map((g) => (
            <div key={g.label}>
              <p className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">{g.label}</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {g.types.map((t) => {
                  const Icon = SECTION_ICONS[t] ?? LayoutTemplate;
                  return (
                    <button key={t} type="button" onClick={() => onBlank(t)} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-left text-sm text-ink hover:border-brand hover:bg-brand-soft">
                      <Icon className="size-4 shrink-0 text-muted" aria-hidden />
                      {SECTION_LABELS[t]}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          {blankGroups.length === 0 ? <p className="text-sm text-muted">No section matches &ldquo;{find}&rdquo;.</p> : null}
        </div>
      </div>
    </div>
  );
}
