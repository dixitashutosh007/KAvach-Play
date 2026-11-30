/**
 * #1: the confirmation polling after a player checkout reads only documents the player is
 * allowed to read (real firestore.rules, emulator), and flips to "found" once the server
 * (webhook, rules bypassed here) has settled them.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { makeItemsPaidReader, makeStudioRenewalReader } from "../lib/payment-confirmation.ts";

const host = process.env.FIRESTORE_EMULATOR_HOST;
describe("payment confirmation reads under the real rules (emulator)", { skip: !host && "FIRESTORE_EMULATOR_HOST not set" }, () => {
  let env, rut, fsSdk;
  before(async () => {
    rut = await import("@firebase/rules-unit-testing");
    fsSdk = await import("firebase/firestore");
    const [h, p] = host.split(":");
    env = await rut.initializeTestEnvironment({ projectId: "kavach-payconfirm-test", firestore: { host: h, port: Number(p), rules: fs.readFileSync("firestore.rules", "utf8") } });
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await db.doc("appUsers/uid_p1").set({ name: "P1", playerId: "p1", status: "Active", studioExpiryDate: "2026-12-01" });
      await db.doc("players/p1").set({ name: "P1", authUid: "uid_p1", inviteStatus: "Verified" });
      await db.doc("matches/m1").set({ opponent: "XI", fee: 500, date: "2026-11-28" });
      await db.doc("matches/m1/payments/pm1").set({ id: "pm1", matchId: "m1", playerId: "p1", status: "Unpaid", createdAt: new Date() });
      await db.doc("players/p1/otherFees/f1").set({ playerId: "p1", title: "Kit", amount: 300, status: "Unpaid", createdAt: new Date() });
      await db.doc("merchOrders/o1").set({ id: "o1", playerId: "p1", playerName: "P1", merchId: "x", merchName: "Cap", price: 499, paymentStatus: "Unpaid", orderStatus: "Order Placed", createdAt: new Date() });
    });
  });
  after(async () => env && env.cleanup());

  const readerAs = (uid) => {
    const db = env.authenticatedContext(uid).firestore();
    return async (path) => {
      const snap = await fsSdk.getDoc(fsSdk.doc(db, path));
      return snap.exists() ? snap.data() : null;
    };
  };
  const items = [
    { kind: "match", matchId: "m1", paymentId: "pm1" },
    { kind: "other", playerId: "p1", feeId: "f1" },
    { kind: "merch", orderId: "o1" },
    { kind: "lateFee" },
  ];

  it("the owner can read every polled document; 'absent' before the webhook, 'found' after", async () => {
    const read = readerAs("uid_p1");
    for (const path of ["matches/m1/payments/pm1", "players/p1/otherFees/f1", "merchOrders/o1", "appUsers/uid_p1"]) {
      await rut.assertSucceeds(fsSdk.getDoc(fsSdk.doc(env.authenticatedContext("uid_p1").firestore(), path)));
    }
    assert.equal(await makeItemsPaidReader(read, items)(), "absent");
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await db.doc("matches/m1/payments/pm1").update({ status: "Paid", paymentMethod: "razorpay" });
      await db.doc("players/p1/otherFees/f1").update({ status: "Paid", paymentMethod: "razorpay" });
      await db.doc("merchOrders/o1").update({ paymentStatus: "Paid" });
    });
    assert.equal(await makeItemsPaidReader(read, items)(), "found");
  });

  it("Studio: confirmed when the webhook moves the account's expiry date", async () => {
    const read = readerAs("uid_p1");
    const r = makeStudioRenewalReader(read, "appUsers/uid_p1", "2026-12-01");
    assert.equal(await r(), "absent");
    await env.withSecurityRulesDisabled(async (ctx) => ctx.firestore().doc("appUsers/uid_p1").update({ studioExpiryDate: "2027-01-01", isStudioMember: true }));
    assert.equal(await r(), "found");
  });

  it("another player can't read them (the reader treats a denial as 'not yet', never a crash)", async () => {
    const other = readerAs("uid_p2");
    assert.equal(await makeItemsPaidReader(other, items)(), "absent");
  });
});
