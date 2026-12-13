import type { ResolvedLink, ResolvedSiteChrome } from "@asr/core";

/**
 * A website's shared header and footer (docs/FUNNELS.md "Websites"): plain HTML and CSS (the phone menu is a checkbox
 * toggle), so it adds no JavaScript to a published page. Also used by the menu editor's preview.
 */

const safeColor = (c: string | null | undefined) => (c && /^#[0-9a-f]{3,8}$/i.test(c) ? c : "#2563eb");
const safeImage = (u: string | null | undefined) => (u && /^https:\/\/[^\s"'<>()]+$/i.test(u) ? u : null);

function A({ l, className }: { l: ResolvedLink; className?: string }) {
  return (
    <a href={l.href} className={className} aria-current={l.active ? "page" : undefined} {...(l.newTab ? { target: "_blank", rel: "noopener" } : {})}>
      {l.label}
    </a>
  );
}

function css(primary: string, dark: boolean) {
  const fg = dark ? "#f4f4f5" : "#18181b";
  const muted = dark ? "#a1a1aa" : "#52525b";
  const bg = dark ? "#09090b" : "#ffffff";
  const line = dark ? "#27272a" : "#e4e4e7";
  return `
.asr-site-h{position:sticky;top:0;z-index:40;background:${bg};border-bottom:1px solid ${line};color:${fg};font:inherit}
.asr-site-in{max-width:1200px;margin:0 auto;padding:0 20px;display:flex;align-items:center;gap:24px;min-height:64px}
.asr-site-logo{display:flex;align-items:center;gap:10px;font-weight:700;font-size:18px;color:${fg};text-decoration:none;flex-shrink:0}
.asr-site-logo img{max-height:40px;width:auto;display:block}
.asr-site-nav{display:flex;align-items:center;gap:4px;margin-left:auto}
.asr-site-nav>ul{display:flex;align-items:center;gap:4px;list-style:none;margin:0;padding:0}
.asr-site-nav li{position:relative}
.asr-site-nav a,.asr-site-nav .asr-site-p{display:block;padding:8px 12px;border-radius:8px;color:${fg};text-decoration:none;font-size:15px;white-space:nowrap}
.asr-site-nav a:hover,.asr-site-nav a[aria-current=page]{color:${primary}}
.asr-site-sub{display:none;position:absolute;left:0;top:100%;min-width:200px;background:${bg};border:1px solid ${line};border-radius:10px;padding:6px;list-style:none;margin:0;box-shadow:0 10px 30px rgba(0,0,0,.12)}
.asr-site-nav li:hover>.asr-site-sub,.asr-site-nav li:focus-within>.asr-site-sub{display:block}
.asr-site-cta{display:inline-block;margin-left:8px;padding:9px 18px;border-radius:9999px;background:${primary};color:#fff !important;font-weight:600;text-decoration:none;white-space:nowrap}
.asr-site-t,.asr-site-tl{display:none}
@media (max-width:860px){
.asr-site-tl{display:block;margin-left:auto;cursor:pointer;padding:8px;color:${fg}}
.asr-site-tl span{display:block;width:22px;height:2px;background:currentColor;margin:5px 0}
.asr-site-nav{display:none;position:absolute;left:0;right:0;top:64px;background:${bg};border-bottom:1px solid ${line};flex-direction:column;align-items:stretch;padding:8px 20px 16px}
.asr-site-nav>ul{flex-direction:column;align-items:stretch}
.asr-site-sub{display:block;position:static;border:0;box-shadow:none;padding:0 0 0 14px}
.asr-site-t:checked~.asr-site-nav{display:flex}
.asr-site-cta{margin:8px 0 0;text-align:center}
}
.asr-site-f{background:${dark ? "#09090b" : "#fafafa"};border-top:1px solid ${line};color:${muted};font:inherit;font-size:14px}
.asr-site-f .asr-site-in{flex-direction:column;align-items:flex-start;gap:12px;padding-top:28px;padding-bottom:28px}
.asr-site-f ul{display:flex;flex-wrap:wrap;gap:6px 20px;list-style:none;margin:0;padding:0}
.asr-site-f a{color:${fg};text-decoration:none}
.asr-site-f a:hover{color:${primary}}
.asr-site-f p{margin:0;white-space:pre-line}
`;
}

export function SiteHeader({ chrome }: { chrome: ResolvedSiteChrome }) {
  const primary = safeColor(chrome.theme.primaryColor);
  const logo = safeImage(chrome.theme.logoUrl);
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: css(primary, chrome.theme.style === "dark") }} />
      <header className="asr-site-h" data-site-header>
        <div className="asr-site-in" style={{ position: "relative" }}>
          <a href={chrome.homeHref} className="asr-site-logo">
            {logo ? <img src={logo} alt={chrome.name} /> : chrome.name}
          </a>
          <input type="checkbox" id="asr-site-menu" className="asr-site-t" aria-label="Menu" />
          <label htmlFor="asr-site-menu" className="asr-site-tl" aria-hidden="true">
            <span />
            <span />
            <span />
          </label>
          <nav className="asr-site-nav" aria-label="Main">
            <ul>
              {chrome.nav.map((item, i) => (
                <li key={i}>
                  {item.href === "#" && item.children.length ? <span className="asr-site-p">{item.label} ▾</span> : <A l={item} />}
                  {item.children.length ? (
                    <ul className="asr-site-sub">
                      {item.children.map((c, j) => (
                        <li key={j}>
                          <A l={c} />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
            {chrome.cta ? <A l={chrome.cta} className="asr-site-cta" /> : null}
          </nav>
        </div>
      </header>
    </>
  );
}

export function SiteFooter({ chrome }: { chrome: ResolvedSiteChrome }) {
  const menu = chrome.footer.showMenu ? chrome.nav.flatMap((i) => [...(i.href === "#" ? [] : [i]), ...i.children]) : [];
  const links = [...menu, ...chrome.footer.links];
  return (
    <footer className="asr-site-f" data-site-footer>
      <div className="asr-site-in">
        {links.length ? (
          <ul>
            {links.map((l, i) => (
              <li key={i}>
                <A l={l} />
              </li>
            ))}
          </ul>
        ) : null}
        <p>{chrome.footer.text || `© ${new Date().getFullYear()} ${chrome.name}`}</p>
      </div>
    </footer>
  );
}
