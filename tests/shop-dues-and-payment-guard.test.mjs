/**
 * F-03 / F-04 (Shop review follow-up) — production modules, no emulator.
 *  - lib/player-dues.ts: unpaid Shop orders count toward the player's total, once each.
 *  - lib/shop.ts pendingPaymentForOrder: which pending My Dues checkouts block admin actions.
 *  - Source checks: admin Dues report / Table View include Shop dues without an otherFees write.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { calculatePlayerDues } from "../lib/player-dues.ts";
import { pendingPaymentForOrder, PENDING_PAYMENT_WINDOW_MS } from "../lib/shop.ts";

const me = [{ id: "p1", name: "Me" }];
const otherFees = [{ id: "f1", playerId: "p1", title: "Kit", amount: 300, status: "Unpaid" }];
const shop = (id, extra = {}) => ({ id, playerId: "p1", merchName: "Cap", price: 499, paymentStatus: "Unpaid", orderStatus: "Order Placed", ...extra });

describe("F-03 calculatePlayerDues includes unpaid Shop orders", () => {
  it("adds them to the total and the count, each order once", () => {
    const d = calculatePlayerDues(me, [], [], otherFees, [shop("o1"), shop("o1"), shop("o2", { price: 1200 })]);
    assert.equal(d.shopDue, 1699);
    assert.equal(d.otherFeeDue, 300);
    assert.equal(d.totalDue, 1999);
    assert.equal(d.dueCount, 3);
    assert.deepEqual(d.unpaidShopOrders.map((o) => o.id), ["o1", "o2"]);
  });
  it("ignores paid, failed, ₹0 and other players' orders", () => {
    const d = calculatePlayerDues(me, [], [], [], [
      shop("paid", { paymentStatus: "Paid" }),
      shop("failed", { paymentStatus: "Failed" }),
      shop("free", { price: 0 }),
      shop("theirs", { playerId: "p2" }),
    ]);
    assert.equal(d.totalDue, 0);
    assert.equal(d.hasDues, false);
  });
  it("callers that pass no orders are unchanged (match and other fees only)", () => {
    const d = calculatePlayerDues(me, [], [], otherFees);
    assert.equal(d.totalDue, 300);
    assert.equal(d.shopDue, 0);
    assert.deepEqual(d.unpaidShopOrders, []);
  });
  it("Home, the header total, Profile and WhatsApp reminders pass Shop orders", () => {
    assert.match(fs.readFileSync("components/HomeTab.tsx", "utf8"), /calculatePlayerDues\(myPlayers, payments, matches, store\.otherFees, store\.merchOrders\)/);
    assert.match(fs.readFileSync("components/profile/PlayerProfileHub.tsx", "utf8"), /store\.otherFees, store\.merchOrders\)/);
    assert.match(fs.readFileSync("app/page.tsx", "utf8"), /store\.otherFees,\s*store\.merchOrders,\s*\);/);
    assert.match(fs.readFileSync("app/page.tsx", "utf8"), /const MERCH_TABS = new Set\(\["home", "club", "shop", "finance", "profile"\]\);/);
    const r = fs.readFileSync("lib/reminder-server.ts", "utf8");
    assert.match(r, /calculatePlayerDues\(\[player\], playerPayments, matches, playerOtherFees, playerMerchOrders\)/);
    assert.match(r, /unpaidShopOrders\.map\(\(o\) => `Shop: /);
  });
  it("admin Dues report and Table View list Shop dues; the Table View never settles them as otherFees", () => {
    const t = fs.readFileSync("components/DuesAndRemindersTab.tsx", "utf8");
    assert.equal((t.match(/o\.playerId === p\.id && o\.paymentStatus === "Unpaid" && Number\(o\.price\) > 0/g) || []).length, 2);
    assert.match(t, /<option value="shop">Club Shop Only<\/option>/);
    assert.match(t, /d\.type === "shop" \? \(\s*\/\/[^\n]*\n\s*<span data-testid="dues-shop-collect-hint"/);
    assert.match(t, /if \(due\.type === "shop"\) return onClose\(\);/);
  });
});

describe("F-04 pendingPaymentForOrder", () => {
  const now = 10_000_000_000;
  const intent = (id, extra = {}) => ({
    id,
    data: { type: "finance_dues", playerId: "p1", status: "pending", createdAt: { seconds: (now - 5 * 60_000) / 1000 }, items: [{ type: "merch", merchId: "o1", amount: 499 }], ...extra },
  });
  it("finds a recent pending My Dues checkout that includes the order", () => {
    assert.deepEqual(pendingPaymentForOrder([intent("i1")], "o1", now), { intentId: "i1", startedAtMs: now - 5 * 60_000 });
  });
  it("ignores paid / other-order / match-only / stale checkouts", () => {
    assert.equal(pendingPaymentForOrder([intent("i1", { status: "paid" })], "o1", now), null);
    assert.equal(pendingPaymentForOrder([intent("i1")], "o2", now), null);
    assert.equal(pendingPaymentForOrder([intent("i1", { items: [{ type: "match", matchId: "m", paymentId: "o1" }] })], "o1", now), null);
    const stale = { seconds: (now - PENDING_PAYMENT_WINDOW_MS - 1000) / 1000 };
    assert.equal(pendingPaymentForOrder([intent("i1", { createdAt: stale })], "o1", now), null);
  });
  it("admin cash / delete / amount edits are guarded; the UI asks before overriding", () => {
    const r = fs.readFileSync("app/api/admin/shop/orders/route.ts", "utf8");
    for (const what of ['pendingPaymentGuard("record cash")', 'pendingPaymentGuard("change the amount")', 'pendingPaymentGuard("delete it")']) assert.ok(r.includes(what), what);
    assert.doesNotMatch(r.slice(r.indexOf('if (action === "fulfilment")'), r.indexOf('if (action === "markCashPaid")')), /pendingPaymentGuard/, "fulfilment is not blocked");
    const a = fs.readFileSync("components/shop/AdminShop.tsx", "utf8");
    assert.match(a, /if \(e\?\.code !== "PAYMENT_IN_PROGRESS"\) throw e;/);
    assert.match(a, /return await call\(\{ confirmPendingPayment: true \}\);/);
  });
});
