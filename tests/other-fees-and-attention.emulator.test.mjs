/**
 * #4 other fees via the audited server route, #5 cash settles the match fee only (late fee is
 * its own due), the webhook no longer double counts a late fee paid online with the match fee,
 * and #6 the reconciliation list names the player and what the payment was for.
 * Production route handlers + real firestore.rules against the Firestore emulator.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const skip =
  (!emulatorHost && "FIRESTORE_EMULATOR_HOST not set (run via npm run test:emulator)") ||
  (process.env.KAVACH_TEST_AUTH_BYPASS !== "true" && "KAVACH_TEST_AUTH_BYPASS not set");
const SECRET = "whsec_otherfees_emulator_only";

describe("Other fees, late fees and Needs attention (Firestore emulator)", { skip }, () => {
  let db, feesPOST, reconGET, orderPOST, webhookPOST, rut, fsSdk, testEnv;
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
      const refuse = () => { throw new Error("no network"); };
      this.api = { get: refuse, post: refuse, put: refuse, patch: refuse, delete: refuse };
      this.orders = { create: async (o) => ({ id: `order_stubOF${++n}x${Date.now()}`, amount: o.amount, currency: o.currency, receipt: o.receipt, status: "created", notes: {} }), all: refuse, fetch: refuse };
    };
    const { initializeApp, getApps } = await import("firebase-admin/app");
    const { getFirestore } = await import("firebase-admin/firestore");
    const app = getApps().length ? getApps()[0] : initializeApp({ projectId: "kavach-otherfees-test" });
    db = getFirestore(app);
    const serverDb = await import("../lib/server-db.ts");
    serverDb.setServerDbForTesting(db);
    ({ POST: feesPOST } = await import("../app/api/finance/other-fees/route.ts"));
    ({ GET: reconGET } = await import("../app/api/finance/webhook-reconciliation/route.ts"));
    ({ POST: orderPOST } = await import("../app/api/razorpay/order/route.ts"));
    ({ POST: webhookPOST } = await import("../app/api/razorpay/webhook/route.ts"));
    rut = await import("@firebase/rules-unit-testing");
    fsSdk = await import("firebase/firestore");
    const [h, p] = emulatorHost.split(":");
    testEnv = await rut.initializeTestEnvironment({ projectId: "kavach-otherfees-rules", firestore: { host: h, port: Number(p), rules: fs.readFileSync("firestore.rules", "utf8") } });
    for (const level of ["log", "info", "warn", "error"]) {
      saved[level] = console[level];
      console[level] = () => {};
    }
  });
  after(async () => {
    for (const [k, fn] of Object.entries(saved)) console[k] = fn;
    if (testEnv) await testEnv.cleanup();
  });

  const uid = (p) => `${p}${++seq}x${Date.now()}`;
  const data = async (path) => {
    const s = await db.doc(path).get();
    return s.exists ? s.data() : null;
  };
  const fees = (body, roles = "financeAdmin", u = "u_fin") =>
    feesPOST(new Request("http://localhost/api/finance/other-fees", { method: "POST", headers: { "content-type": "application/json", "x-test-uid": u, ...(roles ? { "x-test-roles": roles } : {}) }, body: JSON.stringify(body) }))
      .then(async (r) => ({ status: r.status, json: await r.json() }));
  const auditsFor = async (id) => (await db.collection("auditLogs").where("entityId", "==", id).get()).docs.map((d) => d.data());
  async function seedPlayer() {
    const playerId = uid("player");
    const authUid = uid("puid");
    await db.doc(`players/${playerId}`).set({ name: "Ravi Kumar", authUid });
    await db.doc(`appUsers/${authUid}`).set({ name: "Ravi Kumar", playerId });
    await db.doc("appUsers/u_fin").set({ name: "Fin Admin", isFinanceAdmin: true }, { merge: true });
    return { playerId, authUid };
  }

  // ── #4 other fees ──

  it("OF-01 create → record cash payment (collector, method, audit) → reverse (reason) → cancel", async () => {
    const { playerId } = await seedPlayer();
    const c = await fees({ action: "create", playerId, title: "Kit fee", amount: 800 });
    assert.equal(c.status, 200, JSON.stringify(c.json));
    const path = `players/${playerId}/otherFees/${c.json.id}`;
    assert.equal((await data(path)).status, "Unpaid");
    assert.equal((await fees({ action: "markPaid", playerId, feeId: c.json.id, method: "club_sponsored" })).status, 400, "only real money settles a fee");
    const paid = await fees({ action: "markPaid", playerId, feeId: c.json.id, method: "upi", reference: "UTR123" });
    assert.equal(paid.status, 200);
    let f = await data(path);
    assert.equal(f.status, "Paid");
    assert.equal(f.manualMethod, "upi");
    assert.equal(f.collectedByName, "Fin Admin");
    assert.equal(f.reference, "UTR123");
    assert.equal((await fees({ action: "markPaid", playerId, feeId: c.json.id, method: "cash" })).status, 409, "no double collection");
    assert.equal((await fees({ action: "markUnpaid", playerId, feeId: c.json.id })).status, 400, "reason required");
    assert.equal((await fees({ action: "cancel", playerId, feeId: c.json.id, reason: "x" })).status, 409, "a paid fee can't be cancelled");
    assert.equal((await fees({ action: "markUnpaid", playerId, feeId: c.json.id, reason: "Entered against wrong player" })).status, 200);
    f = await data(path);
    assert.equal(f.status, "Unpaid");
    assert.equal(f.collectedByName, undefined);
    assert.equal(f.paymentHistory.at(-1).original.collectedByName, "Fin Admin");
    assert.equal((await fees({ action: "cancel", playerId, feeId: c.json.id, reason: "Waived by committee" })).status, 200);
    assert.equal((await data(path)).status, "Cancelled", "kept, never deleted");
    const summaries = (await auditsFor(c.json.id)).map((a) => a.summary).join("\n");
    assert.match(summaries, /added "Kit fee"/);
    assert.match(summaries, /UPI ₹800 for "Kit fee" collected from Ravi Kumar by Fin Admin/);
    assert.match(summaries, /reversed by Fin Admin/);
    assert.match(summaries, /cancelled by Fin Admin/);
  });

  it("OF-02 a fee paid online is never reversed or cancelled here", async () => {
    const { playerId } = await seedPlayer();
    const id = uid("f");
    await db.doc(`players/${playerId}/otherFees/${id}`).set({ id, playerId, title: "Kit", amount: 300, status: "Paid", paymentMethod: "razorpay", razorpayPaymentId: "pay_x" });
    const r = await fees({ action: "markUnpaid", playerId, feeId: id, reason: "x" });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /paid online/);
  });

  it("OF-03 permissions: Club Admin may add only No Show fees; players and Finance-less callers can't change fees", async () => {
    const { playerId } = await seedPlayer();
    assert.equal((await fees({ action: "create", playerId, title: "No Show", amount: 200 }, "clubAdmin", "u_club")).status, 200);
    assert.equal((await fees({ action: "create", playerId, title: "Kit fee", amount: 200 }, "clubAdmin", "u_club")).status, 403);
    assert.equal((await fees({ action: "create", playerId, title: "No Show", amount: 200 }, null, "u_player")).status, 403);
    const c = await fees({ action: "create", playerId, title: "Kit", amount: 100 });
    assert.equal((await fees({ action: "markPaid", playerId, feeId: c.json.id, method: "cash" }, "clubAdmin", "u_club")).status, 403);
  });

  it("OF-04 rules: no browser (even Finance / Super Admin) writes other fees; players still read their own", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await d.doc("appUsers/uid_fin").set({ name: "F", isFinanceAdmin: true });
      await d.doc("appUsers/uid_p").set({ name: "P", playerId: "p1" });
      await d.doc("players/p1").set({ name: "P", authUid: "uid_p" });
      await d.doc("players/p1/otherFees/f1").set({ playerId: "p1", title: "Kit", amount: 100, status: "Unpaid" });
    });
    const fin = testEnv.authenticatedContext("uid_fin").firestore();
    const sup = testEnv.authenticatedContext("uid_sup", { admin: true }).firestore();
    await rut.assertFails(fsSdk.updateDoc(fsSdk.doc(fin, "players/p1/otherFees/f1"), { status: "Paid" }));
    await rut.assertFails(fsSdk.setDoc(fsSdk.doc(sup, "players/p1/otherFees/f2"), { playerId: "p1", title: "X", amount: 1, status: "Unpaid" }));
    await rut.assertFails(fsSdk.deleteDoc(fsSdk.doc(fin, "players/p1/otherFees/f1")));
    await rut.assertSucceeds(fsSdk.getDoc(fsSdk.doc(testEnv.authenticatedContext("uid_p").firestore(), "players/p1/otherFees/f1")));
  });

  it("OF-05 late-fee exemptions: one per player and match", async () => {
    const { playerId } = await seedPlayer();
    const body = { action: "create", playerId, title: "Late Fee Exemption:m_ex", amount: 0, templateId: "latefee_exempt_m_ex" };
    assert.equal((await fees(body)).status, 200);
    assert.equal((await fees(body)).status, 409);
  });

  // ── #5 late fee is its own due ──

  it("LF-01 recordLateFee records the late fee as a separate UNPAID due, once; never when exempt", async () => {
    const { playerId } = await seedPlayer();
    const matchId = uid("m");
    await db.doc(`matches/${matchId}`).set({ opponent: "XI", fee: 500, date: "2026-01-03" }); // Saturday, long overdue
    const r = await fees({ action: "recordLateFee", playerId, matchId });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(r.json.recorded >= 1);
    const recorded = (await db.collection(`players/${playerId}/otherFees`).get()).docs.map((d) => d.data());
    assert.ok(recorded.every((f) => f.status === "Unpaid" && f.templateId.startsWith(`latefee_${matchId}_`)));
    assert.equal(recorded.reduce((s, f) => s + f.amount, 0), r.json.amount);
    const again = await fees({ action: "recordLateFee", playerId, matchId });
    assert.equal(again.json.recorded, 0);
    assert.equal(again.json.reason, "already_recorded");

    const other = await seedPlayer();
    await fees({ action: "create", playerId: other.playerId, title: `Late Fee Exemption:${matchId}`, amount: 0, templateId: `latefee_exempt_${matchId}` });
    const ex = await fees({ action: "recordLateFee", playerId: other.playerId, matchId });
    assert.equal(ex.json.reason, "exempt");
  });

  it("LF-02 the webhook records a late fee paid online with the match fee once (match row = match fee only)", async () => {
    const { playerId, authUid } = await seedPlayer();
    const matchId = uid("m");
    await db.doc(`matches/${matchId}`).set({ opponent: "XI", fee: 350, date: "2026-01-03" });
    await db.doc(`matches/${matchId}/payments/pm`).set({ playerId, status: "Unpaid" });
    const ord = await orderPOST(new Request("http://localhost/api/razorpay/order", { method: "POST", headers: { "content-type": "application/json", "x-test-uid": authUid }, body: JSON.stringify({ intentData: { type: "match", matchId, paymentId: "pm", includeLateFees: true } }) }));
    const oj = await ord.json();
    assert.equal(ord.status, 200, JSON.stringify(oj));
    assert.ok(oj.amount > 35000, "late fee included in the checkout");
    const pay = `pay_${uid("L")}`;
    const text = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: pay, order_id: oj.id, amount: oj.amount, currency: "INR", status: "captured", notes: { intentId: oj.intentId } } } } });
    const wh = await webhookPOST(new Request("http://localhost/api/razorpay/webhook", { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": crypto.createHmac("sha256", SECRET).update(text).digest("hex") }, body: text }));
    assert.equal(wh.status, 200);
    const row = await data(`matches/${matchId}/payments/pm`);
    assert.equal(row.status, "Paid");
    assert.equal(row.feeCollectedAmount, 350, "match fee only");
    const lf = (await db.collection(`players/${playerId}/otherFees`).get()).docs.map((d) => d.data());
    assert.equal(lf.reduce((s, f) => s + f.amount, 0) + 350, oj.amount / 100, "late fee recorded separately; together = what was paid");
    assert.ok(lf.every((f) => f.status === "Paid" && f.razorpayPaymentId === pay));
  });

  // ── #6 Needs attention ──

  it("NA-01 the reconciliation list names the player and what the payment was for", async () => {
    const { playerId } = await seedPlayer();
    const intentId = uid("intent");
    await db.doc(`razorpayIntents/${intentId}`).set({ type: "finance_dues", playerId, status: "pending", items: [] });
    const dlId = uid("dl");
    await db.doc(`webhookDeadLetters/${dlId}`).set({ status: "open", reason: "OBLIGATION_SETTLED", classification: "duplicate_payment", paymentId: "pay_dup", intentId, amountPaise: 50000, firstSeenAt: new Date(), lastSeenAt: new Date() });
    const res = await reconGET(new Request("http://localhost/api/finance/webhook-reconciliation?status=open", { headers: { "x-test-uid": "u_fin", "x-test-roles": "financeAdmin" } }));
    const json = await res.json();
    assert.equal(res.status, 200, JSON.stringify(json));
    const item = json.items.find((i) => i.id === dlId);
    assert.equal(item.playerName, "Ravi Kumar");
    assert.equal(item.intentType, "finance_dues");
    assert.equal(item.amountPaise, 50000);
    const clubOnly = await reconGET(new Request("http://localhost/api/finance/webhook-reconciliation", { headers: { "x-test-uid": "u_club", "x-test-roles": "clubAdmin" } }));
    assert.equal(clubOnly.status, 403);
  });
});
