import { expect, type Page } from "@playwright/test";

/**
 * Stand-ins for the gateways' own scripts (docs/PAYMENTS.md "Checkout pop-ups"): each opens a small window on top of the
 * page with Pay, Fail and Close, pays at the mock (servers/mocks.ts) and answers the page as the real script does.
 */
const MOCK = "http://localhost:4010";

/** Shared by every stand-in: the window itself, and `asrPay(gateway, ref)`. */
const BASE = `
  window.asrOpened = window.asrOpened || [];
  window.asrPay = async function (gateway, ref, more) {
    var r = await fetch("${MOCK}/__mock/window-pay", { method: "POST", body: JSON.stringify(Object.assign({ gateway: gateway, ref: ref }, more || {})) });
    return r.json();
  };
  window.asrWindow = function (gateway, options, on) {
    window.asrOpened.push({ gateway: gateway, options: JSON.parse(JSON.stringify(options)) });
    var w = document.createElement("div");
    w.setAttribute("data-gateway-window", gateway);
    w.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:#fff;pointer-events:auto";
    ["Pay", "Fail", "Close"].forEach(function (name) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = name + " in window";
      b.onclick = async function () {
        if (name !== "Fail" || !on.stay) w.remove();
        await on[name]();
      };
      w.appendChild(b);
    });
    document.body.appendChild(w);
  };`;

const SCRIPTS: Record<string, [RegExp, string]> = {
  razorpay: [/^https:\/\/checkout\.razorpay\.com\//, `
  window.Razorpay = function (o) {
    var fns = {};
    this.on = function (e, fn) { fns[e] = fn; };
    this.open = function () {
      function post(data) {
        var f = document.createElement("form");
        f.method = "post";
        f.action = o.callback_url;
        Object.keys(data).forEach(function (k) { var i = document.createElement("input"); i.name = k; i.value = data[k]; f.appendChild(i); });
        document.body.appendChild(f);
        f.submit();
      }
      asrWindow("razorpay", o, {
        stay: !o.redirect,
        Pay: async function () { var r = await asrPay("razorpay", o.order_id); delete r.page; if (o.redirect) post(r); else o.handler(r); },
        Fail: async function () { if (o.redirect) post({ "error[code]": "BAD_REQUEST_ERROR" }); else if (fns["payment.failed"]) fns["payment.failed"]({}); },
        Close: async function () { o.modal.ondismiss(); },
      });
    };
  };`],
  cashfree: [/^https:\/\/sdk\.cashfree\.com\//, `
  window.Cashfree = function (c) {
    return { checkout: function (o) { return new Promise(function (resolve) {
      asrWindow("cashfree", Object.assign({}, c, o), {
        Pay: async function () { await asrPay("cashfree", o.paymentSessionId.replace("session_", "")); resolve({ paymentDetails: { paymentMessage: "Payment finished. Check status." } }); },
        Fail: async function () { resolve({ error: { message: "Payment failed" } }); },
        Close: async function () { resolve({ error: { message: "Payment popup closed" } }); },
      });
    }); } };
  };`],
  payu: [/^https:\/\/jssdk-uat\.payu\.in\//, `
  window.bolt = { launch: function (d, h) {
    var amount = Math.round(Number(d.amount) * 100);
    asrWindow("payu", d, {
      Pay: async function () { await asrPay("payu", d.txnid, { amount: amount }); h.responseHandler({ response: { txnStatus: "SUCCESS" } }); },
      Fail: async function () { await asrPay("payu", d.txnid, { amount: amount, fail: true }); h.responseHandler({ response: { txnStatus: "FAILED" } }); },
      Close: async function () { h.responseHandler({ response: { txnStatus: "CANCEL" } }); },
    });
  } };`],
  instamojo: [/^https:\/\/js\.instamojo\.com\//, `
  window.Instamojo = (function () {
    var h = {};
    return { configure: function (o) { h = o.handlers; }, close: function () {}, open: function (url) {
      asrWindow("instamojo", { url: url }, {
        Pay: async function () { await asrPay("instamojo", url.split("/").pop()); h.onSuccess({}); },
        Fail: async function () { h.onFailure({}); },
        Close: async function () { h.onClose(); },
      });
    } };
  })();`],
  // Stripe has no window of its own: this is the form inside ours, which sends the page on by itself once paid.
  stripe: [/^https:\/\/js\.stripe\.com\//, `
  window.Stripe = function (key) {
    return { initEmbeddedCheckout: async function (o) {
      window.asrOpened.push({ gateway: "stripe", options: { key: key, clientSecret: o.clientSecret } });
      return { destroy: function () {}, mount: function (el) {
        var b = document.createElement("button");
        b.textContent = "Pay in window";
        b.onclick = async function () { var r = await asrPay("stripe", o.clientSecret.split("_secret_")[0]); location.href = r.page; };
        el.appendChild(b);
      } };
    } };
  };`],
  // PayPal's button goes inside ours; clicking it opens PayPal's own pop-up, where the buyer approves.
  paypal: [/^https:\/\/www\.paypal\.com\/sdk\/js/, `
  var src = document.currentScript && document.currentScript.src;
  window.paypal = { FUNDING: { PAYPAL: "paypal" }, Buttons: function (o) {
    return { isEligible: function () { return true; }, close: function () {}, render: async function (el) {
      var ref = await o.createOrder();
      window.asrOpened.push({ gateway: "paypal", options: { orderRef: ref, src: src } });
      [["Pay", async function () { await asrPay("paypal", ref); await o.onApprove({ orderID: ref }, { restart: function () {} }); }], ["Close", async function () { o.onCancel(); }]].forEach(function (x) {
        var b = document.createElement("button");
        b.type = "button";
        b.textContent = x[0] + " in window";
        b.onclick = x[1];
        el.appendChild(b);
      });
    } };
  } };`],
};

export type Gateway = "razorpay" | "stripe" | "cashfree" | "payu" | "instamojo" | "paypal";

/** Serves the stand-in scripts on this page (before it's opened). */
export async function gatewayWindows(page: Page) {
  for (const [match, body] of Object.values(SCRIPTS)) await page.route(match, (r) => r.fulfill({ contentType: "application/javascript", body: `(function(){${BASE}${body}})();` }));
}

/** PayPal's own page: the app only sends buyers to paypal.com, where the mock's page stands in for it. */
export async function paypalPage(page: Page) {
  await page.route(/\/api\/pay\/fallback\//, async (r) => {
    const res = await r.fetch({ maxRedirects: 0 });
    const to = new URL(res.headers().location ?? "/", MOCK);
    if (to.origin !== "https://www.sandbox.paypal.com") return r.fulfill({ response: res });
    await r.fulfill({ status: 302, headers: { location: `${MOCK}/pp/${to.searchParams.get("token")}` } });
  });
}

/** What the last window was opened with. */
export async function lastWindow(page: Page) {
  await expect(page.locator("[data-gateway-window], [data-stripe-window], [data-paypal-window]")).toBeVisible();
  const all = await page.evaluate(() => (window as unknown as { asrOpened?: { gateway: string; options: Record<string, unknown> }[] }).asrOpened ?? []);
  expect(all.length).toBeGreaterThan(0);
  return { ...all.at(-1)!, count: all.length };
}

export const inWindow = (page: Page, what: "Pay" | "Fail" | "Close") => page.getByRole("button", { name: `${what} in window` });

/** Connects a gateway in test mode on the Payment gateways page. */
export async function connectGateway(page: Page, subAccountId: string, gateway: Gateway) {
  await page.goto(`/s/${subAccountId}/payments/gateways`);
  const name = { razorpay: "Razorpay", stripe: "Stripe", cashfree: "Cashfree", payu: "PayU", instamojo: "Instamojo", paypal: "PayPal" }[gateway];
  await page.getByRole("button", { name: `Connect ${name}` }).click();
  const dialog = page.getByRole("dialog");
  const fill = async (fields: [RegExp, string][]) => {
    for (const [label, value] of fields) await dialog.getByLabel(label).fill(value);
  };
  if (gateway === "razorpay") await fill([[/^Key id/, "rzp_test_e2epop"], [/^Key secret/, "e2e_test_secret"], [/^Webhook secret/, "e2e_webhook_secret"]]);
  if (gateway === "stripe") await fill([[/^Secret key/, "sk_test_e2epopups0001"], [/^Publishable key/, "pk_test_e2epopups0001"], [/^(Webhook )?[Ss]igning secret|^Webhook secret/, "whsec_e2epopups"]]);
  if (gateway === "cashfree") await fill([[/^App ID/, "TEST_e2e_app_02"], [/^Secret key/, "cfsk_ma_test_e2esecret02"]]);
  if (gateway === "payu") await fill([[/key/i, "e2eKey1"], [/salt/i, "e2eSalt12345"]]);
  if (gateway === "instamojo") await fill([[/^Client ID/i, "e2eClientId00001"], [/^Client secret/i, "e2eClientSecret01"], [/salt/i, "e2ePrivateSalt01"]]);
  if (gateway === "paypal") await fill([[/^Client ID/, "AYe2eClientId-0123456789_abcdefghij"], [/^Secret/, "EGe2eSecret-0123456789_abcdefghijkl"]]);
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: `Manage ${name}` })).toBeVisible();
}
