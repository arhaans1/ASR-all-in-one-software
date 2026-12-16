"use client";

import { useEffect, useRef, useState } from "react";

/** Same freedoms as website pages, but never the page's origin: the code can't reach the visitor's session or cookies. */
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
  return `html,body{margin:0}body{padding:32px 16px;font-family:${font};line-height:1.6;color:${theme.dark ? "#ffffff" : "#0b0b10"};-webkit-font-smoothing:antialiased}img,video{max-width:100%;height:auto}`;
}

export function codeDocument(html: string, opts: { origin: string; tracking: Tracking | null; live: boolean; theme?: CodeTheme }): string {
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
  const height =
    "<script>(function(){var l=0;function s(){var h=Math.ceil(Math.max(document.body?document.body.scrollHeight:0,document.documentElement.offsetHeight));if(Math.abs(h-l)<2)return;l=h;try{parent.postMessage({type:'asr:code:height',height:h},'*')}catch(e){}}" +
    "addEventListener('load',s);try{new ResizeObserver(s).observe(document.body)}catch(e){setInterval(s,1000)}s()})();</script>";
  return `<!doctype html><html><head>${head.join("")}</head><body>${html}${height}</body></html>`;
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
        <iframe
          ref={ref}
          data-asr-code=""
          title="Custom section"
          sandbox={CODE_SANDBOX}
          srcDoc={doc}
          style={{ height }}
          className={editing ? "pointer-events-none block w-full border-0" : "block w-full border-0"}
        />
      ) : (
        <div style={{ height }} />
      )}
    </section>
  );
}
