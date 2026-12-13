/**
 * The script the HTML page editor adds to its own preview (never to published pages; docs/CUSTOM-PAGES.md "Editing in
 * the preview"). The preview runs sandboxed with an opaque origin, so the editor can't reach into it; this script talks
 * to the editor with postMessage. In "Find in code" mode a click sends the element's place in the code
 * (`data-asr-src`, from `mapHtmlSource`); in "Edit text" mode a click on text (`data-asr-text`) lets the person type over
 * it (Enter or clicking away keeps it, Escape undoes it) and a click on an image asks for a new picture. Links and forms
 * don't work while a mode is on. It also keeps the scroll position when the preview reloads.
 */
export function htmlEditBridge(scrollY: number): string {
  return `<script>(function(){
if (window.parent === window) return;
var mode = "off", box = null, editing = null, before = "";
function post(m){ m.source = "asr-html-edit"; parent.postMessage(m, "*"); }
function find(el, text){ while (el && el.nodeType === 1) { if (el.hasAttribute("data-asr-src") && (!text || el.hasAttribute("data-asr-text") || el.tagName === "IMG")) return el; el = el.parentElement; } return null; }
function hide(){ if (box) box.style.display = "none"; }
function show(el){ if (!box) { box = document.createElement("div"); box.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #2563eb;background:rgba(37,99,235,.06);border-radius:4px"; document.documentElement.appendChild(box); } var r = el.getBoundingClientRect(); box.style.display = "block"; box.style.left = r.left + "px"; box.style.top = r.top + "px"; box.style.width = r.width + "px"; box.style.height = r.height + "px"; }
function commit(cancel){ if (!editing) return; var el = editing; editing = null; el.removeAttribute("contenteditable"); el.style.outline = ""; if (cancel) { el.innerHTML = before; return; } if (el.innerHTML === before) return; var textOnly = true; for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType !== 3) { textOnly = false; break; } post({ type: "text", id: +el.getAttribute("data-asr-src"), text: textOnly ? el.textContent : null, html: textOnly ? null : el.innerHTML }); }
function start(el){ commit(); editing = el; before = el.innerHTML; el.setAttribute("contenteditable", "true"); el.style.outline = "2px solid #2563eb"; hide(); el.focus(); }
document.addEventListener("mouseover", function(e){ if (mode === "off" || editing) return; var el = find(e.target, mode === "text"); if (el) show(el); else hide(); }, true);
document.addEventListener("click", function(e){
  if (mode === "off") return;
  if (editing && editing.contains(e.target)) { e.preventDefault(); return; }
  e.preventDefault(); e.stopPropagation();
  var el = find(e.target, mode === "text");
  if (!el) { commit(); return; }
  var id = +el.getAttribute("data-asr-src");
  if (mode === "select") return post({ type: "pick", id: id });
  if (el.tagName === "IMG") { commit(); return post({ type: "image", id: id, src: el.getAttribute("src") || "" }); }
  start(el);
}, true);
document.addEventListener("focusout", function(e){ if (editing && e.target === editing) commit(); }, true);
document.addEventListener("keydown", function(e){ if (!editing) return; if (e.key === "Escape") { e.preventDefault(); commit(true); } else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); editing.blur(); } }, true);
document.addEventListener("submit", function(e){ if (mode !== "off") e.preventDefault(); }, true);
addEventListener("message", function(e){ if (e.source !== parent) return; var d = e.data || {}; if (d.source !== "asr-html-edit-parent") return; if (d.type === "mode") { commit(); mode = d.mode; hide(); document.documentElement.style.cursor = mode === "select" ? "crosshair" : ""; } });
var t = 0; addEventListener("scroll", function(){ clearTimeout(t); t = setTimeout(function(){ post({ type: "scroll", y: Math.round(scrollY) }); }, 150); }, { passive: true });
var y = ${Math.max(0, Math.round(scrollY) || 0)}; if (y) { addEventListener("DOMContentLoaded", function(){ scrollTo(0, y); }); addEventListener("load", function(){ scrollTo(0, y); }); }
post({ type: "ready" });
})();</script>`;
}

/** The editor preview's document: the annotated page with the script at the end of the body (or the end). */
export function withEditBridge(annotated: string, scrollY: number): string {
  const script = htmlEditBridge(scrollY);
  const at = annotated.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
  return at >= 0 ? annotated.slice(0, at) + script + annotated.slice(at) : annotated + script;
}
