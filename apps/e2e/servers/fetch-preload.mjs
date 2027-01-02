/**
 * Loaded into the app's Node process for the end-to-end tests only (NODE_OPTIONS=--import=…).
 * Server-side fetch calls to Razorpay, Stripe, the PayU / Cashfree / Instamojo / PayPal test hosts, Amazon (SES, SNS, S3, STS), Resend, Facebook's Graph API and Google
 * (OAuth tokens, the account's email, Calendar, Drive) Composio (Zoom connections), Google's push service (FCM), Microsoft Clarity's Data Export API, NeverBounce, Twilio Lookup, the voice providers (ElevenLabs, Sarvam AI, Gemini) and OpenAI's and Anthropic's chat APIs (Build with AI) go to the local
 * mock (servers/mocks.ts) instead, as does 93.184.216.34, the stand-in for a prospect's website (Prospecting audits,
 * an IP address so no DNS lookup is needed); every other outside host is refused, so a test run never reaches a
 * real (paid) service. Local addresses pass through unchanged.
 */
const MOCK = process.env.E2E_MOCK_URL ?? "http://127.0.0.1:4010";
const MOCKED = [/^api\.razorpay\.com$/, /^api\.stripe\.com$/, /^sandbox\.cashfree\.com$/, /^test\.instamojo\.com$/, /^test\.payu\.in$/, /^api-m\.sandbox\.paypal\.com$/, /\.amazonaws\.com$/, /^api\.resend\.com$/, /^graph\.facebook\.com$/, /^oauth2\.googleapis\.com$/, /^openidconnect\.googleapis\.com$/, /^www\.googleapis\.com$/, /^backend\.composio\.dev$/, /^93\.184\.216\.34$/, /^fcm\.googleapis\.com$/, /^api\.openai\.com$/, /^api\.anthropic\.com$/, /^api\.x\.ai$/, /^api\.groq\.com$/, /^www\.clarity\.ms$/, /^api\.neverbounce\.com$/, /^lookups\.twilio\.com$/, /^docs\.google\.com$/, /^api\.elevenlabs\.io$/, /^api\.sarvam\.ai$/, /^generativelanguage\.googleapis\.com$/];
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/;
const realFetch = globalThis.fetch;

globalThis.fetch = async function e2eFetch(input, init) {
  const req = input instanceof Request ? input : null;
  const url = new URL(req ? req.url : String(input instanceof URL ? input.href : input));
  if (LOCAL.test(url.hostname)) return realFetch(input, init);
  if (MOCKED.some((r) => r.test(url.hostname))) {
    const target = `${MOCK}/svc/${url.hostname}${url.pathname}${url.search}`;
    const method = init?.method ?? req?.method ?? "GET";
    const headers = new Headers(req?.headers);
    for (const [k, v] of new Headers(init?.headers ?? {})) headers.set(k, v);
    let body = init?.body ?? (req && method !== "GET" && method !== "HEAD" ? await req.clone().arrayBuffer() : undefined);
    return realFetch(target, { method, headers, body, redirect: init?.redirect ?? "follow", signal: init?.signal, ...(body && typeof body === "object" && "getReader" in body ? { duplex: "half" } : {}) });
  }
  console.warn(`[e2e] blocked outside request: ${url.origin}${url.pathname}`);
  return new Response(JSON.stringify({ error: { description: `e2e: ${url.hostname} is not reachable in tests` } }), { status: 503, headers: { "content-type": "application/json" } });
};
