/**
 * Final security audit (2026-11-28) — Firestore rules regressions
 * (tests/final-audit-rules.emulator.test.mjs). Runs against the Firebase Emulator only.
 *
 *  FA-01 A player cannot erase their own match-fee obligation once match finances are closed
 *        (Unpaid → Not Playing); availability notes and open-match self-service still work.
 *  FA-02 Self-registration can only create a Pending join request with profile fields
 *        (no self-approval, membership, ID or lifecycle fields).
 *  FA-03 Badge awards and catches are server-only (written by the audited Admin APIs).
 *  FA-04 Posts (feed, announcements, POTW) are server-only: no client role can create, edit
 *        (including isAnnouncement / kind / potw metadata) or delete them directly.
 */
import { describe, it, before, after, beforeEach } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rulesContent = fs.readFileSync(path.resolve(__dirname, "../firestore.rules"), "utf8");
const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;

describe(
  "Final audit: Firestore rules regressions",
  { skip: !emulatorHost && "FIRESTORE_EMULATOR_HOST not set (requires local emulator runner)" },
  () => {
    let testEnv, rut, F;
    before(async () => {
      if (!emulatorHost) return;
      rut = await import("@firebase/rules-unit-testing");
      F = await import("firebase/firestore");
      testEnv = await rut.initializeTestEnvironment({
        projectId: "kavach-final-audit-test",
        firestore: { host: emulatorHost.split(":")[0], port: parseInt(emulatorHost.split(":")[1], 10), rules: rulesContent },
      });
    });
    after(async () => {
      if (testEnv) await testEnv.cleanup();
    });

    const baseMatch = { groundId: "g1", format: "T20", jerseyColor: "Scarlet Red", opponent: "XI", matchType: "Practice", fee: 700, date: "2026-11-30", time: "07:00", maxSquadSize: 12 };
    beforeEach(async () => {
      if (!testEnv) return;
      await testEnv.clearFirestore();
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        const now = new Date();
        await db.doc("grounds/g1").set({ name: "RBC" });
        await db.doc("appUsers/ca").set({ name: "CA", role: "player", isClubAdmin: true, status: "Active" });
        await db.doc("appUsers/fa").set({ name: "FA", role: "player", isFinanceAdmin: true, status: "Active" });
        await db.doc("appUsers/pl").set({ name: "PL", role: "player", playerId: "p1", status: "Active" });
        await db.doc("appUsers/newbie").set({ name: "New", role: "player" });
        await db.doc("players/p1").set({ id: "p1", name: "P1", authUid: "pl", inviteStatus: "Accepted" });
        await db.doc("matches/open").set({ ...baseMatch, createdAt: now, updatedAt: now });
        await db.doc("matches/closed").set({ ...baseMatch, financeStatus: "closed", createdAt: now, updatedAt: now });
        const pay = (id, m, extra) => db.doc(`matches/${m}/payments/${id}`).set({ id, matchId: m, playerId: "p1", availability: "Confirmed", createdAt: now, updatedAt: now, ...extra });
        await pay("oUnpaid", "open", { status: "Unpaid" });
        await pay("cUnpaid", "closed", { status: "Unpaid" });
        await db.doc("badges/b1").set({ playerId: "p1", badgeType: "x", awardedBy: "ca", awardedAt: now, redeemed: false });
        await db.doc("posts/feed1").set({ id: "feed1", text: "Nets on Thursday", isAnnouncement: false, comments: [], createdAt: now });
        await db.doc("posts/ann1").set({ id: "ann1", title: "Kit day", text: "Collect kits", isAnnouncement: true, createdAt: now });
        await db.doc("posts/potw_2026-11-28").set({ id: "potw_2026-11-28", kind: "potw", isAnnouncement: true, potw: { playerId: "p1", weekendId: "2026-11-28" }, createdAt: now });
      });
    });
    const as = (uid) => testEnv.authenticatedContext(uid).firestore();
    const ts = () => F.serverTimestamp();

    it("FA-01 a player cannot erase their own dues on a finance-closed match", async () => {
      await rut.assertFails(as("pl").doc("matches/closed/payments/cUnpaid").update({ status: "Not Playing", availability: "No", updatedAt: ts() }));
    });
    it("FA-01 a player can still update availability notes on a closed match and self-serve on an open match", async () => {
      await rut.assertSucceeds(as("pl").doc("matches/closed/payments/cUnpaid").update({ availabilityNote: "running late", updatedAt: ts() }));
      await rut.assertSucceeds(as("pl").doc("matches/open/payments/oUnpaid").update({ status: "Not Playing", availability: "No", updatedAt: ts() }));
    });
    it("FA-01 Club Admin can still remove an unpaid player on a closed match (approved C2 behaviour)", async () => {
      await rut.assertSucceeds(as("ca").doc("matches/closed/payments/cUnpaid").update({ status: "Not Playing", updatedAt: ts() }));
    });

    const registration = () => ({
      name: "New Player", email: "new@example.com", mobile: "+919876543210", inviteStatus: "Pending",
      createdAt: ts(), updatedAt: ts(), dob: "2000-01-01", locality: "X", bloodGroup: "O+",
      emergencyContact: "+919876543211", battingStyle: "Right-hand bat", bowlingStyle: "None",
      isWicketKeeper: false, chestSize: "40", jerseyNumber: "7",
    });
    it("FA-02 the RegistrationForm payload (Pending) is still accepted", async () => {
      await rut.assertSucceeds(as("newbie").doc("players/newbie").set(registration()));
    });
    it("FA-02 a new user cannot self-approve or self-grant membership / lifecycle fields", async () => {
      await rut.assertFails(as("newbie").doc("players/newbie").set({ ...registration(), inviteStatus: "Verified" }));
      await rut.assertFails(as("newbie").doc("players/newbie").set({ ...registration(), isStudioMember: true, studioEndDate: "2099-12-31" }));
      await rut.assertFails(as("newbie").doc("players/newbie").set({ ...registration(), kavachId: "KV-001" }));
      await rut.assertFails(as("newbie").doc("players/newbie").set({ ...registration(), disabled: false, feePlanIds: ["plan_1"] }));
    });
    it("FA-02 Club Admin can still create players directly", async () => {
      await rut.assertSucceeds(as("ca").doc("players/p_new").set({ ...registration(), inviteStatus: "Verified", kavachId: "KV-002" }));
    });

    it("FA-03 no client (Club Admin included) writes badges or catches directly", async () => {
      await rut.assertFails(as("ca").doc("badges/b2").set({ playerId: "p1", badgeType: "x", awardedBy: "ca", awardedAt: ts(), redeemed: false }));
      await rut.assertFails(as("ca").doc("badges/b1").delete());
      await rut.assertFails(as("ca").doc("catchLog/c1").set({ playerId: "p1", type: "stunning", count: 1 }));
      await rut.assertSucceeds(as("pl").doc("badges/b1").get());
    });
    it("FA-04 posts stay readable by signed-in members", async () => {
      await rut.assertSucceeds(as("pl").doc("posts/feed1").get());
      await rut.assertSucceeds(as("ca").doc("posts/potw_2026-11-28").get());
      await rut.assertFails(testEnv.unauthenticatedContext().firestore().doc("posts/feed1").get());
    });
    it("FA-04 no client role can edit post text or POTW / announcement metadata directly", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await ctx.firestore().doc("appUsers/sa").set({ name: "SA", role: "player", status: "Active" });
      });
      const superAdmin = testEnv.authenticatedContext("sa", { admin: true }).firestore();
      for (const db of [as("ca"), as("fa"), superAdmin, as("pl")]) {
        await rut.assertFails(db.doc("posts/feed1").update({ text: "edited" }));
        await rut.assertFails(db.doc("posts/feed1").update({ isAnnouncement: true }));
        await rut.assertFails(db.doc("posts/ann1").update({ isAnnouncement: false }));
        await rut.assertFails(db.doc("posts/potw_2026-11-28").update({ kind: "post" }));
        await rut.assertFails(db.doc("posts/potw_2026-11-28").update({ "potw.playerId": "someone_else" }));
        await rut.assertFails(db.doc("posts/feed1").update({ comments: [{ id: "c1", text: "hi" }] }));
      }
    });
    it("FA-04 no client role can create or delete posts directly", async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await ctx.firestore().doc("appUsers/sa").set({ name: "SA", role: "player", status: "Active" });
      });
      const superAdmin = testEnv.authenticatedContext("sa", { admin: true }).firestore();
      for (const db of [as("ca"), as("fa"), superAdmin, as("pl")]) {
        await rut.assertFails(db.doc("posts/new1").set({ text: "x", isAnnouncement: false, createdAt: ts() }));
        await rut.assertFails(db.doc("posts/fake_potw").set({ kind: "potw", isAnnouncement: true, potw: { playerId: "p1" }, createdAt: ts() }));
        await rut.assertFails(db.doc("posts/feed1").delete());
        await rut.assertFails(db.doc("posts/potw_2026-11-28").delete());
      }
    });
  },
);
