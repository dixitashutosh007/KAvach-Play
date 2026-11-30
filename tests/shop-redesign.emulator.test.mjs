/**
 * Shop redesign (2026-11-29) — production route handlers against the Firestore emulator.
 *
 *  POST /api/shop/orders            admin manual orders (cash / dues), player orders, pricing, MOQ
 *  POST /api/admin/shop/orders      fulfilment, cash collection, reversal, edit, delete (+ audit)
 *  POST /api/admin/shop/product-image  upload (Storage stubbed: no network)
 *  POST /api/razorpay/order + webhook  an admin "add to dues" order is paid through My Dues
 *
 * Stubbed: only the Razorpay SDK (no network) and the Storage bucket. Auth uses the test bypass
 * headers (NODE_ENV=test + KAVACH_TEST_AUTH_BYPASS=true, set by npm run test:emulator).
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const skip =
  (!emulatorHost && "FIRESTORE_EMULATOR_HOST not set (run via npm run test:emulator)") ||
  (process.env.KAVACH_TEST_AUTH_BYPASS !== "true" && "KAVACH_TEST_AUTH_BYPASS not set (run via npm run test:emulator)");
const SECRET = "whsec_shop_emulator_only";

describe("Shop redesign: orders, payments, fulfilment and audit (Firestore emulator)", { skip }, () => {
  let db, serverDb, shopOrdersPOST, adminOrdersPOST, imagePOST, orderPOST, webhookPOST, setUploader;
  let seq = 0;
  const saved = {};

  before(async () => {
    Object.assign(process.env, {
      NODE_ENV: "test",
      AWS_BRANCH: "main",
      NEXT_PUBLIC_FIRESTORE_DATABASE_ID: "ai-studio-cae01507-23c3-4ee4-92c8-848c4cf7d412",
      RAZORPAY_WEBHOOK_SECRET: SECRET,
      RAZORPAY_KEY_ID: "stub_key_id_not_real",
      NEXT_PUBLIC_RAZORPAY_KEY_ID: "stub_key_id_not_real",
      RAZORPAY_KEY_SECRET: "stub_key_secret_not_real",
    });
    const { default: Razorpay } = await import("razorpay");
    let n = 0;
    Razorpay.prototype.addResources = function () {
      const refuse = () => { throw new Error("Network access to Razorpay is forbidden in tests."); };
      this.api = { get: refuse, post: refuse, put: refuse, patch: refuse, delete: refuse };
      this.orders = { create: async (o) => ({ id: `order_stubShop${++n}x${Date.now()}`, amount: o.amount, currency: o.currency, receipt: o.receipt, status: "created", notes: {} }), all: refuse, fetch: refuse };
    };
    const { initializeApp, getApps } = await import("firebase-admin/app");
    const { getFirestore } = await import("firebase-admin/firestore");
    const app = getApps().length ? getApps()[0] : initializeApp({ projectId: "kavach-shop-test" });
    db = getFirestore(app);
    serverDb = await import("../lib/server-db.ts");
    serverDb.setServerDbForTesting(db);
    ({ POST: shopOrdersPOST } = await import("../app/api/shop/orders/route.ts"));
    ({ POST: adminOrdersPOST } = await import("../app/api/admin/shop/orders/route.ts"));
    ({ POST: imagePOST } = await import("../app/api/admin/shop/product-image/route.ts"));
    ({ POST: orderPOST } = await import("../app/api/razorpay/order/route.ts"));
    ({ POST: webhookPOST } = await import("../app/api/razorpay/webhook/route.ts"));
    ({ setProductImageUploaderForTesting: setUploader } = await import("../lib/shop-image-server.ts"));
    for (const level of ["log", "info", "warn", "error"]) {
      saved[level] = console[level];
      console[level] = () => {};
    }
  });
  after(() => {
    for (const [k, fn] of Object.entries(saved)) console[k] = fn;
    setUploader?.(null);
  });

  // ── helpers ──
  const uid = (p) => `${p}${++seq}x${Date.now()}`;
  const data = async (path) => {
    const s = await db.doc(path).get();
    return s.exists ? s.data() : null;
  };
  const call = async (handler, url, body, headers) => {
    const res = await handler(new Request(`http://localhost${url}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const asClub = (u) => ({ "x-test-uid": u, "x-test-roles": "clubAdmin" });
  const asFinance = (u) => ({ "x-test-uid": u, "x-test-roles": "financeAdmin" });
  const asPlayer = (u) => ({ "x-test-uid": u });
  const place = (body, headers) => call(shopOrdersPOST, "/api/shop/orders", body, headers);
  const manage = (body, headers) => call(adminOrdersPOST, "/api/admin/shop/orders", body, headers);
  const auditsFor = async (entityId) => (await db.collection("auditLogs").where("entityId", "==", entityId).get()).docs.map((d) => d.data());

  async function seed({ moq = 1, basePrice = 1000 } = {}) {
    const merchId = uid("merch");
    await db.doc(`merchandises/${merchId}`).set({
      name: `Jersey ${merchId}`, category: "Jersey", basePrice, minOrderQuantity: moq, status: "Accepting Orders",
      customFields: [
        { name: "Size", options: [{ value: "M", priceModifierType: "None" }, { value: "L", priceModifierType: "None", priceModifierValue: 999 }] },
        { name: "Sleeve", options: [{ value: "Half", priceModifierType: "None" }, { value: "Full", priceModifierType: "Add", priceModifierValue: 200 }] },
      ],
    });
    const playerId = uid("player");
    const playerUid = uid("puid");
    await db.doc(`players/${playerId}`).set({ name: "Rohit Player", authUid: playerUid });
    await db.doc(`appUsers/${playerUid}`).set({ name: "Rohit Player", playerId });
    const adminUid = uid("admin");
    const adminPlayerId = uid("adminplayer");
    await db.doc(`players/${adminPlayerId}`).set({ name: "Club Admin", authUid: adminUid });
    await db.doc(`appUsers/${adminUid}`).set({ name: "Club Admin", playerId: adminPlayerId, isClubAdmin: true });
    return { merchId, playerId, playerUid, adminUid, adminPlayerId };
  }
  const manualBody = (s, extra = {}) => ({
    merchId: s.merchId, playerId: s.playerId, isManual: true, quantity: 1,
    customSelections: { Size: "L", Sleeve: "Full" }, jerseyName: "ROHIT", jerseyNumber: "45",
    idempotencyKey: crypto.randomUUID(), ...extra,
  });

  // ── admin manual orders ──

  it("SH-01 cash collected: Paid, owned by the selected player, creator + collector recorded, audited", async () => {
    const s = await seed();
    const r = await place(manualBody(s, { paymentMode: "cash", price: 1, paymentStatus: "Unpaid" }), asClub(s.adminUid));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const o = await data(`merchOrders/${r.json.id}`);
    assert.equal(o.playerId, s.playerId, "the player owns the order");
    assert.equal(o.price, 1200, "server price: base 1000 + Full sleeve 200 (Size L has no 'Add' modifier); client price ignored");
    assert.equal(o.paymentStatus, "Paid");
    assert.equal(o.paymentMethod, "cash");
    assert.equal(o.cashCollectedByUid, s.adminUid);
    assert.equal(o.cashCollectedByName, "Club Admin");
    assert.ok(o.cashCollectedAt);
    assert.equal(o.createdByUid, s.adminUid);
    assert.equal(o.orderSource, "admin");
    assert.equal(o.isManual, true);
    assert.deepEqual(o.priceBreakdown.items.map((i) => i.priceAdd), [0, 200]);
    const [audit] = await auditsFor(r.json.id);
    assert.equal(audit.action, "created");
    assert.equal(audit.actorId, s.adminUid);
    assert.match(audit.summary, /cash collected by Club Admin/);
  });

  it("SH-02 add to dues: Unpaid order is the due (no otherFees), payable via My Dues; the webhook marks THIS order Paid", async () => {
    const s = await seed();
    const r = await place(manualBody(s, { paymentMode: "dues" }), asClub(s.adminUid));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const before = await data(`merchOrders/${r.json.id}`);
    assert.equal(before.paymentStatus, "Unpaid");
    assert.equal(before.trustedSource, "server");
    assert.equal(before.priceSnapshot.totalAmount, 1200);
    assert.equal((await db.collection(`players/${s.playerId}/otherFees`).get()).size, 0, "no duplicate due in otherFees");

    // The player pays it through the normal My Dues checkout.
    const ord = await call(orderPOST, "/api/razorpay/order", { intentData: { type: "finance_dues", playerId: s.playerId, items: [{ type: "merch", merchId: r.json.id }] } }, asPlayer(s.playerUid));
    assert.equal(ord.status, 200, JSON.stringify(ord.json));
    assert.equal(ord.json.amount, 120000, "amount derived from the order (paise)");
    const pay = `pay_${uid("S")}`;
    const event = { event: "payment.captured", payload: { payment: { entity: { id: pay, order_id: ord.json.id, amount: 120000, currency: "INR", status: "captured", notes: { intentId: ord.json.intentId } } } } };
    const text = JSON.stringify(event);
    const sig = crypto.createHmac("sha256", SECRET).update(text).digest("hex");
    const wh = await webhookPOST(new Request("http://localhost/api/razorpay/webhook", { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": sig }, body: text }));
    assert.equal(wh.status, 200);
    const after = await data(`merchOrders/${r.json.id}`);
    assert.equal(after.paymentStatus, "Paid");
    assert.equal(after.razorpayPaymentId, pay);
    assert.equal(after.paymentMethod, "razorpay");
    assert.equal(after.paymentHistory.at(-1).reference, pay, "transaction reference kept in history");
    assert.equal(after.paymentHistory[0].method, "dues", "original 'added to dues' entry preserved");
    // Paid: the same order is no longer payable.
    const again = await call(orderPOST, "/api/razorpay/order", { intentData: { type: "finance_dues", playerId: s.playerId, items: [{ type: "merch", merchId: r.json.id }] } }, asPlayer(s.playerUid));
    assert.notEqual(again.status, 200);
  });

  it("SH-03 authority: no self-orders for admins, Finance Admin and players cannot place manual orders, players only order for themselves", async () => {
    const s = await seed();
    const self = await place(manualBody(s, { playerId: s.adminPlayerId, paymentMode: "cash" }), asClub(s.adminUid));
    assert.equal(self.status, 403);
    assert.match(self.json.error, /Player Shop/);
    assert.equal((await place(manualBody(s, { paymentMode: "cash" }), asFinance(uid("fin")))).status, 403);
    assert.equal((await place(manualBody(s, { paymentMode: "cash" }), asPlayer(s.playerUid))).status, 403);
    assert.equal((await place(manualBody(s, { paymentMode: "bogus" }), asClub(s.adminUid))).status, 400);
    const noMode = await place(manualBody(s, {}), asClub(s.adminUid));
    assert.equal(noMode.status, 200, "older clients: no payment mode = added to dues, never Paid");
    assert.equal(noMode.json.paymentStatus, "Unpaid");
    // A player ordering for someone else is refused; their own order is theirs and unpaid.
    const other = await seed();
    assert.equal((await place({ merchId: s.merchId, playerId: other.playerId, customSelections: { Size: "M", Sleeve: "Half" } }, asPlayer(s.playerUid))).status, 403);
    const own = await place({ merchId: s.merchId, playerId: s.playerId, isManual: true, paymentStatus: "Paid", customSelections: { Size: "M", Sleeve: "Half" } }, asPlayer(s.playerUid));
    assert.equal(own.status, 200);
    const ownOrder = await data(`merchOrders/${own.json.id}`);
    assert.equal(ownOrder.paymentStatus, "Unpaid", "a player can never mark their own order paid");
    assert.equal(ownOrder.isManual, false);
    assert.equal(ownOrder.orderSource, "player");
  });

  it("SH-04 pricing is server-side: unknown / invalid / missing options are rejected", async () => {
    const s = await seed();
    assert.equal((await place(manualBody(s, { paymentMode: "dues", customSelections: { Size: "M", Sleeve: "Half", Hack: "x" } }), asClub(s.adminUid))).status, 400);
    assert.equal((await place(manualBody(s, { paymentMode: "dues", customSelections: { Size: "XXL", Sleeve: "Half" } }), asClub(s.adminUid))).status, 400);
    assert.equal((await place(manualBody(s, { paymentMode: "dues", customSelections: { Size: "M" } }), asClub(s.adminUid))).status, 400);
    const q = await place(manualBody(s, { paymentMode: "dues", quantity: 3, customSelections: { Size: "M", Sleeve: "Full" } }), asClub(s.adminUid));
    assert.equal(q.status, 200);
    assert.equal((await data(`merchOrders/${q.json.id}`)).price, 3600);
  });

  it("SH-05 idempotent: a retried request creates one order", async () => {
    const s = await seed();
    const body = manualBody(s, { paymentMode: "dues" });
    const a = await place(body, asClub(s.adminUid));
    const b = await place(body, asClub(s.adminUid));
    assert.equal(a.status, 200);
    assert.equal(b.json.deduplicated, true);
    assert.equal(b.json.id, a.json.id);
    assert.equal((await db.collection("merchOrders").where("merchId", "==", s.merchId).get()).size, 1);
  });

  // ── order management ──

  it("SH-06 fulfilment and payment are independent; each change is audited with the actor", async () => {
    const s = await seed();
    const { json } = await place(manualBody(s, { paymentMode: "dues" }), asClub(s.adminUid));
    const f = await manage({ action: "fulfilment", orderId: json.id, orderStatus: "Fulfilled" }, asClub(s.adminUid));
    assert.equal(f.status, 200, JSON.stringify(f.json));
    let o = await data(`merchOrders/${json.id}`);
    assert.equal(o.orderStatus, "Fulfilled");
    assert.equal(o.paymentStatus, "Unpaid", "delivered but unpaid is allowed");
    assert.equal(o.fulfilmentHistory.at(-1).byName, "Club Admin");
    assert.equal((await manage({ action: "fulfilment", orderId: json.id, orderStatus: "Shipped" }, asClub(s.adminUid))).status, 400);

    const c = await manage({ action: "markCashPaid", orderId: json.id }, asClub(s.adminUid));
    assert.equal(c.status, 200);
    o = await data(`merchOrders/${json.id}`);
    assert.equal(o.paymentStatus, "Paid");
    assert.equal(o.orderStatus, "Fulfilled", "payment did not touch fulfilment");
    assert.equal(o.cashCollectedByName, "Club Admin");
    assert.equal((await manage({ action: "markCashPaid", orderId: json.id }, asClub(s.adminUid))).status, 409, "no double collection");

    assert.equal((await manage({ action: "markUnpaid", orderId: json.id }, asClub(s.adminUid))).status, 400, "reason required");
    const u = await manage({ action: "markUnpaid", orderId: json.id, reason: "Recorded against the wrong player" }, asClub(s.adminUid));
    assert.equal(u.status, 200);
    o = await data(`merchOrders/${json.id}`);
    assert.equal(o.paymentStatus, "Unpaid");
    assert.equal(o.cashReversals[0].original.collectedByName, "Club Admin");

    const actions = (await auditsFor(json.id)).map((a) => a.summary).join("\n");
    assert.match(actions, /Fulfilment .*Delivered to Player/);
    assert.match(actions, /Cash ₹1200 collected/);
    assert.match(actions, /reversed by Club Admin/);
  });

  it("SH-07 online payments are never reversed or deleted here; unpaid orders can be deleted with a reason (full record kept in audit)", async () => {
    const s = await seed();
    const online = `ord_${uid("o")}`;
    await db.doc(`merchOrders/${online}`).set({ id: online, playerId: s.playerId, playerName: "Rohit", merchId: s.merchId, merchName: "J", price: 1000, paymentStatus: "Paid", paymentMethod: "razorpay", razorpayPaymentId: "pay_x", orderStatus: "Order Placed", createdAt: new Date() });
    assert.equal((await manage({ action: "markUnpaid", orderId: online, reason: "x" }, asClub(s.adminUid))).status, 409);
    assert.equal((await manage({ action: "delete", orderId: online, reason: "x" }, asClub(s.adminUid))).status, 409);
    assert.equal((await manage({ action: "editDetails", orderId: online, customSelections: { Size: "M", Sleeve: "Full" } }, asClub(s.adminUid))).status, 409, "a paid amount never changes");
    const ok = await manage({ action: "editDetails", orderId: online, jerseyName: "SHARMA" }, asClub(s.adminUid));
    assert.equal(ok.status, 200, "non-price details can still be corrected");

    const { json } = await place(manualBody(s, { paymentMode: "dues" }), asClub(s.adminUid));
    assert.equal((await manage({ action: "delete", orderId: json.id }, asClub(s.adminUid))).status, 400);
    const d = await manage({ action: "delete", orderId: json.id, reason: "Duplicate order" }, asClub(s.adminUid));
    assert.equal(d.status, 200);
    assert.equal(await data(`merchOrders/${json.id}`), null);
    const del = (await auditsFor(json.id)).find((a) => a.action === "deleted");
    assert.match(del.changes[0].oldValue, /"price":1200/);
  });

  it("SH-08 unpaid edit re-prices on the server and updates the dues amount", async () => {
    const s = await seed();
    const { json } = await place(manualBody(s, { paymentMode: "dues", customSelections: { Size: "M", Sleeve: "Half" } }), asClub(s.adminUid));
    const e = await manage({ action: "editDetails", orderId: json.id, customSelections: { Size: "M", Sleeve: "Full" }, quantity: 2 }, asClub(s.adminUid));
    assert.equal(e.status, 200, JSON.stringify(e.json));
    const o = await data(`merchOrders/${json.id}`);
    assert.equal(o.price, 2400);
    assert.equal(o.priceSnapshot.totalAmount, 2400);
    assert.equal(o.quantity, 2);
  });

  it("SH-09 Finance Admin and players are read-only for Shop management", async () => {
    const s = await seed();
    const { json } = await place(manualBody(s, { paymentMode: "dues" }), asClub(s.adminUid));
    for (const h of [asFinance(uid("fin")), asPlayer(s.playerUid)]) {
      for (const body of [
        { action: "fulfilment", orderId: json.id, orderStatus: "Fulfilled" },
        { action: "markCashPaid", orderId: json.id },
        { action: "delete", orderId: json.id, reason: "x" },
      ]) assert.equal((await manage(body, h)).status, 403);
    }
    assert.equal((await data(`merchOrders/${json.id}`)).paymentStatus, "Unpaid");
  });

  it("SH-10 one MOQ rule: a paid order that completes the batch readies the batch's waiting orders", async () => {
    const s = await seed({ moq: 2 });
    const a = await place(manualBody(s, { paymentMode: "cash" }), asClub(s.adminUid));
    assert.equal((await data(`merchOrders/${a.json.id}`)).orderStatus, "Awaiting Min Order Qnty");
    const due = await place(manualBody(s, { paymentMode: "dues" }), asClub(s.adminUid));
    assert.equal((await data(`merchOrders/${due.json.id}`)).orderStatus, "Awaiting Min Order Qnty", "unpaid orders don't count toward the batch");
    await manage({ action: "markCashPaid", orderId: due.json.id }, asClub(s.adminUid));
    assert.equal((await data(`merchOrders/${a.json.id}`)).orderStatus, "Ready to Place Order");
    assert.equal((await data(`merchOrders/${due.json.id}`)).orderStatus, "Ready to Place Order");
  });

  it("SH-11 existing (pre-redesign) orders stay compatible: managed normally, never offered online without a server price record", async () => {
    const s = await seed();
    const legacy = `legacy_${uid("o")}`;
    await db.doc(`merchOrders/${legacy}`).set({ id: legacy, playerId: s.playerId, playerName: "Rohit", merchId: s.merchId, merchName: "Old Jersey", size: "M", price: 1000, paymentStatus: "Unpaid", orderStatus: "Order Received", isManual: true, createdAt: new Date() });
    assert.equal((await manage({ action: "fulfilment", orderId: legacy, orderStatus: "Fulfilled" }, asClub(s.adminUid))).status, 200);
    const ord = await call(orderPOST, "/api/razorpay/order", { intentData: { type: "finance_dues", playerId: s.playerId, items: [{ type: "merch", merchId: legacy }] } }, asPlayer(s.playerUid));
    assert.notEqual(ord.status, 200, "no server price record → not payable online (pay the club)");
    assert.equal((await manage({ action: "markCashPaid", orderId: legacy }, asClub(s.adminUid))).status, 200);
    assert.equal((await data(`merchOrders/${legacy}`)).paymentStatus, "Paid");
  });

  // ── F-04: payment in progress ──

  const startDuesCheckout = (s, orderId) =>
    call(orderPOST, "/api/razorpay/order", { intentData: { type: "finance_dues", playerId: s.playerId, items: [{ type: "merch", merchId: orderId }] } }, asPlayer(s.playerUid));
  async function capture(ord, amountPaise) {
    const pay = `pay_${uid("G")}`;
    const text = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: pay, order_id: ord.json.id, amount: amountPaise, currency: "INR", status: "captured", notes: { intentId: ord.json.intentId } } } } });
    const res = await webhookPOST(new Request("http://localhost/api/razorpay/webhook", { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": crypto.createHmac("sha256", SECRET).update(text).digest("hex") }, body: text }));
    return { status: res.status, json: await res.json(), pay };
  }

  it("SH-13 while the player is paying in My Dues, cash / delete / re-price are refused until the admin confirms (override audited)", async () => {
    const s = await seed();
    const { json } = await place(manualBody(s, { paymentMode: "dues" }), asClub(s.adminUid));
    const ord = await startDuesCheckout(s, json.id);
    assert.equal(ord.status, 200, JSON.stringify(ord.json));

    const cash = await manage({ action: "markCashPaid", orderId: json.id }, asClub(s.adminUid));
    assert.equal(cash.status, 409);
    assert.equal(cash.json.code, "PAYMENT_IN_PROGRESS");
    assert.equal(cash.json.intentId, ord.json.intentId);
    const del = await manage({ action: "delete", orderId: json.id, reason: "x" }, asClub(s.adminUid));
    assert.equal(del.json.code, "PAYMENT_IN_PROGRESS");
    const reprice = await manage({ action: "editDetails", orderId: json.id, quantity: 2 }, asClub(s.adminUid));
    assert.equal(reprice.json.code, "PAYMENT_IN_PROGRESS");
    // Non-financial changes are never blocked.
    assert.equal((await manage({ action: "fulfilment", orderId: json.id, orderStatus: "Order Received" }, asClub(s.adminUid))).status, 200);
    assert.equal((await manage({ action: "editDetails", orderId: json.id, jerseyName: "RO" }, asClub(s.adminUid))).status, 200);
    assert.equal((await data(`merchOrders/${json.id}`)).paymentStatus, "Unpaid", "nothing financial changed");

    // The player's payment completes first: applied normally, and now cash is simply "already paid".
    const cap = await capture(ord, 120000);
    assert.equal(cap.json.outcome, "processed");
    assert.equal((await data(`merchOrders/${json.id}`)).razorpayPaymentId, cap.pay);
    assert.equal((await manage({ action: "markCashPaid", orderId: json.id }, asClub(s.adminUid))).status, 409);
  });

  it("SH-14 a confirmed override is recorded; the late online payment is not applied twice and is held for Finance", async () => {
    const s = await seed();
    const { json } = await place(manualBody(s, { paymentMode: "dues" }), asClub(s.adminUid));
    const ord = await startDuesCheckout(s, json.id);
    const cash = await manage({ action: "markCashPaid", orderId: json.id, confirmPendingPayment: true }, asClub(s.adminUid));
    assert.equal(cash.status, 200);
    const audit = (await auditsFor(json.id)).find((a) => /Cash ₹/.test(a.summary));
    assert.match(audit.changes.find((c) => c.field === "pendingOnlinePayment").newValue, new RegExp(ord.json.intentId));
    const cap = await capture(ord, 120000);
    assert.equal(cap.status, 200);
    assert.notEqual(cap.json.outcome, "processed", "not applied to an order already paid in cash");
    const o = await data(`merchOrders/${json.id}`);
    assert.equal(o.paymentMethod, "cash");
    assert.equal(o.razorpayPaymentId, undefined);
    const dl = await db.collection("webhookDeadLetters").where("paymentId", "==", cap.pay).get();
    assert.equal(dl.size, 1, "recorded for Finance reconciliation / refund");
  });

  it("SH-15 old (stale) pending checkouts don't block admins", async () => {
    const s = await seed();
    const { json } = await place(manualBody(s, { paymentMode: "dues" }), asClub(s.adminUid));
    await db.collection("razorpayIntents").add({ type: "finance_dues", playerId: s.playerId, status: "pending", createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000), items: [{ type: "merch", merchId: json.id, amount: 1200 }] });
    assert.equal((await manage({ action: "markCashPaid", orderId: json.id }, asClub(s.adminUid))).status, 200);
  });

  // ── F-03: Shop dues in WhatsApp reminders ──

  it("SH-16 the due reminder amount and text include the player's unpaid Shop orders", async () => {
    const s = await seed();
    await db.doc(`players/${s.playerId}`).set({ mobile: "+919876500001" }, { merge: true });
    await place(manualBody(s, { paymentMode: "dues" }), asClub(s.adminUid));
    await place(manualBody(s, { paymentMode: "cash" }), asClub(s.adminUid));
    const { resolveAuthorizedDueReminder } = await import("../lib/reminder-server.ts");
    const r = await resolveAuthorizedDueReminder(db, { playerId: s.playerId, channel: "whatsapp", origin: "https://example.test" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.amount, 1200, "only the unpaid order");
    assert.match(r.duesText, /Shop: Jersey .* \(₹1200\)/);
  });

  // ── product images ──

  it("SH-12 product image upload: Club Admin only, images only, ≤ 5 MB, returns the Storage URL", async () => {
    const saved = [];
    setUploader({
      bucket: { file: (path) => ({ path, save: async (buf, opts) => { saved.push({ path, size: buf.length, type: opts.contentType }); } }) },
      downloadUrl: async (f) => `https://firebasestorage.googleapis.com/v0/b/test/o/${encodeURIComponent(f.path)}?alt=media&token=t`,
    });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    const up = async (bytes, type, headers) => {
      const form = new FormData();
      form.append("file", new Blob([bytes], { type }), "x");
      form.append("merchId", "new");
      const res = await imagePOST(new Request("http://localhost/api/admin/shop/product-image", { method: "POST", headers, body: form }));
      return { status: res.status, json: await res.json() };
    };
    const ok = await up(png, "image/png", asClub(uid("a")));
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.match(ok.json.url, /^https:\/\/firebasestorage\.googleapis\.com\//);
    assert.match(saved[0].path, /^merchandise\/[A-Za-z0-9_-]+\/new\/[0-9a-f-]+\.png$/, "per-environment folder (database id) in the shared bucket");
    assert.equal((await up(Buffer.from("<svg onload=alert(1)>"), "image/png", asClub(uid("a")))).status, 415, "content is sniffed, not trusted");
    assert.equal((await up(Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)]), "image/png", asClub(uid("a")))).status, 413);
    assert.equal((await up(png, "image/png", asFinance(uid("f")))).status, 403);
    assert.equal((await up(png, "image/png", asPlayer(uid("p")))).status, 403);
    assert.equal(saved.length, 1);

    // The project has no Storage bucket yet (GCS 404): say so instead of "Try again".
    setUploader({ bucket: { file: () => ({ save: async () => { throw Object.assign(new Error("The specified bucket does not exist."), { code: 404 }); } }) }, downloadUrl: async () => "" });
    const missing = await up(png, "image/png", asClub(uid("a")));
    assert.equal(missing.status, 503);
    assert.equal(missing.json.code, "STORAGE_NOT_SET_UP");
    assert.match(missing.json.error, /Storage → Get started/);
    // Service account without Storage access.
    setUploader({ bucket: { file: () => ({ save: async () => { throw Object.assign(new Error("caller does not have storage.objects.create access"), { code: 403 }); } }) }, downloadUrl: async () => "" });
    assert.equal((await up(png, "image/png", asClub(uid("a")))).json.code, "STORAGE_PERMISSION");
    // Anything else stays the generic retry message.
    setUploader({ bucket: { file: () => ({ save: async () => { throw new Error("socket hang up"); } }) }, downloadUrl: async () => "" });
    const other = await up(png, "image/png", asClub(uid("a")));
    assert.equal(other.status, 502);
    assert.equal(other.json.code, "STORAGE_UPLOAD_FAILED");
  });
});
