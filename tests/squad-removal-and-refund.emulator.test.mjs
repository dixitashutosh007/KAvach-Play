/**
 * Squad-removal audit + manual refund workflow review (Firestore emulator; real route handlers).
 *
 *  SQ-*  POST /api/admin/matches/payment-action  updatePaymentStatus → "Not Playing"
 *        (individual and bulk): explicit squad-removal audit, one entry per player, row and
 *        Finance Plan assignment kept, business write + audit in one transaction.
 *  RF-*  POST /api/finance/match-ledger  reversePayment: Razorpay / cash / UPI / bank, full-amount
 *        only, duplicate & concurrent refund prevention, original payment preserved, reversal
 *        record contents, optional removal from squad, role restrictions and audit entries.
 * No Razorpay API is called: a refund here only RECORDS money already returned.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

// The ledger route uses Next's "@/" aliases and "next/server"; resolve them as the finance
// API emulator tests do (tests/finance-api-auth.emulator.test.mjs).
const ROOT = pathToFileURL(process.cwd() + "/").href;
register(
  "data:text/javascript," +
    encodeURIComponent(`
const ROOT = ${JSON.stringify(ROOT)};
export async function resolve(spec, ctx, next) {
  if (spec === "next/server") return next("next/server.js", ctx);
  if (spec.startsWith("@/")) spec = new URL(spec.slice(2) + (/\\.[a-z]+$/.test(spec) ? "" : ".ts"), ROOT).href;
  return next(spec, ctx);
}`),
  import.meta.url,
);
let paymentActionPOST, ledgerPOST, getServerFirestore;

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const skip = !emulatorHost && "FIRESTORE_EMULATOR_HOST not set (run via npm run test:emulator)";

function req(url, body, uid, roles) {
  const headers = { "content-type": "application/json" };
  if (uid) headers["x-test-uid"] = uid;
  if (roles) headers["x-test-roles"] = roles;
  return new Request(url, { method: "POST", headers, body: JSON.stringify(body) });
}
const action = (body, uid = "u_club", roles = "clubAdmin") =>
  paymentActionPOST(req("http://localhost/api/admin/matches/payment-action", { idempotencyKey: crypto.randomUUID(), ...body }, uid, roles));
const ledger = (body, uid = "u_fin", roles = "financeAdmin") =>
  ledgerPOST(req("http://localhost/api/finance/match-ledger", body, uid, roles));

describe("Squad removal audit and manual refund workflow (emulator)", { skip }, () => {
  let db;
  const MATCH = "m_sq";
  const audits = async (paymentId) =>
    (await db.collection("auditLogs").where("entityId", "==", paymentId).get()).docs.map((d) => d.data());

  before(async () => {
    process.env.NODE_ENV = "test";
    process.env.KAVACH_TEST_AUTH_BYPASS = "true";
    process.env.NEXT_PUBLIC_FIRESTORE_DATABASE_ID = "ai-studio-cae01507-23c3-4ee4-92c8-848c4cf7d412";
    ({ POST: paymentActionPOST } = await import("../app/api/admin/matches/payment-action/route.ts"));
    ({ POST: ledgerPOST } = await import("../app/api/finance/match-ledger/route.ts"));
    ({ getServerFirestore } = await import("../lib/server-db.ts"));
    db = getServerFirestore();
    await db.doc("appUsers/u_club").set({ name: "Club Admin Asha", isClubAdmin: true, status: "Active" });
    await db.doc("appUsers/u_fin").set({ name: "Finance Admin Ravi", isFinanceAdmin: true, status: "Active" });
    for (const [id, name] of [["p1", "Player One"], ["p2", "Player Two"], ["p3", "Player Three"], ["p4", "Player Four"]]) {
      await db.doc(`players/${id}`).set({ id, name, inviteStatus: "Verified" });
    }
    await db.doc(`matches/${MATCH}`).set({ opponent: "Rivals XI", date: "2026-11-28", fee: 700, financeStatus: "open" });
    const pay = (id, playerId, extra = {}) => db.doc(`matches/${MATCH}/payments/${id}`).set({ id, matchId: MATCH, playerId, status: "Unpaid", availability: "Confirmed", ...extra });
    await pay("pay1", "p1");
    await pay("pay2", "p2");
    await pay("pay3", "p3");
    await pay("pay4", "p4", { planTag: "Season Plan" });
    await db.doc("financePlanAssignments/fpa_p4").set({ playerId: "p4", planName: "Season Plan", startDate: "2026-01-01", endDate: "2026-12-31" });
  });

  it("SQ-1 individual removal: explicit squad-removal audit with admin, player, match, timestamp and status change", async () => {
    const res = await action({ action: "updatePaymentStatus", matchId: MATCH, paymentId: "pay1", status: "Not Playing" });
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    const row = (await db.doc(`matches/${MATCH}/payments/pay1`).get()).data();
    assert.equal(row.status, "Not Playing", "row kept, marked Not Playing");
    const [a, ...rest] = await audits("pay1");
    assert.equal(rest.length, 0, "exactly one audit entry");
    assert.equal(a.actorId, "u_club");
    assert.equal(a.actorName, "Club Admin Asha");
    assert.ok(a.timestamp, "server timestamp recorded");
    assert.match(a.summary, /^Squad removal: Player One \[player p1\] removed from the squad for match vs Rivals XI \[match m_sq\] by Club Admin Asha\. Status Unpaid → Not Playing; payment record kept, Finance Plan assignment unchanged\.$/);
    const ch = Object.fromEntries(a.changes.map((c) => [c.field, c]));
    assert.deepEqual([ch.status.oldValue, ch.status.newValue], ["Unpaid", "Not Playing"]);
    assert.equal(ch.operation.newValue, "squad_removal");
    assert.equal(ch.playerId.newValue, "p1");
    assert.equal(ch.matchId.newValue, MATCH);
  });

  it("SQ-2 bulk removal: one audit entry per player, marked bulk; Finance Plan assignment untouched", async () => {
    const before = (await db.doc("financePlanAssignments/fpa_p4").get()).data();
    for (const [paymentId, playerName, playerId] of [["pay2", "Player Two", "p2"], ["pay4", "Player Four", "p4"]]) {
      const res = await action({ action: "updatePaymentStatus", matchId: MATCH, paymentId, status: "Not Playing", removalMode: "bulk" });
      assert.equal(res.status, 200);
      const list = await audits(paymentId);
      assert.equal(list.length, 1, `one audit for ${paymentId}`);
      assert.match(list[0].summary, new RegExp(`^Squad removal \\(bulk\\): ${playerName} \\[player ${playerId}\\]`));
      assert.equal(list[0].changes.find((c) => c.field === "operation").newValue, "bulk_squad_removal");
    }
    assert.deepEqual((await db.doc("financePlanAssignments/fpa_p4").get()).data(), before);
    const p4 = (await db.doc(`matches/${MATCH}/payments/pay4`).get()).data();
    assert.equal(p4.planTag, "Season Plan", "plan tag on the row is kept");
  });

  it("SQ-3 non-removal status changes keep the ordinary audit wording", async () => {
    const res = await action({ action: "updatePaymentStatus", matchId: MATCH, paymentId: "pay2", status: "Unpaid" });
    assert.equal(res.status, 200);
    const list = (await audits("pay2")).filter((a) => /status → Unpaid/.test(a.summary));
    assert.equal(list.length, 1);
    assert.ok(!list[0].changes.some((c) => c.field === "operation"));
  });

  // ── Refunds ──
  const paid = async (id, playerId, extra) =>
    db.doc(`matches/${MATCH}/payments/${id}`).set({ id, matchId: MATCH, playerId, status: "Paid", availability: "Confirmed", ...extra });

  it("RF-1 role restrictions: Club Admin and players cannot record refunds", async () => {
    await paid("r_role", "p3", { paymentMethod: "manual", manualMethod: "cash", feeCollectedAmount: 700, manualBy: "x" });
    for (const [uid, roles] of [["u_club", "clubAdmin"], ["u_p", "player"]]) {
      const res = await ledger({ action: "reversePayment", matchId: MATCH, paymentId: "r_role", amount: 700, method: "cash", reference: "Returned by A", reason: "Rain" }, uid, roles);
      assert.equal(res.status, 403, `${roles} rejected`);
    }
    assert.equal((await db.doc(`matches/${MATCH}/payments/r_role`).get()).data().status, "Paid");
    assert.equal((await audits("r_role")).length, 0);
  });

  it("RF-2 partial refunds and missing reference / reason are rejected; nothing is written", async () => {
    await paid("r_val", "p3", { paymentMethod: "manual", manualMethod: "cash", feeCollectedAmount: 700 });
    const base = { action: "reversePayment", matchId: MATCH, paymentId: "r_val", method: "upi", reference: "UPI123", reason: "Injury" };
    assert.equal((await ledger({ ...base, amount: 300 })).status, 409, "partial refund rejected");
    assert.match((await (await ledger({ ...base, amount: 300 })).json()).error, /full amount collected/);
    assert.equal((await ledger({ ...base, amount: 700, reference: "" })).status, 400);
    assert.equal((await ledger({ ...base, amount: 700, reason: "" })).status, 400);
    assert.equal((await ledger({ ...base, amount: 700, method: "wallet" })).status, 400, "unknown method rejected");
    assert.equal((await db.doc(`matches/${MATCH}/payments/r_val`).get()).data().status, "Paid");
  });

  for (const method of ["razorpay_refund", "cash", "upi", "bank"]) {
    it(`RF-3 ${method}: full refund recorded with all details; original payment preserved; one audit`, async () => {
      const id = `r_${method}`;
      const original = method === "razorpay_refund"
        ? { paymentMethod: "razorpay", razorpayPaymentId: "pay_ORIG123", feeCollectedAmount: 700 }
        : { paymentMethod: "manual", manualMethod: method === "cash" ? "cash" : "deposited_directly", feeCollectedAmount: 700, manualBy: "Treasurer" };
      await paid(id, "p3", original);
      const reference = method === "razorpay_refund" ? "rfnd_ABC123" : `${method}-ref-1`;
      const res = await ledger({ action: "reversePayment", matchId: MATCH, paymentId: id, amount: 700, method, reference, reason: "Match cancelled" });
      assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
      const row = (await db.doc(`matches/${MATCH}/payments/${id}`).get()).data();
      assert.equal(row.status, "Unpaid", "stays in the squad by default");
      assert.equal(row.reversals.length, 1);
      const r = row.reversals[0];
      assert.deepEqual(
        { amount: r.amount, method: r.method, reference: r.reference, reason: r.reason, by: r.by, byName: r.byName, removedFromSquad: r.removedFromSquad, resultStatus: r.resultStatus },
        { amount: 700, method, reference, reason: "Match cancelled", by: "u_fin", byName: "Finance Admin Ravi", removedFromSquad: false, resultStatus: "Unpaid" },
      );
      assert.ok(Date.parse(r.at), "timestamp");
      assert.equal(r.original.status, "Paid");
      assert.equal(r.original.feeCollectedAmount, 700);
      if (method === "razorpay_refund") {
        assert.equal(r.original.razorpayPaymentId, "pay_ORIG123");
        assert.equal(row.razorpayPaymentId, "pay_ORIG123", "original Razorpay payment id kept on the record");
      }
      const list = await audits(id);
      assert.equal(list.length, 1);
      assert.equal(list[0].actorId, "u_fin");
      assert.match(list[0].summary, new RegExp(`^Refunded ₹700 to Player Three .*ref ${reference}\\)\\. Reason: Match cancelled$`));
      assert.match(list[0].entityLabel, /Player Three · vs Rivals XI \(2026-11-28\)/);
    });
  }

  it("RF-4 duplicate refunds are rejected, including two concurrent attempts", async () => {
    await paid("r_dup", "p3", { paymentMethod: "manual", manualMethod: "cash", feeCollectedAmount: 700 });
    const body = { action: "reversePayment", matchId: MATCH, paymentId: "r_dup", amount: 700, method: "cash", reference: "Returned by Ravi", reason: "Duplicate charge" };
    const [a, b] = await Promise.all([ledger(body), ledger(body)]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409], "exactly one concurrent refund succeeds");
    const again = await ledger(body);
    assert.equal(again.status, 409, "already-reversed payment cannot be refunded again");
    assert.match((await again.json()).error, /not marked Paid/);
    const row = (await db.doc(`matches/${MATCH}/payments/r_dup`).get()).data();
    assert.equal(row.reversals.length, 1);
    assert.equal((await audits("r_dup")).length, 1);
  });

  it("RF-5 refund with removal: Not Playing, explicit squad-removal fields in the audit", async () => {
    await paid("r_rm", "p3", { paymentMethod: "razorpay", razorpayPaymentId: "pay_RM1", feeCollectedAmount: 700 });
    const res = await ledger({ action: "reversePayment", matchId: MATCH, paymentId: "r_rm", amount: 700, method: "razorpay_refund", reference: "rfnd_RM1", reason: "Withdrew", removeFromSquad: true });
    assert.equal(res.status, 200);
    const row = (await db.doc(`matches/${MATCH}/payments/r_rm`).get()).data();
    assert.equal(row.status, "Not Playing");
    assert.equal(row.reversals[0].removedFromSquad, true);
    const [a, ...rest] = await audits("r_rm");
    assert.equal(rest.length, 0, "one audit entry for the refund + removal");
    assert.match(a.summary, /and removed from the squad \(squad removal: player p3, match m_sq; payment record kept\)/);
    const ch = Object.fromEntries(a.changes.map((c) => [c.field, c]));
    assert.equal(ch.operation.newValue, "refund_and_squad_removal");
    assert.equal(ch.playerId.newValue, "p3");
    assert.equal(ch.matchId.newValue, MATCH);
    assert.deepEqual([ch.status.oldValue, ch.status.newValue], ["Paid", "Not Playing"]);
  });

  it("RF-6 non-cash settlements (club-sponsored) cannot be refunded", async () => {
    await paid("r_spons", "p3", { paymentMethod: "manual", manualMethod: "club_sponsored", feeOverride: 0, feeCollectedAmount: 0 });
    const res = await ledger({ action: "reversePayment", matchId: MATCH, paymentId: "r_spons", amount: 700, method: "cash", reference: "x", reason: "y" });
    assert.equal(res.status, 409);
  });
});
