/**
 * The script Build with AI adds to a custom HTML page's draft preview (`/preview/<account>/<page>/html?pt=…&bridge=1`,
 * docs/AI-BUILDER.md "Preview"). The page runs sandboxed (opaque origin), so the builder can't reach into it: this script
 * tells the builder where the person scrolled (kept across reloads with `#asr-y=<px>`) and, while "Select element" is
 * on, outlines what the pointer is over and sends the clicked element (a label, a CSS path and its HTML) instead of
 * following links or submitting forms. It only sends what the page itself shows; it reads nothing else.
 */
export const BUILD_BRIDGE_SCRIPT = `<script>(function(){
if (window.parent === window) return;
var on = false, box = null;
function post(m){ m.source = "asr-build"; parent.postMessage(m, "*"); }
function label(el){ var t = (el.innerText || el.getAttribute("alt") || el.getAttribute("placeholder") || el.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 60); return el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (t ? ' "' + t + '"' : ""); }
function path(el){ var p = []; while (el && el.nodeType === 1 && el !== document.body && p.length < 8) { var s = el.tagName.toLowerCase(); if (el.id) { p.unshift(s + "#" + el.id); break; } var i = 1, x = el; while ((x = x.previousElementSibling)) if (x.tagName === el.tagName) i++; p.unshift(s + ":nth-of-type(" + i + ")"); el = el.parentElement; } return p.join(" > "); }
function show(el){ if (!box) { box = document.createElement("div"); box.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #7c3aed;background:rgba(124,58,237,.08);border-radius:4px"; document.documentElement.appendChild(box); } var r = el.getBoundingClientRect(); box.style.display = "block"; box.style.left = r.left + "px"; box.style.top = r.top + "px"; box.style.width = r.width + "px"; box.style.height = r.height + "px"; }
document.addEventListener("mouseover", function(e){ if (on && e.target && e.target.nodeType === 1) show(e.target); }, true);
document.addEventListener("click", function(e){ if (!on) return; e.preventDefault(); e.stopPropagation(); var el = e.target; if (!el || el.nodeType !== 1) return; post({ type: "selected", label: label(el), path: path(el), html: el.outerHTML.slice(0, 6000) }); }, true);
document.addEventListener("submit", function(e){ if (on) e.preventDefault(); }, true);
addEventListener("message", function(e){ if (e.source !== parent) return; var d = e.data || {}; if (d.source !== "asr-build-parent") return; if (d.type === "select") { on = !!d.on; if (!on && box) box.style.display = "none"; document.documentElement.style.cursor = on ? "crosshair" : ""; } });
var t = 0; addEventListener("scroll", function(){ clearTimeout(t); t = setTimeout(function(){ post({ type: "scroll", y: Math.round(scrollY) }); }, 150); }, { passive: true });
var m = /asr-y=(\\d+)/.exec(location.hash); if (m) addEventListener("load", function(){ scrollTo(0, +m[1]); });
post({ type: "ready" });
})();</script>`;
