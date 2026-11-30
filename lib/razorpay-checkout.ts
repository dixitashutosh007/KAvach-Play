/**
 * Razorpay Checkout script loader (client).
 *
 * Same convention as FinanceTab / StudioTab / MatchesTab: one <script id="razorpay-checkout-js">
 * from checkout.razorpay.com. Unlike those mount-time loaders, this RESOLVES only when
 * `window.Razorpay` actually exists, so a caller can wait for it before creating any order or
 * payment reservation. An existing tag (added by another screen) is reused, never duplicated;
 * a failed load removes its tag so a later attempt can retry.
 */
export const RAZORPAY_CHECKOUT_SCRIPT_ID = "razorpay-checkout-js";
export const RAZORPAY_CHECKOUT_SRC = "https://checkout.razorpay.com/v1/checkout.js";
export const RAZORPAY_LOAD_TIMEOUT_MS = 15_000;

type Env = { document: Document; window: any; timeoutMs?: number };

let inflight: Promise<any> | null = null;

/** Tests only: forget a cached in-flight load. */
export function resetRazorpayCheckoutLoaderForTesting() {
  inflight = null;
}

export function loadRazorpayCheckout(env?: Partial<Env>): Promise<any> {
  const win = env?.window ?? (typeof window !== "undefined" ? window : undefined);
  const doc = env?.document ?? (typeof document !== "undefined" ? document : undefined);
  if (!win || !doc) return Promise.reject(new Error("Online payments are only available in the browser."));
  if (win.Razorpay) return Promise.resolve(win.Razorpay);
  if (inflight) return inflight;
  const timeoutMs = env?.timeoutMs ?? RAZORPAY_LOAD_TIMEOUT_MS;

  inflight = new Promise((resolve, reject) => {
    let script = doc.getElementById(RAZORPAY_CHECKOUT_SCRIPT_ID) as HTMLScriptElement | null;
    if (!script) {
      script = doc.createElement("script");
      script.id = RAZORPAY_CHECKOUT_SCRIPT_ID;
      script.src = RAZORPAY_CHECKOUT_SRC;
      script.async = true;
      doc.body.appendChild(script);
    }
    const tag = script;
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      tag.removeEventListener("load", onLoad);
      tag.removeEventListener("error", onError);
      if (ok && win.Razorpay) return resolve(win.Razorpay);
      // Let a later attempt add a fresh tag (e.g. the connection came back).
      tag.remove?.();
      inflight = null;
      reject(new Error("Online payments couldn't load. Check your connection and try again."));
    };
    const onLoad = () => finish(true);
    const onError = () => finish(false);
    tag.addEventListener("load", onLoad);
    tag.addEventListener("error", onError);
    const timer = setTimeout(() => finish(Boolean(win.Razorpay)), timeoutMs);
    // A tag added earlier may already have finished loading.
    if (win.Razorpay) finish(true);
  });
  return inflight;
}
