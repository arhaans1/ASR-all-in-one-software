import { STANDARD_META_EVENTS } from "./meta-event-schema";
import { PAGE_KEYS } from "./tracking";
import { META_SOURCE, TOUCH_ALIASES, TOUCH_KEYS } from "./tracking-fields";

/**
 * The forms script (`/forms.js`, docs/CUSTOM-PAGES.md). One <script src=".../forms.js" defer> on any page:
 *
 * - `<form data-asr-form="<form id>">`: a custom-designed form submits into one of our forms (headless route).
 *   Steps with `data-asr-step` (buttons `data-asr-next` / `data-asr-back`), errors in `data-asr-error="<input name>"`,
 *   a thank-you block with `data-asr-success`. Emails and phones are checked as people leave the field.
 * - `data-asr-popup="<form id>"` on any button or link (or `href="#popup:<form id>"`): opens the form in a pop-up.
 *   `data-asr-popup="#some-id"` opens an element of the page (e.g. a custom form) in the pop-up instead.
 * - `<div data-asr-embed="<form id>"></div>`: the form inline, its height following its content.
 * - Pop-ups and embeds send the page's look along (background, heading colour, font and the main button's colours,
 *   border, shadow and corners): a form whose theme has "Match page" on takes it (docs/FORMS.md "Design"). The pop-up's
 *   box takes the form's background and fits the form's height.
 *
 * Tracking: on our pages it uses the page's tracker (window.asrTracking). On outside pages it keeps its own: the first
 * and latest ad visit (utm_*, fbclid, gclid…), the landing page and first referrer in localStorage, Meta's _fbc (from
 * fbclid) and _fbp cookies, and a visitor id. Every submission and pop-up carries them, and the browser Pixel event
 * fires with the submission's event id so Meta counts it once with the Conversions API copy.
 *
 * Everything is plain ES5 so it runs in old browsers; it never throws into the page.
 */
export function formsScript(origin: string): string {
  const cfg = { o: origin.replace(/\/+$/, ""), t: TOUCH_KEYS, a: TOUCH_ALIASES, m: META_SOURCE.source, k: PAGE_KEYS, s: STANDARD_META_EVENTS };
  const json = JSON.stringify(cfg).replace(/</g, "\\u003c");
  return `/* ASR forms: docs at ${cfg.o.replace(/\*\//g, "")}/ (custom pages) */
(function(w,d,C){'use strict';
if(w.asrForms)return;
var S=d.currentScript,O=C.o,F=!!w.asrFormsFrame;try{if(S&&S.src)O=new URL(S.src).origin}catch(e){}
var U=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uid(){try{return crypto.randomUUID()}catch(e){return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g,function(){return (Math.random()*16|0).toString(16)})}}
function ls(k,v){try{if(v===undefined){var r=localStorage.getItem(k);return r?JSON.parse(r):null}localStorage.setItem(k,JSON.stringify(v))}catch(e){return null}}
function ss(k,v){try{if(v===undefined)return sessionStorage.getItem(k);sessionStorage.setItem(k,v)}catch(e){return null}}
function ck(n){try{var m=d.cookie.match(new RegExp('(?:^|; )'+n+'=([^;]*)'));return m?decodeURIComponent(m[1]):''}catch(e){return ''}}
function up(m){try{w.parent.postMessage(m,'*')}catch(e){}}
function setCk(n,v){try{d.cookie=n+'='+v+'; path=/; max-age='+(90*86400)+'; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'')}catch(e){}}
function here(){return w.asrFrame&&w.asrFrame.url||location.href}
function cut(v,n){v=v==null?'':String(v);return v.length>n?'':v}
// ── Tracking on outside pages (our pages have window.asrTracking) ──
var T=null;
function own(){
  if(T)return T;
  var st=ls('asr_t')||{},q;try{q=new URL(location.href).searchParams}catch(e){q=null}
  var touch={},has=false;
  // Parameter names ignoring case, Meta's own names too (campaign_id → utm_campaign_id…), like the server (parseTouch).
  if(q){var low={};try{q.forEach(function(v,k){k=String(k).toLowerCase();v=cut(String(v).replace(/^\\s+|\\s+$/g,''),300);if(!(k in low)&&v&&v.indexOf('{{')<0&&!/^(undefined|null|none|nan)$/i.test(v))low[k]=v})}catch(e){}
  for(var i=0;i<C.t.length;i++)if(low[C.t[i]]){touch[C.t[i]]=low[C.t[i]];has=true}
  for(var a in C.a)if(low[a]&&!touch[C.a[a]]){touch[C.a[a]]=low[a];has=true}
  // A Facebook / Instagram ad's set and ad names come in utm_term and utm_content (fillMetaAdNames).
  if(has&&(new RegExp(C.m,'i').test(touch.utm_source||'')||/^(fb|ig|msg|an)$/i.test(touch.site_source_name||''))){if(!touch.utm_adset&&touch.utm_term)touch.utm_adset=touch.utm_term;if(!touch.utm_ad&&touch.utm_content)touch.utm_ad=touch.utm_content}}
  if(has){if(!st.f)st.f=touch;st.l=touch}
  var first=!st.lp&&!st.ir;
  if(!st.lp)st.lp=cut(location.href,1000);
  if(!st.ir&&d.referrer){try{if(new URL(d.referrer).host!==location.host)st.ir=cut(d.referrer,1000)}catch(e){}}
  if(!st.ir&&first)st.ir='direct';
  if(!st.v||!U.test(st.v))st.v=uid();
  ls('asr_t',st);
  var now=Date.now(),fbc=ck('_fbc'),fbp=ck('_fbp');
  if(touch.fbclid&&(!fbc||fbc.split('.').slice(3).join('.')!==touch.fbclid)){fbc='fb.1.'+now+'.'+touch.fbclid;setCk('_fbc',fbc)}
  if(!fbp){fbp='fb.1.'+now+'.'+String(Math.random()).slice(2,12);setCk('_fbp',fbp)}
  var sid=ss('asr_sid');if(!sid||!U.test(sid)){sid=uid();ss('asr_sid',sid)}
  var o={};
  var l=st.l||{},f=st.f||{};
  for(var j=0;j<C.t.length;j++){var k=C.t[j];if(l[k])o[k]=l[k];if(f[k])o['first_'+k]=f[k]}
  if(fbc)o.fbc=fbc;if(fbp)o.fbp=fbp;
  o.landing_page_url=st.lp;if(st.ir)o.initial_referrer=st.ir;o.visitor_id=st.v;o.session_id=sid;
  T=o;return o;
}
function tracking(){
  var t=w.asrTracking,o={};
  if(t&&typeof t.get==='function'){try{o=t.get()||{}}catch(e){o={}}}
  else{var b=own();for(var k in b)o[k]=b[k];o.event_source_url=cut(here(),1000)}
  if(!o.event_id)o.event_id=uid();
  return o;
}
function b64(o){try{return btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'')}catch(e){return ''}}
// The browser copy of the server's event: same event id, so Meta counts it once.
function pixel(name,eid){
  // null: the form's reply says no event (the person's repeat Lead in the same funnel).
  if(!eid||name===null)return;name=name||'Lead';
  try{var t=w.asrTracking;if(t&&typeof t.lead==='function'){t.lead(name,eid);return}
  if(typeof w.fbq==='function')w.fbq(C.s.indexOf(name)>=0?'track':'trackCustom',name,{},{eventID:eid})}catch(e){}
}
function go(url){
  var u;try{u=new URL(url,O)}catch(e){return false}
  if(u.protocol!=='https:'&&u.protocol!=='http:')return false;
  if(F){up({type:'asr:navigate',url:u.href});return true}
  // A custom page in its frame on the isolated pages host: the whole window goes there.
  if(w.asrFrame)return w.asrFrame.go(u.href);
  try{(w.top||w).location.href=u.href}catch(e){w.location.href=u.href}
  return true;
}
function emit(el,name,detail){try{el.dispatchEvent(new CustomEvent(name,{bubbles:true,detail:detail}))}catch(e){}}
// ── Custom forms: <form data-asr-form="<id>"> ──
function q(el,s){return Array.prototype.slice.call(el.querySelectorAll(s))}
function errSlot(f,name){
  var s=q(f,'[data-asr-error]').filter(function(x){return x.getAttribute('data-asr-error')===name})[0];
  if(s)return s;
  var inp=f.querySelector('[name="'+String(name).replace(/["\\\\]/g,'')+'"]');
  if(!inp)return null;
  s=d.createElement('div');s.className='asr-error';s.setAttribute('data-asr-error',name);s.setAttribute('data-asr-auto','');s.setAttribute('role','alert');
  s.style.cssText='color:#dc2626;font-size:13px;margin-top:4px';
  var at=inp.closest('label')||inp;at.parentNode.insertBefore(s,at.nextSibling);return s;
}
function showErr(f,name,msg){
  var s=errSlot(f,name);if(s){s.textContent=msg||'';s.hidden=!msg}
  q(f,'[name="'+String(name).replace(/["\\\\]/g,'')+'"]').forEach(function(i){if(msg)i.setAttribute('aria-invalid','true');else i.removeAttribute('aria-invalid')});
}
function general(f,msg){
  var s=f.querySelector('[data-asr-error=""]')||f.querySelector('[data-asr-message]');
  if(!s){s=d.createElement('div');s.setAttribute('data-asr-error','');s.setAttribute('role','alert');s.style.cssText='color:#dc2626;font-size:14px;margin:8px 0';f.insertBefore(s,f.firstChild)}
  s.textContent=msg||'';s.hidden=!msg;
}
// "AI answer check" (docs/FORMS.md): while it runs, [data-asr-reviewing] in the form (or a line of ours by the button).
function reviewing(f,on){
  var s=f.querySelector('[data-asr-reviewing]');
  if(!s){if(!on)return;s=d.createElement('div');s.setAttribute('data-asr-reviewing','');s.setAttribute('role','status');s.style.cssText='margin:12px 0;text-align:center;font-size:15px';s.textContent='Your application is being reviewed\u2026';f.appendChild(s)}
  s.hidden=!on;
}
// Their pass to the booking page: kept for the tab, and calendars on this page open with it.
function pass(t){if(typeof t!=='string'||!/^[0-9A-Za-z._-]{40,200}$/.test(t))return;ss('asr_c',t);try{w.dispatchEvent(new CustomEvent('asr:pass',{detail:t}))}catch(e){}}
function clear(f){q(f,'[data-asr-error]').forEach(function(s){s.textContent='';s.hidden=true});q(f,'[aria-invalid]').forEach(function(i){i.removeAttribute('aria-invalid')})}
function steps(f){return q(f,'[data-asr-step]')}
function show(f,i){
  var all=steps(f);if(!all.length)return;
  i=Math.max(0,Math.min(i,all.length-1));f._asrStep=i;
  all.forEach(function(s,n){s.hidden=n!==i;s.setAttribute('aria-hidden',n!==i?'true':'false')});
  f.setAttribute('data-asr-current',String(i+1));
  f.style.setProperty('--asr-progress',Math.round((i+1)/all.length*100)+'%');
  q(f,'[data-asr-progress]').forEach(function(p){if(p.getAttribute('data-asr-progress')==='bar')p.style.width=Math.round((i+1)/all.length*100)+'%';else p.textContent='Step '+(i+1)+' of '+all.length});
  q(f,'[data-asr-back]').forEach(function(b){b.hidden=i===0});
  q(f,'[data-asr-next]').forEach(function(b){b.hidden=i===all.length-1});
  q(f,'[type=submit],button:not([type])').forEach(function(b){if(!b.hasAttribute('data-asr-next')&&!b.hasAttribute('data-asr-back')&&!b.closest('[data-asr-step]'))b.hidden=i!==all.length-1});
}
function stepOk(f){
  var all=steps(f),s=all.length?all[f._asrStep||0]:f,ok=true,first=null;
  q(s,'input,select,textarea').forEach(function(i){if(i.willValidate&&!i.checkValidity()){ok=false;showErr(f,i.name,i.validationMessage||'This field is required.');if(!first)first=i}});
  if(first)try{first.focus()}catch(e){}
  var bad=q(s,'[data-asr-bad]');if(bad.length){ok=false;try{bad[0].focus()}catch(e){}}
  return ok;
}
function collect(f){
  var o={},hp='';
  q(f,'input,select,textarea').forEach(function(i){
    var n=i.name;if(!n||i.disabled||i.type==='file'||i.type==='submit'||i.type==='button'||i.type==='reset')return;
    if(n==='_hp'||n==='company_website'){hp=hp||i.value;return}
    if((i.type==='checkbox'||i.type==='radio')&&!i.checked){if(i.type==='checkbox'&&!(n in o))o[n]='';return}
    var vals=i.tagName==='SELECT'&&i.multiple?q(i,'option').filter(function(x){return x.selected}).map(function(x){return x.value}):[i.value];
    vals.forEach(function(v){if(o[n]===undefined||o[n]==='')o[n]=v;else if(Array.isArray(o[n]))o[n].push(v);else o[n]=[o[n],v]});
  });
  return {fields:o,hp:hp};
}
function checkField(f,id,i){
  var kind=i.type==='email'||/^(e_?mail|email_address)$/i.test(i.name)?'email':i.type==='tel'||/^(phone|mobile|whatsapp|phone_number|mobile_number)$/i.test(i.name)?'phone':'';
  if(!kind||!i.value.trim())return;
  var cc=f.querySelector('[name="'+i.name+'_country"]')||f.querySelector('[name=country_code]');
  var v=i.value.trim();
  fetch(O+'/api/forms/'+id+'/check',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:i.name,value:v,country:cc?cc.value:''})})
  .then(function(r){return r.ok?r.json():{ok:true}}).then(function(j){
    if(i.value.trim()!==v)return;
    if(j&&j.ok===false){i.setAttribute('data-asr-bad','');showErr(f,i.name,j.error||'Please check this.')}else{i.removeAttribute('data-asr-bad');showErr(f,i.name,'')}
  }).catch(function(){});
}
function wire(f){
  if(f._asr)return;var id=f.getAttribute('data-asr-form');if(!U.test(id||''))return;f._asr=1;
  f.setAttribute('novalidate','');
  if(!f.querySelector('[name=_hp]')){var h=d.createElement('input');h.type='text';h.name='_hp';h.tabIndex=-1;h.autocomplete='off';h.setAttribute('aria-hidden','true');h.style.cssText='position:absolute;left:-9999px;width:1px;height:1px;opacity:0';f.appendChild(h)}
  // Hidden inputs named after tracking keys get this visit's values (pages that read them themselves).
  var t=tracking();q(f,'input[type=hidden]').forEach(function(i){if(C.k.indexOf(i.name)>=0&&!i.value&&t[i.name])i.value=t[i.name]});
  // Hidden inputs with data-asr-param="coupon" take ?coupon= from the address.
  try{var sp=new URL(location.href).searchParams;q(f,'[data-asr-param]').forEach(function(i){var v=sp.get(i.getAttribute('data-asr-param'));if(v&&!i.value)i.value=v})}catch(e){}
  show(f,0);
  f.addEventListener('click',function(e){
    var b=e.target&&e.target.closest?e.target.closest('[data-asr-next],[data-asr-back]'):null;if(!b||!f.contains(b))return;
    e.preventDefault();clear(f);
    if(b.hasAttribute('data-asr-back'))show(f,(f._asrStep||0)-1);else if(stepOk(f))show(f,(f._asrStep||0)+1);
  });
  f.addEventListener('focusout',function(e){var i=e.target;if(i&&i.name&&i.tagName==='INPUT')checkField(f,id,i)});
  f.addEventListener('input',function(e){var i=e.target;if(i&&i.name){i.removeAttribute('data-asr-bad');showErr(f,i.name,'')}});
  f.addEventListener('submit',function(e){
    e.preventDefault();if(f._asrBusy)return;clear(f);
    var all=steps(f);
    if(!stepOk(f))return;
    if(all.length&&(f._asrStep||0)<all.length-1){show(f,(f._asrStep||0)+1);return}
    var c=collect(f),tr=tracking();
    for(var k in c.fields)if(C.k.indexOf(k)>=0&&typeof c.fields[k]==='string'&&c.fields[k]&&!tr[k])tr[k]=c.fields[k];
    var btns=q(f,'[type=submit],button:not([type])');
    f._asrBusy=1;f.setAttribute('data-asr-loading','');btns.forEach(function(b){b.disabled=true});
    var meta={page:cut(here(),300)};if(d.referrer)meta.referrer=d.referrer.slice(0,300);
    // With the AI answer check on, the answer takes a few seconds: say so meanwhile (the form is asked once whether it is).
    var sent=1;
    if(f._asrAi===undefined)fetch(O+'/api/forms/'+id+'/check',{method:'POST',headers:{'content-type':'application/json'},body:'{"name":"","value":""}'}).then(function(r){return r.ok?r.json():{}}).then(function(v){f._asrAi=!!v.review;if(sent)reviewing(f,f._asrAi)}).catch(function(){});
    else reviewing(f,f._asrAi);
    fetch(O+'/api/forms/'+id+'/headless',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fields:c.fields,tracking:tr,meta:meta,hp:c.hp,review:f._asrReview||undefined})})
    .then(function(r){return r.json().catch(function(){return {}}).then(function(j){return {ok:r.ok,j:j}})})
    .then(function(x){
      var j=x.j||{};sent=0;reviewing(f,false);
      if(x.ok&&j.ok){
        pass(j.pass);
        pixel(j.metaEvent,j.eventId||tr.event_id);
        emit(f,'asr:submitted',{formId:id,eventId:j.eventId,redirectUrl:j.redirectUrl||null});
        if(j.redirectUrl&&go(j.redirectUrl))return;
        var ok=f.querySelector('[data-asr-success]')||q(d,'[data-asr-success]').filter(function(s){return s.getAttribute('data-asr-success')===id})[0];
        if(ok){ok.hidden=false;ok.style.display='';if(!f.contains(ok))f.hidden=true;else q(f,'[data-asr-step]').concat(q(f,'input,select,textarea,button')).forEach(function(n){if(!ok.contains(n))n.hidden=true})}
        else{var m=d.createElement('div');m.setAttribute('role','status');m.className='asr-success';m.style.cssText='padding:24px;text-align:center;font-size:18px';m.textContent=j.successMessage||'Thank you!';f.parentNode.replaceChild(m,f)}
        return;
      }
      var errs=j.errors||{},names=Object.keys(errs),rv=j.review;
      if(rv){
        f._asrReview=rv.token||'';
        if(rv.metaEvent)pixel(rv.metaEvent,rv.eventId);
        emit(f,'asr:review',{formId:id,final:!!rv.final,message:rv.message,errors:errs,fixesLeft:rv.fixesLeft});
        if(rv.final){var no=d.createElement('div');no.setAttribute('role','status');no.className='asr-final';no.style.cssText='padding:24px;text-align:center;font-size:18px';no.textContent=rv.message;f.parentNode.replaceChild(no,f);return}
      }
      names.forEach(function(n){showErr(f,n,errs[n])});
      if(names.length){
        var at=all.map(function(s,n){return names.some(function(nm){return s.querySelector('[name="'+nm.replace(/["\\\\]/g,'')+'"]')})?n:-1}).filter(function(n){return n>=0})[0];
        if(at!==undefined)show(f,at);
        var unknown=names.filter(function(n){return !f.querySelector('[name="'+n.replace(/["\\\\]/g,'')+'"]')});
        general(f,unknown.length?unknown.map(function(n){return errs[n]}).join(' '):(j.error||''));
      }else general(f,j.error||'Something went wrong. Please try again.');
      emit(f,'asr:error',{formId:id,error:j.error,errors:errs});
    })
    .catch(function(){general(f,"Couldn't send. Check your connection and try again.")})
    .then(function(){sent=0;reviewing(f,false);f._asrBusy=0;f.removeAttribute('data-asr-loading');btns.forEach(function(b){b.disabled=false})});
  });
}
// ── Pop-ups and embeds (our hosted form in an iframe) ──
// The page's look, for forms with "Match page" on: computed colours as hex, the font, the main button's style.
function hx(c){var m=String(c||'').match(/^rgba?\\((\\d+(?:\\.\\d+)?)[,\\s]+(\\d+(?:\\.\\d+)?)[,\\s]+(\\d+(?:\\.\\d+)?)(?:[,\\s\\/]+([\\d.]+)(%?))?\\)$/);if(!m)return '';
  var a=m[4]===undefined?1:parseFloat(m[4])/(m[5]?100:1);if(!(a>=0.05))return '';
  function h(n){n=Math.max(0,Math.min(255,Math.round(+n))).toString(16);return n.length<2?'0'+n:n}
  return '#'+h(m[1])+h(m[2])+h(m[3])+(a<0.995?h(a*255):'')}
function cs(el){try{return el&&el.nodeType===1?w.getComputedStyle(el):null}catch(e){return null}}
function bgAt(el){for(;el&&el.nodeType===1;el=el.parentElement){var s=cs(el),c=s&&hx(s.backgroundColor);if(c&&c.length===7)return c}return ''}
function solid(el){var s=cs(el),c=s&&hx(s.backgroundColor);return !!c&&c.length===7&&c!=='#ffffff'&&!(el.closest&&el.closest('[data-asr-overlay]'))}
function cta(at){var c=at&&at.closest?at.closest('a,button,[role=button]'):null;if(c&&solid(c))return c;
  var l=q(d,'button,[role=button],input[type=submit],a[class*=btn],a[class*=button],a[class*=cta]');for(var i=0;i<l.length&&i<80;i++)if(solid(l[i]))return l[i];return null}
function look(at,popup){var o={};try{
  o.bg=(popup?bgAt(d.body):bgAt(at))||'#ffffff';
  var sec=at&&at.closest?at.closest('section,main,article'):null,hd=(sec&&sec.querySelector('h1,h2,h3'))||d.querySelector('h1,h2,h3');
  var t=cs(hd||d.body);if(t)o.tx=hx(t.color);
  var f=cs(at||d.body);if(f)o.ff=String(f.fontFamily||'').slice(0,200);
  var b=cta(at),s=cs(b);if(s){o.bb=hx(s.backgroundColor);o.bt=hx(s.color);o.bw=parseFloat(s.borderTopWidth)||0;o.bc=hx(s.borderTopColor);
    o.sh=String(s.boxShadow||'none').slice(0,240);o.r=parseFloat(s.borderTopLeftRadius)||0}
}catch(e){}return o}
// The visitor's tracking goes after # (the form's tracker reads it there), so the form's address is the same for every
// visitor of the page and comes from the edge cache.
function frameUrl(id,popup,at){var t=tracking();delete t.event_id;return O+'/f/'+id+'?embed=1&asr_parent=1'+(popup?'&asr_popup=1':'')+'&asr_style='+b64(look(at,popup))+'#asr_trk='+b64(t)}
var frames=[];
// The frame's tracking came with its address when it loaded (often before an edge-cached page has this visit): it
// gets the page's tracking again when the page has it ('asr:tracking'), and on asking right before a submission.
// While the page is still getting its visit, the answer waits for it (at most 2.5 s). With it goes the page's referrer
// ('direct' if none), since inside the frame document.referrer is the page itself.
function trkTo(fr){
  var send=function(){try{var t=tracking();delete t.event_id;if(fr.el.contentWindow)fr.el.contentWindow.postMessage({type:'asr:trk',trk:t,ref:cut(d.referrer,300)||'direct'},fr.org==='null'?'*':O)}catch(e){}};
  var t=w.asrTracking;if(!(t&&t.pending)){send();return}
  var done=0,fin=function(){if(done)return;done=1;w.removeEventListener('asr:tracking',fin);send()};
  w.addEventListener('asr:tracking',fin);setTimeout(fin,2500)}
w.addEventListener('asr:tracking',function(){for(var i=0;i<frames.length;i++)if(frames[i].org)trkTo(frames[i])});
function frame(id,popup,at){
  var f=d.createElement('iframe');f.src=frameUrl(id,popup,at);f.title='Form';f.loading=popup?'eager':'lazy';
  // A first guess; the form reports its real height as soon as it loads.
  f.style.cssText='display:block;width:100%;border:0;background:transparent;height:'+(popup?'360px':'300px');
  frames.push({el:f,id:id});return f;
}
// Custom code sections (a sandboxed frame on our pages) ask the page for pop-ups, the Pixel event and the redirect.
function codeFrame(src){return q(d,'iframe[data-asr-code]').filter(function(f){return f.contentWindow===src})[0]}
w.addEventListener('message',function(e){
  var m=e.data;if(!m||typeof m!=='object'||typeof m.type!=='string')return;
  var cf=e.source&&codeFrame(e.source);
  if(cf){
    if(m.type==='asr:open-popup'&&U.test(String(m.formId)))popup(String(m.formId),cf,{heading:m.heading,width:m.width,title:m.title,image:m.image,kicker:m.kicker,price:m.price,offer:m.offer});
    if(m.type==='asr:lead')pixel(String(m.name||'Lead'),String(m.eventId||''));
    if(m.type==='asr:navigate'&&typeof m.url==='string')go(m.url);
    return;
  }
  // Our form frames are on the app's origin; inside a sandboxed page (HTML pages on the app's addresses) they inherit the
  // sandbox and post as "null". The frame check below (the message's window is a frame this script made) still applies.
  if(e.origin!==O&&e.origin!=='null')return;
  for(var i=0;i<frames.length;i++){var fr=frames[i];if(fr.el.contentWindow!==e.source)continue;
    var first=!fr.org;fr.org=e.origin;
    if(m.type==='asr:trk:get'){trkTo(fr);continue}
    // Once loaded, the frame gets the page's tracking as it is now (as soon as the page has its visit, if still getting it).
    if(first)trkTo(fr);
    if(m.type==='asr:form:height'&&typeof m.height==='number'){fr.el.style.height=Math.max(60,Math.min(m.height,5000))+'px';
      var hex=/^#[0-9a-f]{3,8}$/i;
      if(fr.box&&hex.test(String(m.background)))fr.box.style.background=m.background;
      if(fr.box&&hex.test(String(m.text)))fr.box.style.color=m.text;
      if(fr.hd&&m.popup&&typeof m.popup==='object'){fr.dflt=m.popup;var h=hmerge(fr.given||{},m.popup),j=JSON.stringify(h);if(j!==fr.hj){fr.h=h;fr.hj=j}}
      // The header's fonts: the page's own copy, or this site's (webfont() names the family that takes the font's place).
      var fa=fr.box?webfont(m.fontHref,fr):'',ha=fr.box?webfont(m.headingFontHref,fr):'';
      if(fr.box&&typeof m.font==='string'&&/^[\\w ,"'-]{1,200}$/.test(m.font))fr.box.style.fontFamily=fswap(m.font,fa);
      if(fr.box&&typeof m.radius==='number'&&m.radius>=0&&m.radius<=40)fr.box.style.borderRadius=Math.round(m.radius)+'px';
      if(fr.hd){var hf=typeof m.headingFont==='string'&&/^[\\w ,"'-]{1,200}$/.test(m.headingFont)?fswap(m.headingFont,ha):'',hk=JSON.stringify(fr.h||{});if(hf!==(fr.hf||'')||hk!==fr.hp){fr.hf=hf;fr.hp=hk;paint(fr)}}
      if(fr.box)fit(fr);}
    if(m.type==='asr:form:close'&&open&&open.frame===fr.el)close();
    // A lead the AI answer check turned down: its own event, and the form stays open to fix the answers.
    if(m.type==='asr:form:rejected')pixel(m.metaEvent,m.eventId);
    if(m.type==='asr:form:submitted'){
      pass(m.pass);
      if(fr.pre)fr.pre.done=1;
      // The person for the page's Pixel (hashes only), before its Lead: the page tracker checks and keeps them.
      try{var at=w.asrTracking;if(m.am&&at&&typeof at.identify==='function')at.identify(m.am,m.ak)}catch(e){}
      pixel(m.metaEvent,m.eventId);
      emit(fr.el,'asr:submitted',{formId:fr.id,eventId:m.eventId,redirectUrl:m.redirectUrl||null});
      if(m.redirectUrl)go(m.redirectUrl);
    }
  }
});
var open=null;
// ── Pop-up header (docs/FORMS.md "Pop-up header"): title, image, kicker, offer above the form ──
var HK=['title','image','kicker','price','offer'],fonts={};
function sx(v,n){return typeof v==='string'?v.replace(/\\s+/g,' ').trim().slice(0,n):''}
function himg(v){v=sx(v,1000);if(!v||/["'<>\\\\]/.test(v))return '';try{var u=new URL(v,location.href);if(u.protocol==='https:'||(u.protocol==='http:'&&location.protocol==='http:'))return u.href}catch(e){}return ''}
function hprice(v){v=sx(v,40);if(!v)return '';if(/^\\d[\\d,]*(\\.\\d{1,2})?$/.test(v)){var n=Number(v.replace(/,/g,''));if(isFinite(n))return '\\u20b9'+n.toLocaleString('en-IN',{maximumFractionDigits:2})}return v}
function hlines(h){var t=sx(h.title,120),im=himg(h.image),p=hprice(h.price),of=sx(h.offer,160)||(p?(t?'Get '+t+' for '+p:'Get it for '+p):''),k=typeof h.kicker==='string'?sx(h.kicker,120):null;
  if(!t&&!im&&!of&&!k)return null;return {title:t,image:im,kicker:k===null?(im||of?'Take your next step':''):k,offer:of}}
function hattrs(from,opt){var a=function(n){return from&&from.getAttribute?from.getAttribute(n):null},o={};
  var t=opt.title!=null?opt.title:opt.heading!=null?opt.heading:a('data-asr-popup-title')!=null?a('data-asr-popup-title'):a('data-asr-popup-heading');if(typeof t==='string')o.title=t;
  for(var i=1;i<HK.length;i++){var v=opt[HK[i]]!=null?opt[HK[i]]:a('data-asr-popup-'+HK[i]);if(typeof v==='string')o[HK[i]]=v}return o}
// The header's Google font, without Google and without pulling more of the page's own font files than it already
// has: if the page has that family in an upright style that's loaded (or loading), the header uses it. Otherwise a
// stylesheet from this site (/api/font/css) cut to basic Latin plus the header's other characters: one small file.
// When the page has the family only in other styles (say italic), that copy gets its own name ("<family> asr"), so the
// page's text never switches to it. Returns that name ('' for none): it takes the family's place in the header's stack.
function webfont(h,fr){if(typeof h!=='string'||!/^https:\\/\\/fonts\\.googleapis\\.com\\/css2\\?family=[\\w+:;@&=.%-]{1,300}$/.test(h))return '';if(h in fonts)return fonts[h];
  var fam='',seen=0,up=0,x={},t='',hh=fr.h||{};try{fam=decodeURIComponent(h.split('family=')[1].split(/[:&;]/)[0]).replace(/\\+/g,' ')}catch(e){}
  if(!/^[\\w -]{1,80}$/.test(fam))return fonts[h]='';
  try{d.fonts.forEach(function(f){if(f.family.replace(/["']/g,'')!==fam)return;seen=1;if(f.style==='normal'&&f.status!=='unloaded'&&f.status!=='error')up=1})}catch(e){}
  if(up)return fonts[h]='';
  for(var i=0;i<HK.length;i++){var v=HK[i]!=='image'&&typeof hh[HK[i]]==='string'?hh[HK[i]]:'';for(var c=0;c<v.length&&t.length<200;c++){var ch=v.charAt(c);if(ch>'~'&&!x[ch]){x[ch]=1;t+=ch}}}
  var lk=d.createElement('link');lk.rel='stylesheet';lk.href=O+'/api/font/css?h='+encodeURIComponent(h)+(t?'&t='+encodeURIComponent(t.split('').sort().join('')):'')+(seen?'&as=1':'');d.head.appendChild(lk);
  return fonts[h]=seen?'"'+fam+' asr"':''}
// The stack with its first family swapped for that copy: the page's own family stays out of it, or the browser would
// fetch the page's other styles of it while the copy loads.
function fswap(stack,alias){return alias?stack.replace(/^\\s*("[^"]*"|'[^']*'|[^,]*)/,alias):stack}
function hset(o,k){return o&&typeof o[k]==='string'&&(o[k]!==''||k==='kicker')}
function hmerge(given,dflt){var h={};for(var i=0;i<HK.length;i++){var k=HK[i];if(hset(given,k))h[k]=given[k];else if(hset(dflt,k))h[k]=dflt[k]}return h}
function gap(){return (w.innerWidth||800)<480?8:16}
function fit(fr){var b=fr&&fr.box,i=b&&b.querySelector('[data-asr-popup-image]');if(!i)return;i.style.maxHeight='220px';
  var room=(w.innerHeight||700)-2*gap()-(b.scrollHeight-i.offsetHeight);i.style.maxHeight=Math.max(48,Math.min(220,room))+'px'}
function paint(fr){var hd=fr.hd,L=hlines(fr.h||{});hd.textContent='';
  if(!L){hd.style.display='none';fr.box.style.paddingTop='30px';return}
  hd.style.cssText='display:block;text-align:center;margin:0 0 10px';fr.box.style.paddingTop='14px';
  var add=function(tag,txt,css){var e=d.createElement(tag);e.textContent=txt;e.style.cssText=css;hd.appendChild(e);return e};
  if(L.title){var tl=add('h2',L.title,'margin:0 30px 8px;font-family:inherit;font-style:normal;text-transform:none;letter-spacing:normal;font-weight:700;font-size:clamp(19px,5vw,24px);line-height:1.25;color:inherit');if(fr.hf)tl.style.fontFamily=fr.hf}
  if(L.image){var im=d.createElement('img');im.src=L.image;im.alt=L.title||'';im.setAttribute('data-asr-popup-image','');
    im.style.cssText='display:block;margin:0 auto 6px;max-width:100%;width:auto;height:auto;max-height:220px;object-fit:contain;background:transparent;border:0';
    im.onload=function(){fit(fr)};hd.appendChild(im)}
  if(L.kicker)add('p',L.kicker,'margin:4px 0 2px;font-family:inherit;font-style:normal;font-weight:400;line-height:1.4;font-size:13px;letter-spacing:.06em;text-transform:uppercase;opacity:.75');
  if(L.offer)add('p',L.offer,'margin:0;font-family:inherit;font-style:normal;letter-spacing:normal;text-transform:none;font-weight:700;font-size:clamp(16px,4.4vw,19px);line-height:1.3');
  fit(fr)}
w.addEventListener('resize',function(){if(open&&open.fr){var g=gap();open.wrap.style.padding=g+'px';open.fr.box.style.maxHeight='calc(100vh - '+2*g+'px)';fit(open.fr)}});
function close(){
  if(!open)return;var o=open;open=null;
  if(o.moved){o.moved.el.hidden=o.moved.hidden;if(o.moved.next&&o.moved.next.parentNode===o.moved.parent)o.moved.parent.insertBefore(o.moved.el,o.moved.next);else o.moved.parent.appendChild(o.moved.el)}
  if(o.form&&!o.done&&pre[o.form]===o)hide(o);
  else{frames=frames.filter(function(f){return f.el!==o.frame});if(o.wrap.parentNode)o.wrap.parentNode.removeChild(o.wrap);if(o.form&&pre[o.form]===o)delete pre[o.form]}
  d.documentElement.style.overflow=o.overflow;d.removeEventListener('keydown',o.key,true);
  try{if(o.back&&o.back.focus)o.back.focus()}catch(e){}
  bkOff();
}
// ── Back closes the pop-up, not the page (docs/FUNNELS.md "Back closes the pop-up"; lib/popup-back.ts does the same for the
// page builder's pop-ups). Opening adds a history entry at the same address, with the page's own state and asrForm:1;
// closed any other way, we step back off it. Safari ignores an entry added without a recent tap, so there it waits for one. ──
var bkStep=0;
function bkOn(s){return !!(s&&s.asrForm)}
// Razorpay opened by the page's own script over the pop-up: Back is its own.
function bkPay(){var r=d.querySelector('.razorpay-container');return !!r&&w.getComputedStyle(r).display!=='none'}
function bkAdd(){
  // The editor's preview (about:srcdoc) is left alone; a code section's own frame isn't.
  if(!open||(location.protocol==='about:'&&!F))return;
  try{var h=w.history,c=h.state,n=w.navigator,a=n.userActivation,s={},k;
    if(bkOn(c)||bkPay()||(a&&!a.isActive&&!/Chrom(e|ium)/.test(n.userAgent)))return;
    for(k in c)s[k]=c[k];s.asrForm=1;h.pushState(s,'')}catch(e){}
}
function bkOff(){setTimeout(function(){try{
  if(open||bkStep||!bkOn(w.history.state))return;
  bkStep=1;setTimeout(function(){bkStep=0},1000);w.history.back()}catch(e){}},0)}
w.addEventListener('popstate',function(e){
  var on=bkOn(e.state);
  if(bkStep&&!on){bkStep=0;e.stopImmediatePropagation();bkAdd()}
  else if(open&&!on){if(!bkPay()){e.stopImmediatePropagation();close()}}
  else if(!open&&on){e.stopImmediatePropagation();bkOff()}
},true);
['pointerup','touchend','click','keydown'].forEach(function(n){w.addEventListener(n,bkAdd,true)});
// ── Pop-up forms open instantly: each one on the page loads in the background (hidden) once the page has loaded, and a
// closed one stays loaded, so a click only shows it. ──
var pre={};
// Only the pop-up on screen has data-asr-popup-box (pages and tests find it by that).
function hide(o){var s=o.wrap.style;s.visibility='hidden';s.pointerEvents='none';o.wrap.setAttribute('aria-hidden','true');o.box.removeAttribute('data-asr-popup-box')}
function shell(target,from,opt){
  var wrap=d.createElement('div');wrap.setAttribute('data-asr-overlay','');wrap.setAttribute('role','dialog');wrap.setAttribute('aria-modal','true');wrap.setAttribute('aria-label',(from&&from.getAttribute&&from.getAttribute('data-asr-popup-heading'))||'Form');
  var g=gap();wrap.style.cssText='position:fixed;inset:0;z-index:2147483000;background:rgba(15,23,42,.6);display:flex;align-items:center;justify-content:center;padding:'+g+'px;overflow:auto';
  var box=d.createElement('div');box.setAttribute('data-asr-popup-box','');
  box.style.cssText='position:relative;width:100%;max-width:520px;max-height:calc(100vh - '+2*g+'px);overflow:auto;background:#fff;color:#0b0b10;border-radius:16px;box-shadow:0 25px 50px -12px rgba(0,0,0,.4);padding:30px 16px 12px';
  var x=d.createElement('button');x.type='button';x.setAttribute('aria-label','Close');x.innerHTML='&times;';
  x.style.cssText='position:absolute;top:6px;right:10px;border:0;background:transparent;font-size:28px;line-height:1;cursor:pointer;color:inherit;opacity:.6;padding:4px 8px';
  x.onclick=close;box.appendChild(x);wrap.appendChild(box);
  wrap.addEventListener('mousedown',function(e){if(e.target===wrap)close()});
  var o={wrap:wrap,box:box,x:x,overflow:'',back:from,moved:null,frame:null,form:null};
  if(U.test(target)){var hd=d.createElement('div');hd.setAttribute('data-asr-popup-header','');box.appendChild(hd);
    o.frame=frame(target,true,from&&from.nodeType===1?from:null);var fr=frames[frames.length-1];fr.box=box;fr.hd=hd;fr.given=hattrs(from,opt);fr.h=hmerge(fr.given,null);fr.pre=o;o.fr=fr;o.form=target;
    box.appendChild(o.frame);paint(fr)}
  return o;
}
function preload(){
  if(F)return;var n=0;
  q(d,'[data-asr-popup],a[href^="#popup:"]').forEach(function(a){
    var t=a.getAttribute('data-asr-popup')||(a.getAttribute('href')||'').slice(7);
    if(n>=3||!U.test(t)||pre[t]||(a.closest&&a.closest('[data-asr-overlay]')))return;
    var o=shell(t,a,{});hide(o);d.body.appendChild(o.wrap);pre[t]=o;n++;
  });
}
// Loaded at the visitor's first sign of life (scroll, touch, key, mouse; hovering or focusing a pop-up button at once),
// else a few seconds after the page has loaded, when the browser is idle: never while the page itself is loading.
function later(){var done=0,ev=['scroll','pointerdown','touchstart','keydown','mousemove'];
  // An edge-cached page still getting this visit from the server: the frames load once it has it (at most 2.5 s), so
  // they ask with the visit's cookies and never start a second visitor of their own.
  var run=function(){try{preload()}catch(e){}};
  var go=function(){if(done)return;done=1;ev.forEach(function(n){w.removeEventListener(n,go,true)});
    var t=w.asrTracking;if(!(t&&t.pending)){run();return}
    var ok=0,fin=function(){if(ok)return;ok=1;w.removeEventListener('asr:tracking',fin);run()};w.addEventListener('asr:tracking',fin);setTimeout(fin,2500)};
  ev.forEach(function(n){w.addEventListener(n,go,{capture:true,passive:true,once:true})});
  // Loaded late (FORMS_SCRIPT_LATER) because the visitor already moved: that move counts.
  if(w.asrFormsMoved)go();
  d.addEventListener('pointerover',function(e){var a=e.target&&e.target.closest&&e.target.closest('[data-asr-popup],a[href^="#popup:"]');if(a)go()},true);
  d.addEventListener('focusin',function(e){var a=e.target&&e.target.closest&&e.target.closest('[data-asr-popup],a[href^="#popup:"]');if(a)go()},true);
  var idle=function(){setTimeout(function(){try{if(w.requestIdleCallback)w.requestIdleCallback(go,{timeout:2000});else go()}catch(e){go()}},3000)};
  if(d.readyState==='complete')idle();else w.addEventListener('load',idle)}
function popup(target,from,opt){
  opt=opt||{};
  if(F&&U.test(target)){var ha=hattrs(from,{});up({type:'asr:open-popup',formId:target,heading:ha.title,width:from&&from.getAttribute('data-asr-popup-width'),image:ha.image,kicker:ha.kicker,price:ha.price,offer:ha.offer});return}
  close();
  var attr=function(n){return (from&&from.getAttribute&&from.getAttribute(n))||null};
  var width=opt.width||attr('data-asr-popup-width')||'520px';if(!/^\\d{2,4}(px|rem|%|vw)$/.test(width))width='520px';
  var o=U.test(target)?pre[target]:null;
  if(o&&!o.done){var fr=o.fr;o.back=from;fr.given=hattrs(from,opt);fr.h=hmerge(fr.given,fr.dflt||null);paint(fr);
    o.wrap.setAttribute('aria-label',attr('data-asr-popup-heading')||'Form');var st=o.wrap.style;st.visibility='';st.pointerEvents='';o.wrap.removeAttribute('aria-hidden');o.box.setAttribute('data-asr-popup-box','')}
  else{o=shell(target,from,opt);
    if(o.form)pre[target]=o;
    else{var el=null;try{el=d.querySelector(target)}catch(e){}if(!el)return;
      o.moved={el:el,parent:el.parentNode,next:el.nextSibling,hidden:el.hidden};el.hidden=false;o.box.appendChild(el);
      q(el,'form[data-asr-form]').concat(el.matches&&el.matches('form[data-asr-form]')?[el]:[]).forEach(wire)}
    d.body.appendChild(o.wrap)}
  var g=gap();o.wrap.style.padding=g+'px';o.box.style.maxWidth=width;o.box.style.maxHeight='calc(100vh - '+2*g+'px)';if(o.fr)fit(o.fr);
  o.overflow=d.documentElement.style.overflow;
  o.key=function(e){if(e.key==='Escape'){e.preventDefault();close()}};d.addEventListener('keydown',o.key,true);
  d.documentElement.style.overflow='hidden';open=o;bkAdd();
  setTimeout(function(){try{(o.frame||o.box.querySelector('input,select,textarea,button:not([aria-label=Close])')||o.x).focus()}catch(e){}},50);
  emit(from||d,'asr:popup',{target:target});
}
d.addEventListener('click',function(e){
  if(e.defaultPrevented||e.button>0||e.metaKey||e.ctrlKey)return;
  var a=e.target&&e.target.closest?e.target.closest('[data-asr-popup],a[href^="#popup:"]'):null;if(!a)return;
  var t=a.getAttribute('data-asr-popup')||(a.getAttribute('href')||'').slice(7);
  if(!t||!(U.test(t)||/^[#.][A-Za-z][\\w-]*$/.test(t)))return;
  e.preventDefault();popup(t,a);
},true);
function scan(root){
  q(root,'form[data-asr-form]').forEach(wire);
  q(root,'[data-asr-embed]').forEach(embed);
}
function embed(el){if(el._asr)return;var id=el.getAttribute('data-asr-embed');if(!U.test(id||''))return;el._asr=1;el.appendChild(frame(id,false,el))}
function node(n){if(n.matches&&n.matches('form[data-asr-form]'))wire(n);if(n.matches&&n.matches('[data-asr-embed]'))embed(n);scan(n)}
function start(){scan(d);try{new MutationObserver(function(ms){for(var i=0;i<ms.length;i++)for(var j=0;j<ms[i].addedNodes.length;j++){var n=ms[i].addedNodes[j];if(n.nodeType===1&&!(n.closest&&n.closest('[data-asr-overlay]')))node(n)}}).observe(d.documentElement,{childList:true,subtree:true})}catch(e){}
  try{var h=location.hash.match(/^#popup:([0-9a-f-]{36})$/i);if(h)popup(h[1],null)}catch(e){}
  bkOff()}
w.asrForms={open:function(t){popup(String(t),null)},close:close,tracking:tracking,scan:function(){scan(d)}};
if(!w.asrTracking)own();
if(d.readyState==='loading')d.addEventListener('DOMContentLoaded',start);else start();
later();
})(window,document,${json});
`;
}

/** The tag that loads the forms script on our own pages. */
export const FORMS_SCRIPT_TAG = '<script src="/forms.js" defer data-asr-forms></script>';

/**
 * The forms script for a page that uses it only for pop-up buttons (docs/FUNNELS.md "Speed"): asked for once the page
 * has loaded, or at the visitor's first move (mouse, tap, key or scroll), so it isn't downloaded while the page's first
 * screen is (on a slow phone every byte before the first paint delays it). A move before the script has run counts: it
 * then preloads the pop-ups at once, as it would have on that move. A pop-up button clicked before the script has arrived opens its pop-up as soon as it
 * has; a `#popup:<form id>` address opens it then too. Plain ES5; never throws.
 */
export const FORMS_SCRIPT_LATER = `<script data-asr-forms-later>(function(w,d){var s=0,held=null,ev=['pointerdown','touchstart','keydown','scroll','mousemove'];
function moved(){w.asrFormsMoved=1;go()}
function go(){if(s)return;s=1;try{var e=d.createElement('script');e.src='/forms.js';e.setAttribute('data-asr-forms','');
e.onload=e.onerror=function(){ev.forEach(function(n){w.removeEventListener(n,moved,true)});d.removeEventListener('click',hold,true);var a=held;held=null;if(a&&w.asrForms)try{a.click()}catch(x){}};(d.head||d.documentElement).appendChild(e)}catch(x){}}
function hold(e){if(e.defaultPrevented||e.button>0||e.metaKey||e.ctrlKey)return;var a=e.target&&e.target.closest?e.target.closest('[data-asr-popup],a[href^="#popup:"]'):null;if(!a)return;e.preventDefault();held=a;go()}
d.addEventListener('click',hold,true);ev.forEach(function(n){w.addEventListener(n,moved,{capture:true,passive:true})});
if(d.readyState==='complete')setTimeout(go,0);else w.addEventListener('load',function(){setTimeout(go,0)})})(window,document)</script>`;

/**
 * The forms script's tag for a page: later (FORMS_SCRIPT_LATER) when the page only has pop-up buttons, at once (deferred)
 * when it has custom forms or embedded forms, which must work and show their first step as soon as the page does.
 */
export function formsScriptTag(html: string): string {
  return /data-asr-(form|embed)\b/i.test(html) ? FORMS_SCRIPT_TAG : FORMS_SCRIPT_LATER;
}

/** True when a page uses the forms script: custom forms, pop-up buttons, embeds or "#popup:<form id>" links. */
export function usesFormsScript(text: string): boolean {
  return /data-asr-(form|popup|embed)\b|#popup:[0-9a-f]{8}-/i.test(text);
}
