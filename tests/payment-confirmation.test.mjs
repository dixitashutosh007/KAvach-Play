/**
 * #1 (review 2026-11-30): player checkouts wait for the webhook-confirmed result instead of
 * writing paid state from the browser (which the rules refuse, showing a false "update failed").
 * Production module lib/payment-confirmation.ts + static checks on the three checkout handlers.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { makeItemsPaidReader, makeStudioRenewalReader, payableItemPath } from "../lib/payment-confirmation.ts";

const store = (docs) => async (path) => (path in docs ? docs[path] : null);

describe("makeItemsPaidReader", () => {
  const items = [
    { kind: "match", matchId: "m1", paymentId: "pm1" },
    { kind: "other", playerId: "p1", feeId: "f1" },
    { kind: "merch", orderId: "o1" },
    { kind: "lateFee" },
  ];
  it("reads the documents a player can read (own payment, own fee, own order)", () => {
    assert.deepEqual(items.map(payableItemPath), ["matches/m1/payments/pm1", "players/p1/otherFees/f1", "merchOrders/o1", null]);
  });
  it("is 'absent' until every item reads as Paid; late fees need no read", async () => {
    const docs = { "matches/m1/payments/pm1": { status: "Paid" }, "players/p1/otherFees/f1": { status: "Unpaid" }, "merchOrders/o1": { paymentStatus: "Paid" } };
    assert.equal(await makeItemsPaidReader(store(docs), items)(), "absent");
    docs["players/p1/otherFees/f1"].status = "Paid";
    assert.equal(await makeItemsPaidReader(store(docs), items)(), "found");
  });
  it("a missing document or a read error is 'not yet', never a failure", async () => {
    assert.equal(await makeItemsPaidReader(store({}), [items[0]])(), "absent");
    assert.equal(await makeItemsPaidReader(async () => { throw new Error("offline"); }, [items[0]])(), "absent");
  });
});

describe("makeStudioRenewalReader", () => {
  it("confirms once the expiry date has moved", async () => {
    const docs = { "appUsers/u1": { studioExpiryDate: "2026-12-01" } };
    const r = makeStudioRenewalReader(store(docs), "appUsers/u1", "2026-12-01");
    assert.equal(await r(), "absent");
    docs["appUsers/u1"].studioExpiryDate = "2027-01-01";
    assert.equal(await r(), "found");
    assert.equal(await makeStudioRenewalReader(store({ "appUsers/u2": { studioExpiryDate: "2027-01-01" } }), "appUsers/u2", null)(), "found", "first membership");
  });
});

describe("checkout handlers never write paid state and never report a paid checkout as failed", () => {
  const handlerOf = (file, start, end) => {
    const s = fs.readFileSync(file, "utf8");
    const i = s.indexOf(start);
    assert.ok(i > 0, `${file}: ${start}`);
    return s.slice(i, s.indexOf(end, i));
  };
  const cases = [
    ["components/FinanceTab.tsx", "handler: async function () {", "prefill:"],
    ["components/MatchesTab.tsx", "handler: async function () {", "prefill:"],
    ["components/StudioTab.tsx", "handler: async function () {", "prefill:"],
  ];
  for (const [file, start, end] of cases) {
    it(file, () => {
      const h = handlerOf(file, start, end);
      assert.match(h, /await waitForServerOrder\(/);
      for (const forbidden of ["updatePaymentStatus", "updateOtherFeeStatus", "updateAppUserProfile", "updatePlayer", "updateDoc", "setDoc"]) {
        assert.ok(!h.includes(forbidden), `${file} handler must not call ${forbidden}`);
      }
      assert.doesNotMatch(h, /update failed|Please contact admin/);
      const src = fs.readFileSync(file, "utf8");
      assert.doesNotMatch(src, /Payment successful but (status|profile) update failed/);
    });
  }
  it("failed attempts write nothing either", () => {
    for (const file of ["components/FinanceTab.tsx", "components/MatchesTab.tsx"]) {
      const s = fs.readFileSync(file, "utf8");
      const f = s.slice(s.indexOf('paymentObject.on("payment.failed"'), s.indexOf("paymentObject.open()"));
      assert.doesNotMatch(f, /updatePaymentStatus|updateOtherFeeStatus/, file);
    }
  });
});
