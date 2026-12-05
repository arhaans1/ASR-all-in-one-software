/**
 * A larger fake of the Graph API for the Meta Ads report: 30 ad sets (purchases, custom conversions, landing page
 * views, two deleted ones), 40 ads with creatives, paged insights, and Meta's `?ids=` lookup (one unknown id fails
 * the whole request, as on Meta). `ids: false` refuses every `?ids=` request, so callers fall back to one by one.
 */
export type GraphFakeOptions = { ids?: boolean; previewDenied?: boolean };

export const ACT = "act_7777777";
const a = (type: string, value: number) => ({ action_type: type, value: String(value) });

export function bigGraph(opts: GraphFakeOptions = {}): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const ids = opts.ids ?? true;
  const listed: { id: string; optimization_goal: string; promoted_object?: Record<string, string> }[] = [];
  for (let i = 0; i < 30; i++) {
    const id = `as${i}`;
    if (i < 10) listed.push({ id, optimization_goal: "OFFSITE_CONVERSIONS", promoted_object: { custom_event_type: i % 2 ? "PURCHASE" : "COMPLETE_REGISTRATION" } });
    else if (i < 20) listed.push({ id, optimization_goal: "OFFSITE_CONVERSIONS", promoted_object: { custom_conversion_id: `90${i % 5}` } });
    else listed.push({ id, optimization_goal: "LANDING_PAGE_VIEWS" });
  }
  const deleted = listed.splice(28); // as28, as29: not on the ad set list, still readable one by one
  const objects = new Map<string, Record<string, unknown>>();
  for (const s of [...listed, ...deleted]) objects.set(s.id, s);
  // Two of the five custom conversions were shared from elsewhere: only readable by id.
  for (const n of [3, 4]) objects.set(`90${n}`, { id: `90${n}`, name: `Shared conversion ${n}` });
  for (let i = 0; i < 40; i++) {
    objects.set(`ad${i}`, { id: `ad${i}`, creative: { id: `cr${i}` }, preview_shareable_link: `https://fb.me/p${i}` });
    objects.set(`cr${i}`, { id: `cr${i}`, image_url: i % 3 ? `https://img.example/${i}.jpg` : undefined, thumbnail_url: `https://img.example/t${i}.jpg`, object_type: i % 4 ? "SHARE" : "VIDEO" });
  }
  const adsetIds = [...listed, ...deleted].map((s) => s.id);
  const actionsFor = (i: number, scale: number) => {
    const s = listed[i] ?? deleted[i - listed.length]!;
    const ev = s.promoted_object?.custom_conversion_id ? `offsite_conversion.custom.${s.promoted_object.custom_conversion_id}` : s.promoted_object?.custom_event_type === "PURCHASE" ? "purchase" : s.promoted_object ? "complete_registration" : "landing_page_view";
    return { actions: [a(ev, (i % 7) + scale), a("landing_page_view", 10 * scale + i)], action_values: [a(ev, 1000 * ((i % 7) + scale))] };
  };

  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v[\d.]+\/?/, "");
    const p = (k: string) => url.searchParams.get(k);
    calls.push(path || `?ids=${p("ids")}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const fail = (message: string) => json({ error: { code: 100, message } }, 400);
    if (!String(url).startsWith("https://graph.facebook.com/")) return fail("bad host");
    const fields = p("fields") ?? "";
    // Only the fields asked for (top level), like Meta.
    const wanted = new Set(fields.replace(/\{[^}]*\}/g, "").split(",").filter(Boolean));
    const only = (o: Record<string, unknown>) => (wanted.size ? Object.fromEntries(Object.entries(o).filter(([k]) => k === "id" || wanted.has(k))) : o);
    if (opts.previewDenied && fields.includes("preview_shareable_link")) return json({ error: { code: 10, message: "no permission" } }, 400);
    if (path === "") {
      if (!ids) return fail("ids lookup unsupported here");
      const out: Record<string, unknown> = {};
      for (const id of (p("ids") ?? "").split(",")) {
        const o = objects.get(id);
        if (!o) return fail(`unknown ${id}`);
        out[id] = only(o);
      }
      return json(out);
    }
    if (path === ACT) return json({ name: "Big Account", currency: "INR", timezone_name: "Asia/Kolkata" });
    if (path === `${ACT}/adsets`) return json({ data: listed });
    if (path === `${ACT}/customconversions`) return json({ data: [0, 1, 2].map((n) => ({ id: `90${n}`, name: `Conversion ${n}`, custom_event_type: "OTHER" })) });
    if (path === `${ACT}/insights`) {
      const range = JSON.parse(p("time_range") ?? "{}") as { since?: string; until?: string };
      const scale = range.since === "2025-11-01" ? 1 : 2;
      const filter = JSON.parse(p("filtering") ?? "[]") as { field: string; value: string[] }[];
      const scope = filter.find((f) => f.field === "adset.id")?.value;
      const inScope = adsetIds.map((id, i) => ({ id, i })).filter((x) => !scope || scope.includes(x.id));
      const days: string[] = [];
      if (p("time_increment") && range.since && range.until) for (let d = new Date(`${range.since}T00:00:00Z`); d.toISOString().slice(0, 10) <= range.until; d.setUTCDate(d.getUTCDate() + Number(p("time_increment")))) days.push(d.toISOString().slice(0, 10));
      let rows: Record<string, unknown>[] = [];
      const metric = (k: number) => ({ spend: String(100 * k), impressions: String(1000 * k), reach: String(800 * k), cpm: "100", inline_link_clicks: String(30 * k) });
      switch (p("level")) {
        case "adset":
          rows = inScope.flatMap(({ id, i }) => (days.length ? days : [range.since]).map((day) => ({ adset_id: id, campaign_id: `c${i % 4}`, spend: String(50 + i), ...actionsFor(i, scale), date_start: day })));
          break;
        case "account":
          rows = (days.length ? days : [range.since]).map((day) => ({ ...metric(inScope.length * scale), actions: [a("landing_page_view", inScope.length * 10)], date_start: day }));
          break;
        case "campaign":
          rows = [0, 1, 2, 3].map((c) => ({ campaign_id: `c${c}`, campaign_name: `Campaign ${c}`, ...metric(c + 1) }));
          break;
        case "ad":
          rows = Array.from({ length: 40 }, (_, i) => ({ ad_id: `ad${i}`, ad_name: `Ad ${i}`, adset_id: adsetIds[i % 30], adset_name: `Set ${i % 30}`, campaign_name: `Campaign ${i % 4}`, spend: String(500 - i), ...actionsFor(i % 30, scale) }));
          break;
      }
      // Paged like Meta: `limit` rows per page with a `next` link.
      const limit = Number(p("limit") ?? 25);
      const after = Number(p("after") ?? 0);
      const page = rows.slice(after, after + limit);
      const next = after + limit < rows.length ? (() => { const u = new URL(url); u.searchParams.set("after", String(after + limit)); return String(u); })() : undefined;
      return json({ data: page, ...(next ? { paging: { next } } : {}) });
    }
    const o = objects.get(path);
    if (o) return json(only(o));
    return fail(`unknown ${path}`);
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

/**
 * Holds every request and answers them together in "rounds": requests made while a round is pending join it. The
 * number of rounds is how many Meta round trips the report waits for one after another (its critical path).
 */
export function inRounds(inner: typeof fetch, gapMs = 15): { fetch: typeof fetch; rounds: () => number } {
  let queue: (() => void)[] = [];
  let rounds = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    rounds++;
    const q = queue;
    queue = [];
    for (const go of q) go();
  };
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    await new Promise<void>((go) => {
      queue.push(go);
      timer ??= setTimeout(flush, gapMs);
    });
    return inner(input, init);
  }) as typeof fetch;
  return { fetch: f, rounds: () => rounds };
}
