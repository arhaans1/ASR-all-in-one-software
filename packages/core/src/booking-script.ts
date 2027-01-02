import { HTML_BOOKING_FRAME } from "./page-calendar";

/**
 * The booking script (`/booking.js`, docs/CUSTOM-PAGES.md "Booking from your own design" and "The visitor's name on
 * the next page"). Plain ES5, no dependencies, never throws into the page.
 *
 * - `<form data-asr-booking="CALENDAR_ID">`: fills `[data-asr-slots]` with the open days and times (buttons, or
 *   `<option>`s when it's a `<select>`), books on submit by the form's own input names (name or first_name/last_name,
 *   email, phone, notes, and each booking question by its id or label in snake_case), shows errors in
 *   `[data-asr-error]`, then goes to the checkout (paid calendars), `data-asr-redirect` (else, on a funnel step, the
 *   funnel's next step from `<meta name="asr-next-step">`, which the server adds) / the calendar's page after booking,
 *   or shows `[data-asr-success]` (with `[data-asr-manage]` / `[data-asr-meeting]` links filled in).
 * - A page reached from a form carries `asr_c` (a signed contact link): `[data-asr-contact="first_name"]` shows their
 *   first name, a booking form books them without asking their details again (`[data-asr-hide-if-known]` is hidden
 *   and its inputs aren't required), and the next page gets the link too.
 * - Lengths to choose from: a `duration_minutes` input, select or radio group in the form shows the times for the
 *   length picked (they reload when it changes) and books that length.
 * - A calendar's booking page in a frame (`<iframe src=".../book/<id>?embed=1">`): the frame gets the page's tracking
 *   before booking; once booked the page sends the Pixel event (the booking's event id) and goes to the funnel's next step.
 * - A calendar only for people who passed a form's AI answer check: the visitor's `asr_c` (also kept for the tab) opens it.
 * - `window.asrBooking`: `slots(calendarId, {days, timeZone, duration})`, `book(calendarId, data)`, `contact()` (promises).
 */
export const BOOKING_SCRIPT = `(function(w,d){
if(w.asrBooking)return;
var cur=d.currentScript,O=(function(){try{return cur&&cur.src?new URL(cur.src).origin:location.origin}catch(e){return location.origin}})();
var Q=(function(){try{return new URLSearchParams(location.search)}catch(e){return{get:function(){return null}}}})();
var tok=Q.get('asr_c')||(function(){try{return sessionStorage.getItem('asr_c')||''}catch(e){return ''}})();
// A custom page in its frame on the isolated pages host (docs/FUNNELS.md "The pages host") acts as at its own address.
var A=w.asrFrame,L=location;if(A)try{L=new URL(A.url)}catch(e){A=null}
var tz=(function(){try{return Intl.DateTimeFormat().resolvedOptions().timeZone||''}catch(e){return ''}})();
function j(u,o){return fetch(u,o).then(function(r){return r.json().catch(function(){return{}}).then(function(b){if(!r.ok)throw new Error(b&&b.error||'Something went wrong. Please try again.');return b})})}
function slots(id,o){o=o||{};return j(O+'/api/book/'+encodeURIComponent(id)+'/slots?tz='+encodeURIComponent(o.timeZone||tz)+(o.days?'&days='+o.days:'')+(o.duration?'&duration='+encodeURIComponent(o.duration):'')+(tok?'&asr_c='+encodeURIComponent(tok):''))}
function tracking(){var t=w.asrTracking,o={};if(t&&typeof t.get==='function'){try{o=t.get()||{}}catch(e){o={}}}o.event_source_url=String(L.href).slice(0,1000);if(!o.event_id)o.event_id='b'+Date.now().toString(36)+Math.random().toString(36).slice(2,10);return o}
function book(id,data){var b={};for(var k in data)b[k]=data[k];if(tok&&!b.contact_token)b.contact_token=tok;if(!b.tracking)b.tracking=tracking();
return j(O+'/api/book/'+encodeURIComponent(id),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(function(r){var t=w.asrTracking;if(r&&r.am&&t&&typeof t.identify==='function'){try{t.identify(r.am,r.ak)}catch(e){}}if(w.fbq&&b.tracking.event_id){try{w.fbq('track','Schedule',{},{eventID:b.tracking.event_id})}catch(e){}}return r})}
var me=null;function contact(){if(!tok)return Promise.resolve(null);if(!me)me=j(O+'/api/forms/contact-link?t='+encodeURIComponent(tok)).catch(function(){return null});return me}
w.asrBooking={slots:slots,book:book,contact:contact};
function fmt(iso,opt){try{return new Intl.DateTimeFormat(undefined,opt).format(new Date(iso))}catch(e){return iso}}
function day(ymd){return fmt(ymd+'T12:00:00Z',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'})}
function el(t,c,txt){var e=d.createElement(t);if(c)e.className=c;if(txt!=null)e.textContent=txt;return e}
function err(f,m){var e=f.querySelector('[data-asr-error=""]');if(e){e.textContent=m||'';e.hidden=!m}else if(m)alert(m)}
function len(f){var x=f.querySelector('select[name="duration_minutes"],input[name="duration_minutes"]:checked,input[name="duration_minutes"]:not([type="radio"]):not([type="checkbox"])');return x?x.value:''}
function picker(f,id){var box=f.querySelector('[data-asr-slots]');var hid=f.querySelector('input[name="startsAt"]');if(!hid){hid=el('input');hid.type='hidden';hid.name='startsAt';f.appendChild(hid)}
if(!box)return;var sel=box.tagName==='SELECT';box.setAttribute('data-asr-loading','');var n=f.__asrN=(f.__asrN||0)+1;
if(n>1){hid.value='';f.removeAttribute('data-asr-picked');if(sel){while(box.options.length)box.remove(0)}else box.innerHTML='';var gone=f.querySelector('[data-asr-no-slots]');if(gone)gone.hidden=true}
slots(id,{duration:len(f)}).then(function(r){if(n!==f.__asrN)return;box.removeAttribute('data-asr-loading');var days=r&&r.days||[];
if(!days.length){var none=f.querySelector('[data-asr-no-slots]');if(none)none.hidden=false;else if(!sel)box.appendChild(el('p','asr-no-slots','No times are open right now. Please check back soon.'));return}
if(sel){box.name=box.name||'startsAt';hid.parentNode.removeChild(hid);if(!box.options.length){var p=el('option',null,'Choose a time');p.value='';box.appendChild(p)}
days.forEach(function(dd){var g=el('optgroup');g.label=day(dd.date);dd.times.forEach(function(t){var o=el('option',null,fmt(t,{hour:'numeric',minute:'2-digit'}));o.value=t;g.appendChild(o)});box.appendChild(g)});return}
var row=el('div','asr-days'),times=el('div','asr-times');row.setAttribute('role','group');box.appendChild(row);box.appendChild(times);
function show(dd,btn){[].forEach.call(row.children,function(b){b.setAttribute('aria-pressed',b===btn?'true':'false')});times.innerHTML='';hid.value='';
dd.times.forEach(function(t){var b=el('button','asr-time',fmt(t,{hour:'numeric',minute:'2-digit'}));b.type='button';b.setAttribute('data-time',t);b.setAttribute('aria-pressed','false');
b.onclick=function(){[].forEach.call(times.children,function(x){x.setAttribute('aria-pressed',x===b?'true':'false')});hid.value=t;f.setAttribute('data-asr-picked',t);err(f,'')};times.appendChild(b)})}
days.forEach(function(dd,i){var b=el('button','asr-day',day(dd.date));b.type='button';b.setAttribute('data-date',dd.date);b.onclick=function(){show(dd,b)};row.appendChild(b);if(!i)show(dd,b)})
}).catch(function(e){if(n!==f.__asrN)return;box.removeAttribute('data-asr-loading');err(f,e.message)})}
function known(f){if(!tok)return;contact().then(function(c){if(!c||!c.known)return;[].forEach.call(f.querySelectorAll('[data-asr-hide-if-known]'),function(x){x.hidden=true;[].forEach.call(x.querySelectorAll('input,select,textarea'),function(i){i.required=false})})})}
function values(f){var o={},a={},skip={startsAt:1,name:1,first_name:1,last_name:1,email:1,phone:1,notes:1,hp:1,duration_minutes:1};
[].forEach.call(f.elements,function(i){if(!i.name||i.disabled||/^(submit|button|reset|file)$/.test(i.type))return;if((i.type==='checkbox'||i.type==='radio')&&!i.checked)return;
var v=i.value;if(skip[i.name]){o[i.name]=o[i.name]?o[i.name]+', '+v:v}else if(i.name.charAt(0)!=='_'){a[i.name]=a[i.name]?a[i.name]+', '+v:v}});
if(!o.name&&(o.first_name||o.last_name))o.name=((o.first_name||'')+' '+(o.last_name||'')).trim();delete o.first_name;delete o.last_name;o.answers=a;return o}
function go(u){if(A){A.go(u);return}try{w.top.location.href=u}catch(e){location.href=u}}
function wire(f){if(f.__asrB)return;f.__asrB=1;var id=f.getAttribute('data-asr-booking');picker(f,id);known(f);
f.addEventListener('change',function(e){if(e.target&&e.target.name==='duration_minutes')picker(f,id)});
f.addEventListener('submit',function(e){e.preventDefault();if(f.hasAttribute('data-asr-loading'))return;var v=values(f);
if(!v.startsAt){err(f,'Pick a time first.');return}var next=f.getAttribute('data-asr-redirect');if(!next){var ns=d.querySelector('meta[name="asr-next-step"]');if(ns)next=ns.getAttribute('content')}if(next){try{v.next=(A&&A.out(next))||new URL(next,location.href).href}catch(x){}}
err(f,'');f.setAttribute('data-asr-loading','');v.popup='page';
book(id,v).then(function(r){f.removeAttribute('data-asr-loading');
try{f.dispatchEvent(new CustomEvent('asr:booked',{detail:r}))}catch(x){}
if(r.checkoutUrl&&/^https?:\\/\\//.test(r.checkoutUrl))return go(r.checkoutUrl);
if(r.redirectUrl)return go(r.redirectUrl);
var ok=f.querySelector('[data-asr-success]');if(ok){[].forEach.call(f.children,function(c){if(c!==ok&&!c.contains(ok))c.hidden=true});ok.hidden=false;
[].forEach.call(ok.querySelectorAll('[data-asr-manage]'),function(a){if(r.manageUrl)a.href=r.manageUrl;else a.hidden=true});
[].forEach.call(ok.querySelectorAll('[data-asr-meeting]'),function(a){if(r.meetingUrl)a.href=r.meetingUrl;else a.hidden=true})}
else{f.innerHTML='';f.appendChild(el('p','asr-booked',"You're booked! Check your email for the details."))}
}).catch(function(x){f.removeAttribute('data-asr-loading');err(f,x.message);try{f.dispatchEvent(new CustomEvent('asr:error',{detail:{error:x.message}}))}catch(y){}})})}
function greet(){var els=d.querySelectorAll('[data-asr-contact]');if(!els.length)return;contact().then(function(c){if(!c)return;
[].forEach.call(els,function(x){var k=x.getAttribute('data-asr-contact')||'first_name';var v=k==='last_name'?c.lastName:k==='name'?[c.firstName,c.lastName].filter(Boolean).join(' '):c.firstName;if(v)x.textContent=v})})}
function carry(){if(!tok)return;[].forEach.call(d.querySelectorAll('a[data-asr-carry]'),function(a){try{var u=new URL(a.getAttribute('href'),location.href);u.searchParams.set('asr_c',tok);a.href=u.href}catch(e){}})}
// A calendar's booking page in a frame of this page (<iframe src="…/book/<id>?embed=1">): before booking it asks for the
// page's tracking (the visit that counts), and once booked it hands over: the page sends the Pixel event with the
// booking's event id (the server sends the same one) and goes on to the funnel's next step with the booked time. Only
// messages from a frame of this page that shows a booking page, from that frame's own origin (or none: on the app's own
// address an HTML page runs in a sandboxed frame, and the booking page in it inherits the sandbox).
function bookFrame(e){var fs=d.getElementsByTagName('iframe');for(var i=0;i<fs.length;i++){if(fs[i].contentWindow!==e.source)continue;try{var u=new URL(fs[i].src,location.href);if((u.origin===e.origin||e.origin==='null')&&/\\/book\\/[0-9a-f-]{36}/i.test(u.pathname))return fs[i]}catch(x){}return null}return null}
function back(e){return e.origin==='null'?'*':e.origin}
function onward(next,m,own){var u=new URL((A&&A.out(next))||next,location.href),p=/^\\/p\\/[0-9a-f-]{36}\\/([a-z0-9-]{1,64})\\/?$/i.exec(u.pathname);
if(u.origin!==location.origin&&p&&!A&&!/^\\/p\\//.test(location.pathname))u=new URL('/'+p[1]+u.search+u.hash,location.origin);
var s=Date.parse(m.start),en=Date.parse(m.end);if(s&&en&&en>s){u.searchParams.set('asr_booked',Math.floor(s/1000)+'-'+Math.floor(en/1000));var n=typeof m.name==='string'?m.name.trim().slice(0,100):'';if(n)u.searchParams.set('asr_bkn',n)}
if(tok&&(u.origin===L.origin||(own&&u.protocol==='https:')))u.searchParams.set('asr_c',tok);return u.href}
// A calendar only for people who passed an AI-checked form (docs/CALENDARS.md): its frame asks for the visitor's pass,
// and gets it as soon as a form on this page was passed.
function passTo(win,org){if(tok)try{win.postMessage({type:'asr:book:pass',token:tok},org)}catch(x){}}
function passAll(){[].forEach.call(d.getElementsByTagName('iframe'),function(f){try{var u=new URL(f.src,location.href);if(u.origin===O&&/^\\/book\\/[0-9a-f-]{36}/i.test(u.pathname)&&f.contentWindow)passTo(f.contentWindow,location.origin==='null'?'*':u.origin)}catch(x){}})}
w.addEventListener('asr:pass',function(e){if(typeof e.detail!=='string'||e.detail===tok)return;tok=e.detail;me=null;passAll();[].forEach.call(d.querySelectorAll('form[data-asr-booking]'),function(f){if(f.__asrB){err(f,'');picker(f,f.getAttribute('data-asr-booking'));known(f)}})});
w.addEventListener('message',function(e){var m=e.data;if(!m||typeof m!=='object'||(m.type!=='asr:book:trk'&&m.type!=='asr:book:done'&&m.type!=='asr:book:pass'))return;var f=bookFrame(e);if(!f)return;
try{if(m.type==='asr:book:pass'){passTo(e.source,back(e));return}
if(m.type==='asr:book:trk'){var t=tracking();delete t.event_id;e.source.postMessage({type:'asr:book:trk',trk:t},back(e));return}
var eid=typeof m.eventId==='string'?m.eventId.slice(0,100):'',a=w.asrTracking,nm='Schedule';try{if(a&&typeof a.name==='function')nm=a.name('Schedule')||nm}catch(x){}
if(eid){try{if(a&&typeof a.track==='function')a.track(nm,{},eid);else if(w.fbq)w.fbq('track',nm,{},{eventID:eid})}catch(x){}}
var ns=d.querySelector('meta[name="asr-next-step"]'),next=ns&&ns.getAttribute('content'),to=null;if(next){try{to=onward(next,m,ns.hasAttribute('data-asr-own'))}catch(x){to=null}}
try{f.dispatchEvent(new CustomEvent('asr:booked',{bubbles:true,detail:{eventId:eid,next:to}}))}catch(x){}
e.source.postMessage({type:'asr:book:done',go:!!to},back(e));if(to)go(to)}catch(x){}});
function run(){try{[].forEach.call(d.querySelectorAll('form[data-asr-booking]'),wire);greet();carry();passAll()}catch(e){}}
if(d.readyState==='loading')d.addEventListener('DOMContentLoaded',run);else run();
})(window,document);`;

/** The tag that loads the booking script on our own pages. */
/**
 * On a funnel step: where the page's booking forms send people once booked (unless a form says otherwise). `own`: it's
 * one of the account's own pages (PublishedPage.afterBookingPage), so it gets the visitor's contact link even when it's on
 * another of the account's addresses (the funnel's domain while this page is on the app's address).
 */
export function nextStepMeta(url: string | null | undefined, own = false): string {
  if (!url || !/^(https?:\/\/|\/(?!\/))/i.test(url)) return "";
  return `<meta name="asr-next-step" content="${url.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}"${own ? " data-asr-own" : ""}>`;
}

export const BOOKING_SCRIPT_TAG = '<script src="/booking.js" defer data-asr-booking-js></script>';

/** True when a page uses the booking script: booking forms, a booking page in a frame, or the visitor's name. */
export function usesBookingScript(html: string): boolean {
  return (/data-asr-(booking|contact|carry)\b/i.test(html) || HTML_BOOKING_FRAME.test(html)) && !/src=["'][^"']*\/booking\.js/i.test(html);
}
