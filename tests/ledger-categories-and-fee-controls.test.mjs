/**
 * Ledger by type (late fee / no-show / other fee shown separately and totalled), the late-fee
 * double count fix, #4/#5 wiring, and the transparent header logo. Production modules + source.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildTransactionsLedger, otherFeeCategory } from "../lib/transactions-ledger.ts";

const players = [{ id: "p1", name: "Ravi" }];
const matches = [{ id: "m1", opponent: "XI", fee: 500, date: "2026-11-01" }];

describe("ledger categories", () => {
  it("classifies other fees as late fee, no-show or other", () => {
    assert.equal(otherFeeCategory({ templateId: "latefee_m1_0", title: "Late Fee: vs XI" }), "late_fee");
    assert.equal(otherFeeCategory({ title: "Late Fee: vs XI" }), "late_fee");
    assert.equal(otherFeeCategory({ templateId: "latefee_exempt_m1", title: "Late Fee Exemption:m1" }), "other_fee");
    assert.equal(otherFeeCategory({ title: "No Show" }), "no_show");
    assert.equal(otherFeeCategory({ title: "Kit fee" }), "other_fee");
  });

  it("shows each payment as its own typed transaction with per-type totals", () => {
    const r = buildTransactionsLedger({
      players, matches,
      payments: [{ id: "pm1", matchId: "m1", playerId: "p1", status: "Paid", feeCollectedAmount: 500, manualMethod: "cash_collected", updatedAt: { seconds: 5 } }],
      otherFees: [
        { id: "lf", playerId: "p1", title: "Late Fee: vs XI", templateId: "latefee_m1_0", amount: 150, status: "Paid" },
        { id: "ns", playerId: "p1", title: "No Show", amount: 200, status: "Paid" },
        { id: "kit", playerId: "p1", title: "Kit fee", amount: 800, status: "Paid" },
        { id: "due", playerId: "p1", title: "No Show", amount: 200, status: "Unpaid" },
      ],
    });
    const byId = Object.fromEntries(r.transactions.map((t) => [t.id, t.category]));
    assert.deepEqual(byId, { match_pay_pm1: "match_fee", other_fee_lf: "late_fee", other_fee_ns: "no_show", other_fee_kit: "other_fee" });
    assert.equal(r.categoryTotals.match_fee, 500);
    assert.equal(r.categoryTotals.late_fee, 150);
    assert.equal(r.categoryTotals.no_show, 200);
    assert.equal(r.categoryTotals.other_fee, 800);
  });

  it("a late fee paid online with the match fee is counted once (old inflated rows and new rows)", () => {
    const late = { id: "lf", playerId: "p1", title: "Late Fee: vs XI", templateId: "latefee_m1_0", amount: 150, status: "Paid", paymentMethod: "razorpay", razorpayPaymentId: "pay_A" };
    const old = buildTransactionsLedger({ players, matches, otherFees: [late], payments: [{ id: "pm1", matchId: "m1", playerId: "p1", status: "Paid", paymentMethod: "razorpay", razorpayPaymentId: "pay_A", feeCollectedAmount: 650 }] });
    const fresh = buildTransactionsLedger({ players, matches, otherFees: [late], payments: [{ id: "pm1", matchId: "m1", playerId: "p1", status: "Paid", paymentMethod: "razorpay", razorpayPaymentId: "pay_A", feeCollectedAmount: 500 }] });
    for (const r of [old, fresh]) {
      assert.equal(r.categoryTotals.match_fee, 500);
      assert.equal(r.categoryTotals.late_fee, 150);
      assert.equal(r.gatewayTotal, 650, "₹650 received, not ₹800");
    }
  });
});

describe("wiring", () => {
  const src = (f) => fs.readFileSync(f, "utf8");
  it("#5: marking a match fee paid by hand never records the late fee as Paid; it becomes a separate due", () => {
    const m = src("components/MatchesTab.tsx");
    const cash = m.slice(m.indexOf("const markPaidCash = async"), m.indexOf("const [bulkRemovingSquad"));
    assert.match(cash, /store\.recordLateFee\(payment\.playerId, match\.id\)/);
    assert.doesNotMatch(cash, /updateOtherFeeStatus|addOtherFee/);
    const d = src("components/DuesAndRemindersTab.tsx");
    assert.match(d, /selectedMethod === "cash_collected" \|\| selectedMethod === "deposited_directly"\) \{\s*const lf = await store\.recordLateFee\(due\.playerId, due\.matchId\);/);
  });
  it("#4: no one-click Paid/Unpaid toggles; fee changes go through /api/finance/other-fees", () => {
    assert.doesNotMatch(src("components/FinanceTab.tsx"), /Mark \{isPaid \? "Unpaid" : "Paid"\}/);
    assert.doesNotMatch(src("components/roster/PlayerDetailsModal.tsx"), /onChange=\{\(\) => store\.updateOtherFeeStatus/);
    const store = src("hooks/useStore.ts");
    assert.match(store, /authedFetch\("\/api\/finance\/other-fees"/);
    const fees = store.slice(store.indexOf("const otherFeeAction"), store.indexOf("const addFeeTemplate"));
    assert.doesNotMatch(fees, /setDoc|updateDoc|deleteDoc/);
    assert.match(src("firestore.rules"), /match \/otherFees\/\{feeId\} \{\s*allow read: if isFinanceAdmin\(\) \|\| isSuperAdmin\(\) \|\| isSelf\(playerId\);\s*allow create, update, delete: if false;/);
  });
  it("#6: Finance has a Needs attention tab and an overview banner", () => {
    const f = src("components/FinanceTab.tsx");
    assert.match(f, /\{ key: "attention", label: "Needs attention" \}/);
    assert.match(f, /<NeedsAttentionBanner onOpen=\{\(\) => setSubTab\("attention"\)\} \/>/);
  });
  it("header logo: the transparent club logo, else the bundled transparent KAvach logo", () => {
    assert.match(src("app/page.tsx"), /const logoUrl = store\.appConfig\?\.logoTransparentUrl \|\| undefined;/);
    assert.match(src("components/layout/AppHeader.tsx"), /src=\{logoUrl \|\| "\/kavach-logo\.png"\}/);
  });
});
