/**
 * Club Shop shared rules (lib/shop.ts, production module) + redesign wiring checks.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  FULFILMENT_STATUSES,
  fulfilmentLabel,
  moqProgress,
  initialFulfilmentStatus,
  displayFulfilmentStatus,
  priceMerchSelection,
  orderSource,
  ShopPriceError,
} from "../lib/shop.ts";
import { calculateAuthoritativeMerchPrice } from "../lib/razorpay-order.ts";

const merch = {
  basePrice: 1000,
  minOrderQuantity: 3,
  customFields: [
    { name: "Size", options: [{ value: "M", priceModifierType: "None" }, { value: "L", priceModifierType: "None", priceModifierValue: 999 }] },
    { name: "Sleeve", options: [{ value: "Half", priceModifierType: "None" }, { value: "Full", priceModifierType: "Add", priceModifierValue: 200 }] },
  ],
};

describe("fulfilment statuses", () => {
  it("stored values are unchanged; labels are clearer", () => {
    assert.deepEqual([...FULFILMENT_STATUSES], ["Order Placed", "Awaiting Min Order Qnty", "Ready to Place Order", "Order Received", "Fulfilled"]);
    assert.deepEqual(FULFILMENT_STATUSES.map(fulfilmentLabel), ["Order Placed", "Awaiting Minimum Quantity", "Ready for Vendor Order", "Received by Club", "Delivered to Player"]);
    assert.equal(fulfilmentLabel("Something Old"), "Something Old", "unknown stored values are shown as-is");
  });
});

describe("one MOQ rule", () => {
  const paid = (q = 1) => ({ paymentStatus: "Paid", quantity: q });
  it("counts PAID quantity since the batch baseline", () => {
    assert.equal(moqProgress(merch, [paid(), paid(), { paymentStatus: "Unpaid" }]).units, 2);
    assert.equal(moqProgress(merch, [paid(2), paid()]).reached, true);
    assert.equal(moqProgress({ ...merch, targetBaseline: 3 }, [paid(2), paid()]).units, 0, "new batch starts at 0");
    assert.equal(moqProgress({ ...merch, minOrderQuantity: 0 }, []).moq, 1);
  });
  it("a new order's status uses the same rule; unpaid orders don't count", () => {
    assert.equal(initialFulfilmentStatus(merch, [paid(), paid()], { quantity: 1, paid: true }), "Ready to Place Order");
    assert.equal(initialFulfilmentStatus(merch, [paid(), paid()], { quantity: 1, paid: false }), "Awaiting Min Order Qnty");
  });
  it("display: an awaiting order in a reached batch shows as ready; other statuses untouched", () => {
    assert.equal(displayFulfilmentStatus({ orderStatus: "Awaiting Min Order Qnty" }, true), "Ready to Place Order");
    assert.equal(displayFulfilmentStatus({ orderStatus: "Awaiting Min Order Qnty" }, false), "Awaiting Min Order Qnty");
    assert.equal(displayFulfilmentStatus({ orderStatus: "Fulfilled" }, false), "Fulfilled");
  });
});

describe("server price", () => {
  it("base + 'Add' modifiers only, times quantity; agrees with the Razorpay checkout price", () => {
    const p = priceMerchSelection(merch, { Size: "L", Sleeve: "Full" }, 2);
    assert.equal(p.unitPrice, 1200, "a 'None' option never adds its stray value");
    assert.equal(p.total, 2400);
    for (const sel of [{ Size: "M", Sleeve: "Half" }, { Size: "L", Sleeve: "Full" }]) {
      assert.equal(priceMerchSelection(merch, sel).total, calculateAuthoritativeMerchPrice(merch, sel));
    }
  });
  it("rejects unknown, invalid and missing options and bad quantities", () => {
    assert.throws(() => priceMerchSelection(merch, { Size: "M", Sleeve: "Half", X: "1" }), ShopPriceError);
    assert.throws(() => priceMerchSelection(merch, { Size: "XXL", Sleeve: "Half" }), ShopPriceError);
    assert.throws(() => priceMerchSelection(merch, { Size: "M" }), ShopPriceError);
    assert.throws(() => priceMerchSelection(merch, { Size: "M", Sleeve: "Half" }, 21), ShopPriceError);
  });
  it("order source", () => {
    assert.equal(orderSource({ isManual: true }), "admin");
    assert.equal(orderSource({ orderSource: "admin" }), "admin");
    assert.equal(orderSource({}), "player");
  });
});

describe("redesign wiring", () => {
  const src = (f) => fs.readFileSync(f, "utf8");
  it("Admin Shop: one order workspace with the required columns and filters; no WhatsApp report, no My Orders", () => {
    const a = src("components/shop/AdminShop.tsx");
    for (const col of ["Date", "Player", "Product", "Qty", "Amount", "Payment", "Fulfilment", "Source"]) assert.match(a, new RegExp(`<th[^>]*>${col}</th>`), col);
    for (const f of ["order-search", "filter-product", "filter-payment", "filter-fulfilment", "filter-source", "filter-from", "filter-to"]) assert.ok(a.includes(`"${f}"`), f);
    assert.doesNotMatch(a.replace(/\/\*[\s\S]*?\*\//g, ""), /WhatsApp|My Orders/);
    assert.match(a, /store\.shopOrderAction\("markCashPaid"/);
    assert.match(src("components/shop/AdminShop.tsx"), /data-testid="admin-shop-new-order"/);
    assert.doesNotMatch(src("components/club/ClubShopPanel.tsx").replace(/\/\*[\s\S]*?\*\//g, ""), /"reports"|"store"|View Shop/);
  });
  it("manual orders exclude the admin's own player profile and require a payment choice", () => {
    const a = src("components/shop/AdminShop.tsx");
    assert.match(a, /p\.id !== ownPlayerId/);
    assert.match(a, /disabled=\{!player \|\| !price \|\| !paymentMode \|\| saving\}/);
  });
  it("product images upload to the existing Firebase Storage bucket and save to merchandises.imageUrl", () => {
    assert.match(src("lib/shop-image-server.ts"), /firebaseConfig\.storageBucket/);
    assert.match(src("components/shop/AdminShop.tsx"), /imageUrl: imageUrl \|\| ""/);
    assert.match(src("components/shop/shop-ui.tsx"), /data-testid="product-image-placeholder"/);
  });
  it("the browser never writes merchOrders: no client update/delete helpers, Finance leaves merch payments to the webhook", () => {
    const store = src("hooks/useStore.ts");
    assert.doesNotMatch(store, /updateMerchOrder|deleteMerchOrder/);
    assert.doesNotMatch(src("components/FinanceTab.tsx"), /updateMerchOrder/);
  });
});

describe("Finance ledger: Shop payments are counted by how they were actually paid", () => {
  it("an admin 'add to dues' order paid online is Razorpay money; cash collection is cash; older orders keep the old rule", async () => {
    const { buildTransactionsLedger } = await import("../lib/transactions-ledger.ts");
    const base = { playerId: "p", playerName: "P", merchId: "m", merchName: "Cap", price: 500, paymentStatus: "Paid", orderStatus: "Order Placed", createdAt: { seconds: 1 } };
    const r = buildTransactionsLedger({
      merchOrders: [
        { ...base, id: "dues-online", isManual: true, paymentMethod: "razorpay", razorpayPaymentId: "pay_1" },
        { ...base, id: "cash", isManual: true, paymentMethod: "cash" },
        { ...base, id: "legacy-manual", isManual: true },
        { ...base, id: "legacy-online", isManual: false },
        { ...base, id: "unpaid", paymentStatus: "Unpaid" },
      ],
    });
    const channel = Object.fromEntries(r.transactions.map((t) => [t.id, t.channel]));
    assert.deepEqual(channel, { "merch_dues-online": "razorpay", merch_cash: "cash", "merch_legacy-manual": "cash", "merch_legacy-online": "razorpay" });
  });
});
