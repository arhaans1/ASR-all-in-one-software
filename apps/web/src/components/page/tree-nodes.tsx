"use client";

import { videoEmbed } from "@asr/core/course-video";
import { POPUP_HREF, safeHref, safeImageUrl, type ButtonEvent } from "@asr/core/page-links";
import { cleanInlineRichText, cleanRichText } from "@asr/core/page-tree/rich-text";
import { MAX_TABS, type PageNode } from "@asr/core/page-tree/types";
import { ANIMATED_CLASS, nodeAnimation } from "@asr/core/page-tree/animation";
import { nodeToggle } from "@asr/core/page-tree/toggle";
import { videoOptions, videoPlayerSrc } from "@asr/core/page-tree/video";
import { bgVideo, isBlockType, nodeClass } from "@asr/core/page-tree/walk";
import { ArrowRight, Award, Calendar, Check, Clock, Heart, Leaf, MapPin, Phone, Rocket, Shield, Smile, Sparkles, Star, Trophy, Users, Zap, type LucideIcon } from "lucide-react";
import { newTabProps, usePageHost } from "./link-target";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FileVideo } from "@/components/video/file-video";
import { cn } from "../ui/cn";
import { SectionIdContext, T, useEditing } from "./editable";
import { usePopup } from "./page-extras";
import { TreeRenderContext, type TreeRender } from "./tree-context";
import { trackClick } from "./track-click";

/**
 * The page tree's layout and native elements (docs/FUNNELS.md "Page builder"), drawn the same way on live pages and in
 * the editor's canvas. Blocks (v1 section types) and images come from PageRenderer through TreeRenderContext, so this
 * file doesn't import it. Every node's look comes from the page's tree style sheet (treeCss), by its `n-<id>` class.
 */

const ICON: Record<string, LucideIcon> = {
  check: Check, star: Star, zap: Zap, shield: Shield, heart: Heart, clock: Clock, phone: Phone, "map-pin": MapPin, users: Users,
  sparkles: Sparkles, trophy: Trophy, calendar: Calendar, smile: Smile, award: Award, leaf: Leaf, rocket: Rocket, "arrow-right": ArrowRight,
};

export type { TreeRender };

/**
 * An icon: one of the first 16 (a component) or one of the larger set (docs/FUNNELS.md "Icons"): an empty svg painted
 * through the icon's mask, which treeCss writes for the icons the page uses.
 */
function NodeIcon({ name, className }: { name: string; className?: string }) {
  const Icon = ICON[name];
  if (Icon) return <Icon className={className} aria-hidden />;
  return /^[a-z0-9-]{1,40}$/.test(name) ? <svg className={cn("asr-svg", `asr-i-${name}`, className)} width="24" height="24" aria-hidden /> : null;
}

const str = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);

/** The attributes every node's outer element gets: its class, anchor, classes and custom attributes, and in the editor its id. */
function useNodeAttrs(node: PageNode, base: string): Record<string, unknown> {
  const ctx = useContext(TreeRenderContext);
  const p = node.props;
  const attrs: Record<string, unknown> = {};
  if (p.attrs && typeof p.attrs === "object") {
    for (const [k, v] of Object.entries(p.attrs as Record<string, unknown>)) if (/^(data|aria)-[a-z0-9-]{1,40}$/.test(k) && typeof v === "string") attrs[k] = v;
  }
  const anchor = str(p.anchor);
  return {
    ...attrs,
    className: cn(base, nodeClass(node.id), nodeAnimation(node) && ANIMATED_CLASS, bgVideo(p.backgroundVideo) && "asr-has-bgv", typeof p.className === "string" && /^[A-Za-z0-9_\- ]*$/.test(p.className) ? p.className : null),
    ...(anchor && /^[A-Za-z][A-Za-z0-9_-]*$/.test(anchor) ? { id: anchor } : {}),
    ...(ctx?.editor ? { "data-node-id": node.id, "data-node-type": node.type, ...(node.hideUntilVideoUnlocks === true && node.type !== "vsl_watch" ? { "data-vsl-gated": "" } : {}) } : {}),
  };
}

function Empty({ label }: { label: string }) {
  const ctx = useContext(TreeRenderContext);
  if (!ctx?.editor) return null;
  return <div className="asr-empty">{label}</div>;
}

function Children({ nodes, empty }: { nodes: PageNode[] | undefined; empty: string }) {
  if (!nodes?.length) return <Empty label={empty} />;
  return (
    <>
      {nodes.map((n) => (
        <TreeNode key={n.id} node={n} />
      ))}
    </>
  );
}

/**
 * A safe link; outside links open in a new tab unless `newTab` says otherwise. A link to the host the page is on (`host`,
 * usePageHost) is the same site: it stays in this tab unless `newTab` is true.
 */
function linkProps(href: string, host: string | null, newTab?: boolean) {
  const safe = safeHref(href);
  if (!safe) return null;
  if (newTab === true) return { href: safe, target: "_blank", rel: "noopener noreferrer" };
  if (newTab === false) return { href: safe };
  return { href: safe, ...newTabProps(safe, host) };
}

const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/**
 * A section's, row's or column's background video (docs/FUNNELS.md "Background video"): muted, looped and inline, so
 * browsers play it on their own. Written as HTML so `muted` is in the markup (autoplay needs it there).
 */
function BgVideo({ node }: { node: PageNode }) {
  const src = bgVideo(node.props.backgroundVideo);
  if (!src) return null;
  return <div className="asr-bgv" aria-hidden="true" dangerouslySetInnerHTML={{ __html: `<video src="${attr(src)}" autoplay muted loop playsinline preload="metadata"></video>` }} />;
}

function SectionNode({ node }: { node: PageNode }) {
  const ctx = useContext(TreeRenderContext)!;
  const attrs = useNodeAttrs(node, "asr-sec");
  const sticky = node.props.sticky === true && !ctx.editor;
  const body = (
    <section {...attrs}>
      <BgVideo node={node} />
      <div className="asr-sec-in">
        <Children nodes={node.children} empty="Empty section: add a row or an element" />
      </div>
    </section>
  );
  const toned = ctx.toned(typeof node.props.tone === "string" ? node.props.tone : undefined, body);
  return sticky ? <div className="sticky top-0 z-40">{toned}</div> : <>{toned}</>;
}

function Heading({ node }: { node: PageNode }) {
  const host = usePageHost();
  const ctx = useContext(TreeRenderContext);
  const attrs = useNodeAttrs(node, "asr-el");
  const editing = useEditing();
  const level = Math.min(6, Math.max(1, Number(node.props.level) || 2));
  const Tag = `h${level}` as "h2";
  const text = str(node.props.text);
  const link = !editing && node.props.href ? linkProps(str(node.props.href), host) : null;
  // A formatted headline (word colours, highlights, bold…) is drawn from its cleaned html. Any headline can be edited as
  // rich text, in the Inspector or in place on the canvas (a click once it's selected).
  const html = node.props.html ? cleanInlineRichText(node.props.html) : "";
  const editingBox = ctx?.editor?.richText?.(node);
  if (editingBox) {
    return (
      <div {...attrs}>
        <Tag className={`asr-h asr-h${level}`}>{editingBox}</Tag>
      </div>
    );
  }
  if (html) {
    return (
      <div {...attrs}>
        {link ? (
          <Tag className={`asr-h asr-h${level}`}>
            <a {...link} dangerouslySetInnerHTML={{ __html: html }} />
          </Tag>
        ) : (
          <Tag className={`asr-h asr-h${level}`} dangerouslySetInnerHTML={{ __html: html }} />
        )}
      </div>
    );
  }
  return (
    <div {...attrs}>
      <SectionIdContext.Provider value={node.id}>
        {link ? (
          <Tag className={`asr-h asr-h${level}`}>
            <a {...link}>{text}</a>
          </Tag>
        ) : (
          <T as={Tag} value={text} path={["text"]} className={`asr-h asr-h${level}`} placeholder="Headline" />
        )}
      </SectionIdContext.Provider>
    </div>
  );
}

function Paragraph({ node }: { node: PageNode }) {
  const ctx = useContext(TreeRenderContext);
  const attrs = useNodeAttrs(node, "asr-el asr-p");
  const editingBox = ctx?.editor?.richText?.(node);
  if (editingBox) return <div {...attrs}>{editingBox}</div>;
  return <div {...attrs} dangerouslySetInnerHTML={{ __html: cleanRichText(str(node.props.html)) }} />;
}

function ButtonNode({ node }: { node: PageNode }) {
  const host = usePageHost();
  const attrs = useNodeAttrs(node, "asr-el");
  const editing = useEditing();
  const popup = usePopup();
  const p = node.props;
  const variant = ["primary", "outline", "ghost", "link"].includes(str(p.variant)) ? str(p.variant) : "primary";
  const size = ["sm", "md", "lg", "xl"].includes(str(p.size)) ? str(p.size) : "md";
  const cls = `asr-btn asr-btn-${variant} asr-btn-${size}`;
  const icon = p.icon && p.icon !== "none" ? str(p.icon) : null;
  const sublabel = str(p.sublabel);
  const inner = (
    <SectionIdContext.Provider value={node.id}>
      <span className="inline-flex items-center gap-2">
        <T value={str(p.label)} path={["label"]} placeholder="Button text" />
        {icon ? <NodeIcon name={icon} /> : null}
      </span>
      {sublabel || editing ? <T as="small" value={sublabel || null} path={["sublabel"]} optional placeholder="Second line (optional)" /> : null}
    </SectionIdContext.Provider>
  );
  const href = str(p.href).trim();
  const event = p.metaEvent as ButtonEvent | undefined;
  const onTrack = event && !editing ? () => trackClick(event) : undefined;
  if (editing) return <div {...attrs}><span className={cls}>{inner}</span></div>;
  // Show or hide parts on click (docs/FUNNELS.md "Show and hide on click"): the page's toggle script does it.
  const toggle = nodeToggle(node);
  if (toggle)
    return (
      <div {...attrs}>
        <button type="button" className={cls} data-asr-show={toggle.show.join(" ") || undefined} data-asr-hide={toggle.hide.join(" ") || undefined} onClick={onTrack}>
          {inner}
        </button>
      </div>
    );
  if (href === POPUP_HREF || href.startsWith(`${POPUP_HREF}:`)) {
    // "#popup" opens the page's pop-up; "#popup:<form id>" is opened by the forms script.
    if (href === POPUP_HREF && popup.enabled)
      return (
        <div {...attrs}>
          <button type="button" className={cls} onClick={() => (onTrack?.(), popup.open())}>
            {inner}
          </button>
        </div>
      );
    return (
      <div {...attrs}>
        <a className={cls} href={href === POPUP_HREF ? "#contact" : href} onClick={onTrack}>
          {inner}
        </a>
      </div>
    );
  }
  const link = linkProps(href, host, typeof p.newTab === "boolean" ? p.newTab : undefined);
  return (
    <div {...attrs}>
      {link ? (
        <a className={cls} {...link} onClick={onTrack}>
          {inner}
        </a>
      ) : (
        <span className={cls}>{inner}</span>
      )}
    </div>
  );
}

function Picture({ node }: { node: PageNode }) {
  const host = usePageHost();
  const ctx = useContext(TreeRenderContext)!;
  const attrs = useNodeAttrs(node, "asr-el asr-pic");
  const editing = useEditing();
  const p = node.props;
  const src = safeImageUrl(str(p.src));
  const aspect = str(p.aspect, "auto");
  const style: CSSProperties = { ...(aspect !== "auto" ? { aspectRatio: aspect, width: "100%" } : {}), objectFit: p.fit === "contain" ? "contain" : "cover" };
  const img = src ? (
    ctx.image({ src, alt: str(p.alt), style })
  ) : editing ? (
    <div className="flex aspect-[4/3] w-full items-center justify-center rounded-2xl border-2 border-dashed border-current/20 bg-current/5 text-sm opacity-60">Add an image</div>
  ) : null;
  if (!img) return null;
  const link = !editing && p.href ? linkProps(str(p.href), host) : null;
  const caption = str(p.caption);
  const zoom = !editing && !link && p.zoom === true && !!src;
  return (
    <figure {...attrs}>
      {link ? <a {...link}>{img}</a> : zoom ? <ZoomImage src={src!} alt={str(p.alt)}>{img}</ZoomImage> : img}
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}

// "Click to enlarge" (docs/FUNNELS.md "Images"): the image full screen, closed by a click, the × or Escape. A portal
// keeps it full screen even inside a rotated, slanted or animated part (a transform traps position:fixed).
function ZoomImage({ src, alt, children }: { src: string; alt: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  // A layout effect: live pages run on Preact, whose plain effects wait a frame, and which ignores autoFocus.
  useLayoutEffect(() => {
    if (!open) return;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener.current?.focus();
    };
  }, [open]);
  return (
    <>
      <button ref={opener} type="button" className="asr-zoom" aria-label={alt ? `Enlarge: ${alt}` : "Enlarge the image"} onClick={() => setOpen(true)}>
        {children}
      </button>
      {open
        ? createPortal(
            <div className="asr-lb" role="dialog" aria-modal="true" aria-label={alt || "Image"} onClick={() => setOpen(false)}>
              {/* eslint-disable-next-line @next/next/no-img-element -- the full-size original, loaded only on click */}
              <img src={src} alt={alt} />
              <button ref={close} type="button" className="asr-lb-x" aria-label="Close" onClick={() => setOpen(false)}>
                ×
              </button>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function VideoNode({ node }: { node: PageNode }) {
  const attrs = useNodeAttrs(node, "asr-el asr-vid");
  const editing = useEditing();
  const embed = videoEmbed(str(node.props.url));
  const aspect = str(node.props.aspect, "16/9");
  // Options (docs/FUNNELS.md "Video options"): autoplay (muted), loop, controls, a cover until play, a sticky player.
  const o = videoOptions(node);
  const [play, setPlay] = useState(false);
  const covered = !!o.cover && !o.autoplay && !play && embed?.kind === "iframe";
  const box = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);
  const [unpinned, setUnpinned] = useState(false);
  useEffect(() => {
    if (!o.sticky || editing || unpinned || typeof IntersectionObserver === "undefined" || !box.current) return;
    // Pins once the visitor has seen it and scrolled past it (it's above the screen); back in place when it's in view.
    let seen = false;
    const io = new IntersectionObserver(([e]) => {
      if (!e) return;
      if (e.isIntersecting) {
        seen = true;
        setPinned(false);
      } else if (seen && e.boundingClientRect.top < 0) setPinned(true);
    });
    io.observe(box.current);
    return () => io.disconnect();
  }, [o.sticky, editing, unpinned]);
  let player: ReactNode = null;
  if (covered) {
    player = (
      <button type="button" className="asr-vid-cover" onClick={() => !editing && setPlay(true)} aria-label="Play the video">
        <img src={o.cover!} alt="" loading="lazy" decoding="async" />
        <span className="asr-vid-play" aria-hidden />
      </button>
    );
  } else if (embed?.kind === "iframe") {
    player = (
      <iframe
        src={videoPlayerSrc(embed, o, play)}
        title="Video"
        className={cn(editing && "pointer-events-none")}
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
        allowFullScreen
        loading={o.autoplay || play ? undefined : "lazy"}
        referrerPolicy="strict-origin-when-cross-origin"
      />
    );
  } else if (embed?.kind === "video") {
    // Google Drive files keep their fallback player (FileVideo); other files take the options themselves.
    player = embed.fallback ? (
      <FileVideo src={embed.src} fallback={embed.fallback} className="size-full" />
    ) : (
      <video
        src={embed.src}
        poster={o.cover ?? undefined}
        controls={o.controls}
        autoPlay={o.autoplay && !editing}
        muted={o.autoplay}
        loop={o.loop}
        playsInline
        preload={o.autoplay ? "auto" : "metadata"}
        controlsList="nodownload"
        onContextMenu={(e) => e.preventDefault()}
      />
    );
  } else if (embed) player = <a href={safeHref(embed.href) ?? "#"} target="_blank" rel="noopener noreferrer" className="absolute inset-0 flex items-center justify-center text-white">Watch the video</a>;
  else if (editing) player = <div className="absolute inset-0 flex items-center justify-center text-sm text-white/70">Add a YouTube, Vimeo, Loom or .mp4 link</div>;
  if (!player) return null;
  return (
    <div {...attrs}>
      <div ref={box} className="asr-vid-in" style={{ aspectRatio: aspect }}>
        <div className={cn("asr-vid-p", pinned && "asr-vid-pin")} style={pinned ? { aspectRatio: aspect } : undefined}>
          {player}
          {pinned ? (
            <button type="button" className="asr-vid-x" aria-label="Close the small player" onClick={() => (setPinned(false), setUnpinned(true))}>
              ×
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ListNode({ node }: { node: PageNode }) {
  const attrs = useNodeAttrs(node, "asr-el asr-list");
  const items = Array.isArray(node.props.items) ? (node.props.items as unknown[]).filter((x): x is string => typeof x === "string") : [];
  const marker = str(node.props.marker, "check");
  const Tag = marker === "number" ? "ol" : "ul";
  return (
    <Tag {...attrs}>
      <SectionIdContext.Provider value={node.id}>
        {items.map((text, i) => (
          <li key={i}>
            {marker === "none" ? null : marker === "number" ? <span className="asr-mk font-semibold">{i + 1}.</span> : marker === "dot" ? <span className="asr-mk">•</span> : <NodeIcon name={marker} className="asr-mk size-[1.1em]" />}
            <T value={text} path={["items", i]} />
          </li>
        ))}
      </SectionIdContext.Provider>
    </Tag>
  );
}

function IconNode({ node }: { node: PageNode }) {
  const host = usePageHost();
  const attrs = useNodeAttrs(node, "asr-el");
  const editing = useEditing();
  const icon = (
    <span className="asr-ico">
      <NodeIcon name={str(node.props.icon, "star")} />
    </span>
  );
  const link = !editing && node.props.href ? linkProps(str(node.props.href), host) : null;
  return <div {...attrs}>{link ? <a {...link}>{icon}</a> : icon}</div>;
}

function Spacer({ node }: { node: PageNode }) {
  const attrs = useNodeAttrs(node, "asr-el");
  return <div {...attrs} aria-hidden />;
}

/**
 * Tabs without script: one hidden radio per tab, then the bar of tab names (labels for the radios), then the panels;
 * the tree style sheet shows the panel of the checked radio. In the editor a name is click-to-edit and the canvas
 * checks the radio of the tab around the selected part.
 */
function TabGroup({ node }: { node: PageNode }) {
  const ctx = useContext(TreeRenderContext);
  const editing = useEditing();
  const variant = node.props.variant === "pills" ? "pills" : "underline";
  const attrs = useNodeAttrs(node, `asr-tabs asr-tabs-${variant}`);
  const tabs = (node.children ?? []).filter((c) => c.type === "tab").slice(0, MAX_TABS);
  const group = `asr-tabs-${node.id}`;
  return (
    <div {...attrs}>
      {tabs.map((t, i) => (
        <input key={t.id} type="radio" className="asr-tab-r" name={group} id={`asr-tab-${t.id}`} defaultChecked={i === 0} {...(ctx?.editor ? { "data-tab-radio": t.id } : {})} />
      ))}
      <div className="asr-tabs-bar">
        {tabs.map((t, i) => {
          const label = str(t.props.label);
          return (
            <label key={t.id} htmlFor={`asr-tab-${t.id}`} className="asr-tab-l" {...(ctx?.editor ? { "data-tab-for": t.id } : {})}>
              {editing ? (
                <SectionIdContext.Provider value={t.id}>
                  <T value={label} path={["label"]} placeholder={`Tab ${i + 1}`} />
                </SectionIdContext.Provider>
              ) : (
                label || `Tab ${i + 1}`
              )}
            </label>
          );
        })}
      </div>
      {tabs.length ? tabs.map((t) => <TabPanel key={t.id} node={t} />) : <Empty label="Empty tabs: add a tab" />}
    </div>
  );
}

function TabPanel({ node }: { node: PageNode }) {
  return (
    <div {...useNodeAttrs(node, "asr-tab")}>
      <Children nodes={node.children} empty="Drop elements here" />
    </div>
  );
}

/**
 * Accordion: on live pages each item is a <details> (opened and closed by the browser, no script; one `name` per
 * accordion when only one item may be open). The editor draws divs with click-to-edit titles; the canvas opens the item
 * around the selected part (data-open).
 */
function Accordion({ node }: { node: PageNode }) {
  const variant = node.props.variant === "lines" ? "lines" : "boxed";
  const attrs = useNodeAttrs(node, `asr-acc asr-acc-${variant}`);
  const items = (node.children ?? []).filter((c) => c.type === "accordion_item");
  const group = node.props.exclusive === true ? `asr-acc-${node.id}` : undefined;
  return (
    <div {...attrs}>
      {items.length ? items.map((item) => <AccordionItem key={item.id} node={item} group={group} />) : <Empty label="Empty accordion: add an item" />}
    </div>
  );
}

function AccordionItem({ node, group }: { node: PageNode; group?: string }) {
  const ctx = useContext(TreeRenderContext);
  const attrs = useNodeAttrs(node, "asr-acc-i");
  const title = str(node.props.title);
  const open = node.props.open === true;
  const body = (
    <div className="asr-acc-b">
      <Children nodes={node.children} empty="Drop elements here" />
    </div>
  );
  if (ctx?.editor) {
    return (
      <div {...attrs} {...(open ? { "data-open": "" } : {})} {...(group ? { "data-acc-group": group } : {})}>
        <div className="asr-acc-s">
          <SectionIdContext.Provider value={node.id}>
            <T value={title} path={["title"]} placeholder="Title" />
          </SectionIdContext.Provider>
        </div>
        {body}
      </div>
    );
  }
  return (
    <details {...attrs} open={open} name={group}>
      <summary className="asr-acc-s">{title || "Details"}</summary>
      {body}
    </details>
  );
}

function BlockNode({ node }: { node: PageNode }) {
  const ctx = useContext(TreeRenderContext)!;
  const attrs = useNodeAttrs(node, "asr-el asr-blk");
  return <div {...attrs}>{ctx.block(node)}</div>;
}

/**
 * One node of the tree and everything inside it. A part hidden until the video unlocks (docs/FUNNELS.md "Hide until the
 * video unlocks") is an empty slot until the page has it (TreeRender.gate), then drawn in its place.
 */
export function TreeNode({ node }: { node: PageNode }) {
  const ctx = useContext(TreeRenderContext);
  if (!ctx?.gate || node.hideUntilVideoUnlocks !== true) return <NodeBody node={node} />;
  const shown = ctx.gate(node);
  if (!shown) return <span data-vsl-slot={node.id} hidden />;
  if (shown === node) return <NodeBody node={node} />;
  return (
    <div data-vsl-revealed="" style={{ display: "contents" }}>
      <NodeBody node={shown} />
    </div>
  );
}

function NodeBody({ node }: { node: PageNode }) {
  switch (node.type) {
    case "section":
      return <SectionNode node={node} />;
    case "row":
      return (
        <div {...useNodeAttrs(node, "asr-row")}>
          <BgVideo node={node} />
          <Children nodes={node.children} empty="Empty row: add a column" />
        </div>
      );
    case "column":
      return (
        <div {...useNodeAttrs(node, "asr-col")}>
          <BgVideo node={node} />
          <Children nodes={node.children} empty="Drop elements here" />
        </div>
      );
    case "tab_group":
      return <TabGroup node={node} />;
    case "accordion":
      return <Accordion node={node} />;
    case "heading":
      return <Heading node={node} />;
    case "paragraph":
      return <Paragraph node={node} />;
    case "button":
      return <ButtonNode node={node} />;
    case "picture":
      return <Picture node={node} />;
    case "video_embed":
      return <VideoNode node={node} />;
    case "list":
      return <ListNode node={node} />;
    case "icon":
      return <IconNode node={node} />;
    case "spacer":
      return <Spacer node={node} />;
    default:
      return isBlockType(node.type) ? <BlockNode node={node} /> : null;
  }
}
