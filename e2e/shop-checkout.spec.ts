/**
 * F-01 regression: the Player Store can start Razorpay Checkout when it is opened directly
 * (no Finance / Matches / Studio visit first, so nothing else has loaded the script).
 *
 * Local dev server + synthetic session. No network: the Checkout script and the order API are
 * served by page.route stubs. The order API must only be called AFTER the script loaded, and
 * never when the script fails to load.
 */
import { test, expect, Page } from "@playwright/test";
import { injectSyntheticSession } from "./helpers/synthetic-session";

const PRODUCTS = [
  { id: "m-cap", name: "Club Cap", description: "Black club cap", category: "Cap", basePrice: 499, sizes: [], specs: [], minOrderQuantity: 1, status: "Accepting Orders" },
];
const STUB = `window.Razorpay = function (opts) {
  window.__rzp = { opts: opts, opened: false, at: Date.now() };
  this.on = function () {};
  this.open = function () { window.__rzp.opened = true; };
};`;

async function openStoreDirectly(page: Page, uid: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await injectSyntheticSession(page, { uid, role: "player", features: { shop: true } });
  await page.addInitScript((products) => {
    const s = (window as any).__KAVACH_TEST_STORE__;
    s.merchandises = products;
    s.merchOrders = [];
  }, PRODUCTS);
  await page.goto("/");
  await expect(page.locator('[data-testid="player-home-container"]')).toBeVisible({ timeout: 60_000 });
  expect(await page.locator("#razorpay-checkout-js").count(), "nothing has loaded Checkout yet").toBe(0);
  await page.evaluate(() => (window as any).__KAVACH_NAVIGATE_TAB__("shop"));
  await expect(page.locator('[data-testid="player-shop"]')).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-testid="shop-product-card"]').first().click();
}

test("Player Store opened directly: Pay loads Checkout once, then creates the order and opens Checkout", async ({ page }) => {
  const events: string[] = [];
  await page.route("https://checkout.razorpay.com/**", async (route) => {
    events.push("script");
    await route.fulfill({ status: 200, contentType: "application/javascript", body: STUB });
  });
  await page.route("**/api/razorpay/order", async (route) => {
    events.push("order");
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "order_stub1", amount: 49900, currency: "INR", intentId: "intent_stub1", keyId: "rzp_test_stub" }) });
  });
  await openStoreDirectly(page, "chk-direct");
  await page.locator('[data-testid="shop-pay-button"]').click();
  await expect.poll(() => page.evaluate(() => (window as any).__rzp?.opened === true)).toBe(true);
  expect(events[0]).toBe("script");
  expect(events.filter((e) => e === "order")).toHaveLength(1);
  expect(await page.locator("#razorpay-checkout-js").count(), "one shared script tag").toBe(1);
  const opts = await page.evaluate(() => (window as any).__rzp.opts);
  expect(opts.order_id).toBe("order_stub1");
  expect(opts.key).toBe("rzp_test_stub");
});

test("Player Store: if Checkout can't load, no order or reservation is created and the player is told", async ({ page }) => {
  let orderCalls = 0;
  await page.route("https://checkout.razorpay.com/**", (route) => route.abort());
  await page.route("**/api/razorpay/order", async (route) => {
    orderCalls += 1;
    await route.fulfill({ status: 500, body: "{}" });
  });
  await openStoreDirectly(page, "chk-fail");
  await page.locator('[data-testid="shop-pay-button"]').click();
  await expect(page.getByText(/Online payments couldn't load/)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-testid="shop-pay-button"]')).toBeEnabled();
  expect(orderCalls).toBe(0);
});
