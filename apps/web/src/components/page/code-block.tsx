"use client";

import { useEffect, useRef, useState } from "react";
import { EmbedFrame } from "@/components/embed-frame";

/**
 * Same freedoms as website pages, but never the page's origin: the code can't reach the visitor's session or cookies.
 * Code with a video player runs on the isolated pages host, with an origin of its own (EmbedFrame).
 */
export const CODE_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation";

/** JSON that's safe inside a <script> element. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

type Tracking = Record<string, string>;

/**
 * The frame's document: the account's code, plus (on live pages) the page's tracking as window.asrTracking (the Pixel
 * event goes to the page, which has the Pixel) and the forms script in frame mode, so custom forms and pop-up buttons
 * work. A small script reports the height so the section fits its content.
 */
export type CodeTheme = { dark: boolean; serif: boolean; css?: string };

/**
 * The frame's starting styles: the page's font and text colour, some breathing room and images that fit, instead
 * of the browser's bare defaults (Times, no padding). They come first, so the account's own CSS overrides them.
 */
export function codeBaseStyle(theme: CodeTheme = { dark: false, serif: false }) {
  const font = theme.serif ? 'ui-serif,Georgia,Cambria,"Times New Roman",serif' : 'ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif';
  return `html,body{margin:0}html{overflow-x:auto;overflow-y:hidden}body{padding:32px 16px;font-family:${font};line-height:1.6;color:${theme.dark ? "#ffffff" : "#0b0b10"};-webkit-font-smoothing:antialiased}img,video{max-width:100%;height:auto}`;
}

export function codeDocument(html: string, opts: { origin: string; tracking: Tracking | null; live: boolean; theme?: CodeTheme; }): string {
  const head: string[] = ['<meta charset="utf-8">', '<meta name="viewport" content="width=device-width, initial-scale=1">', '<base target="_top">', `<style>${codeBaseStyle(opts.theme)}</style>`];
  // The page's custom CSS (already checked: it has no "<", so it can't leave the style element) reaches inside the
  // frame too, before the account's own code, whose CSS still wins (docs/FUNNELS.md "Custom CSS").
  if (opts.theme?.css) head.push(`<style data-asr-page-css>${opts.theme.css.replace(/</g, "")}</style>`);
  if (opts.live) {
    const data: Tracking = {};
    for (const [k, v] of Object.entries(opts.tracking ?? {})) if (k !== "event_id" && typeof v === "string") data[k] = v;
    head.push(
      `<script>window.asrFormsFrame=1;(function(D){function id(){try{return crypto.randomUUID()}catch(e){return 'e'+Date.now().toString(36)+Math.random().toString(36).slice(2,12)}}` +
        `function up(m){try{parent.postMessage(m,'*')}catch(e){}}` +
        `window.asrTracking={get:function(){var o={};for(var k in D)o[k]=D[k];o.event_id=id();return o},lead:function(n,e){up({type:'asr:lead',name:n,eventId:e})},track:function(){},event:function(){return null},name:function(x){return x}}})(${scriptJson(data)});</script>`,
      `<script src="${opts.origin}/forms.js"></script>`,
    );
  }
  // The frame is as tall as its content, measured again whenever anything can change it: the frame's width (a phone,
  // a rotated screen, the editor's phone preview), fonts and images loading, and the code changing its own content.
  // The content's height comes from the body's own box and its children, never from html or the frame's viewport:
  // those are at least as tall as the frame, so the frame could grow but never shrink back (a gap underneath).
  // Heights in vh units are the frame's own height in here, so an element with "min-height:100vh" would keep the
  // frame from shrinking (or, with padding, grow it without end). When the code uses them, such an element counts
  // only as tall as what's inside it.
  const vh = /\d\s*(?:d|s|l)?v(?:h|min|max)\b/i.test(html) ? 1 : 0;
  const height =
    `<script>(function(V){var D=document,E=D.documentElement,l=-1,q=0,g=0,n=0,W=innerWidth;` +
    "function px(v){return parseFloat(v)||0}" +
    "function skip(x,s){return /^(SCRIPT|STYLE|LINK|META|TEMPLATE)$/.test(x.tagName)||s.display==='none'||s.position==='fixed'}" +
    "function txt(x){var g=D.createRange();g.selectNodeContents(x);return g.getBoundingClientRect().bottom}" +
    "function ext(x,d){var s=getComputedStyle(x);if(skip(x,s))return 0;var r=x.getBoundingClientRect(),b=r.bottom,k,c;" +
    "if(V&&d<6&&x.firstChild&&r.height>=innerHeight-1){c=r.top+px(s.paddingTop)+px(s.borderTopWidth);for(k=x.firstChild;k;k=k.nextSibling)c=Math.max(c,k.nodeType===1?ext(k,d+1):k.nodeType===3&&/\\S/.test(k.nodeValue)?txt(k):0);b=c+px(s.paddingBottom)+px(s.borderBottomWidth)}" +
    "return b+px(s.marginBottom)}" +
    "function m(){var b=D.body;if(!b)return 0;var y=window.scrollY||0,c=getComputedStyle(b),r=b.getBoundingClientRect(),k=b.children,i," +
    "h=V?r.top+px(c.paddingTop)+px(c.borderTopWidth):r.bottom-px(c.paddingBottom)-px(c.borderBottomWidth);" +
    "if(!V)h=Math.max(h,r.top+b.scrollHeight-px(c.paddingBottom)+px(c.borderTopWidth));" +
    "for(i=0;i<k.length;i++)h=Math.max(h,ext(k[i],0));return Math.ceil(h+y+px(c.paddingBottom)+px(c.borderBottomWidth)+px(c.marginBottom))}" +
    // Never more than 10 growths in a row in quick succession: code that sizes itself from the frame can't run away.
    "function s(){q=0;var h=m(),z=Date.now();if(h<1||Math.abs(h-l)<1)return;if(h>l){n=z-g<600?n+1:0;g=z;if(n>10)return}else n=0;l=h;try{parent.postMessage({type:'asr:code:height',height:h},'*')}catch(e){}}" +
    "function t(){if(!q)q=requestAnimationFrame(s)}" +
    "var o=null;try{o=new ResizeObserver(t)}catch(e){}" +
    "function w(){if(!o||!D.body)return;o.observe(E);o.observe(D.body);for(var k=D.body.children,i=0;i<k.length;i++)o.observe(k[i])}" +
    "function z(){if(innerWidth!==W){W=innerWidth;n=0}t()}" +
    "w();addEventListener('resize',z);addEventListener('orientationchange',z);addEventListener('load',function(){w();t()});" +
    "D.addEventListener('load',t,true);try{new MutationObserver(function(){w();t()}).observe(D.body,{childList:true,subtree:true,attributes:true,characterData:true})}catch(e){}" +
    "try{D.fonts.ready.then(t);D.fonts.addEventListener('loadingdone',t)}catch(e){}" +
    `setInterval(s,1000);s()})(${vh});</script>`;
  // Last, so it wins over the code's own CSS: html and body hug the content. "height:100%" or "min-height:100vh" on
  // them would otherwise make the content as tall as the frame, so it could never shrink.
  const fit = "<style data-asr-fit>html,body{height:auto!important;min-height:0!important;max-height:none!important}</style>";
  return `<!doctype html><html><head>${head.join("")}</head><body>${html}${fit}${height}</body></html>`;
}

/** A custom code section (docs/CUSTOM-PAGES.md): sandboxed, as tall as its content. */
export function CodeBlock({ html, editing, theme }: { html: string; editing: boolean; theme?: CodeTheme }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(160);
  const [doc, setDoc] = useState<string | null>(null);
  const dark = theme?.dark ?? false;
  const serif = theme?.serif ?? false;
  const css = theme?.css ?? "";

  useEffect(() => {
    let tracking: Tracking | null = null;
    try {
      const t = (window as unknown as { asrTracking?: { get?: () => Tracking } }).asrTracking;
      tracking = t?.get?.() ?? null;
    } catch {
      tracking = null;
    }
    setDoc(codeDocument(html, { origin: window.location.origin, tracking, live: !editing, theme: { dark, serif, css } }));
  }, [html, editing, dark, serif, css]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow) return;
      const m = e.data as { type?: unknown; height?: unknown };
      if (m && m.type === "asr:code:height" && typeof m.height === "number") setHeight(Math.max(20, Math.min(Math.ceil(m.height), 20_000)));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <section>
      {doc !== null ? (
        <EmbedFrame
          frameRef={ref}
          data-asr-code=""
          title="Custom section"
          sandbox={CODE_SANDBOX}
          html={doc}
          style={{ height, width: "100%", maxWidth: "100%" }}
          className={`block w-full border-0 ${editing ? "pointer-events-none" : ""}`}
        />
      ) : (
        <div style={{ height, width: "100%" }} />
      )}
    </section>
  );
}
