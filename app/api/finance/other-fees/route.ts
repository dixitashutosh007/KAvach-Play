/**
 * POST /api/finance/other-fees — every change to players/{playerId}/otherFees (server-audited).
 *
 * Other fees are custom charges (kit fee, …), No Show fees, recorded late fees and late-fee
 * exemptions. Browsers can no longer write them (firestore.rules); each action here re-reads in
 * a transaction and writes the change and its audit entry together.
 *
 *  { action: "create", playerId, title, amount, comment?, templateId? }
 *        Finance / Super Admin; Club Admin may create only "No Show" fees (their role, D-22).
 *  { action: "markPaid", playerId, feeId, method: cash|upi|bank, reference?, note? }
 *        records who collected it and when. Finance / Super Admin.
 *  { action: "markUnpaid", playerId, feeId, reason }
 *        reverses a MANUAL collection only; an online (Razorpay) payment is never reversed here.
 *  { action: "cancel", playerId, feeId, reason }      an unpaid fee is no longer owed (kept, Cancelled).
 *  { action: "recordLateFee", playerId, matchId }
 *        records the late fee for a match as its own UNPAID due (separate from the match fee),
 *        computed on the server from the match date; skipped when exempted or already recorded.
 */
import crypto from "crypto";
import { NextResponse } from "next/server.js";
import { FieldValue } from "firebase-admin/firestore";
import { requireRole } from "../../../../lib/server-auth.ts";
import { getServerFirestore } from "../../../../lib/server-db.ts";
import { actorNameFor, writeServerAudit } from "../../../../lib/server-audit.ts";
import { isSafeId } from "../../../../lib/weekend-ops-server.ts";
import { computeLateFees } from "../../../../lib/utils.ts";
import { isLateFeeExemption, isRecordedLateFee } from "../../../../lib/payment-decision.ts";

class FeeError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const METHODS: Record<string, "cash" | "upi" | "bank"> = {
  cash: "cash",
  upi: "upi",
  bank: "bank",
  // Labels used by the Dues report's "Mark Paid" dialog.
  cash_collected: "cash",
  deposited_directly: "bank",
};
const METHOD_LABEL = { cash: "Cash", upi: "UPI", bank: "Bank transfer" } as const;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const isNoShowTitle = (t: string) => /^no[\s-]?show\b/i.test(t);

export async function POST(req: Request) {
  const guard = await requireRole(req, ["financeAdmin", "superAdmin", "clubAdmin"]);
  if (!guard.ok) return guard.response;
  const isFinance = guard.roles.has("financeAdmin") || guard.roles.has("superAdmin");

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const action = String(body?.action || "");
  const playerId = typeof body?.playerId === "string" ? body.playerId.trim() : "";
  if (!isSafeId(playerId)) return NextResponse.json({ error: "A valid playerId is required." }, { status: 400 });
  if (!isFinance && !(action === "create" && isNoShowTitle(str(body?.title, 100)))) {
    return NextResponse.json({ error: "Only Finance Admin or Super Admin can change fees. Club Admins can add No Show fees." }, { status: 403 });
  }

  const db = getServerFirestore();
  const actorName = await actorNameFor(db, guard.uid);
  const nowIso = new Date().toISOString();
  const playerRef = db.collection("players").doc(playerId);
  const feesCol = playerRef.collection("otherFees");

  try {
    const result = await db.runTransaction(async (tx) => {
      const playerSnap = await tx.get(playerRef);
      if (!playerSnap.exists) throw new FeeError(404, "Player not found.");
      const playerName = String(playerSnap.data()?.name || "Player");
      const audit = (entityId: string, label: string, act: "created" | "paid" | "status_change", summary: string, changes: { field: string; oldValue?: string; newValue?: string }[]) =>
        writeServerAudit(db, { actorId: guard.uid, actorName, action: act, entity: "fee", entityId, entityLabel: label, changes, summary }, tx);

      if (action === "create") {
        const title = str(body?.title, 100);
        const amount = Number(body?.amount);
        const comment = str(body?.comment, 300);
        const templateId = str(body?.templateId, 120);
        if (!title) throw new FeeError(400, "Give the fee a title.");
        if (!Number.isFinite(amount) || amount < 0 || amount > 100000) throw new FeeError(400, "Enter an amount between ₹0 and ₹1,00,000.");
        if (templateId && !/^[A-Za-z0-9_-]+$/.test(templateId)) throw new FeeError(400, "Invalid template.");
        if (playerSnap.data()?.disabled === true) throw new FeeError(409, "This player is disabled.");
        if (templateId.startsWith("latefee_exempt_")) {
          const matchId = templateId.slice("latefee_exempt_".length);
          const existing = await tx.get(feesCol);
          if (existing.docs.some((d) => isLateFeeExemption(d.data(), matchId))) {
            throw new FeeError(409, `${playerName} is already exempt from the late fee for this match.`);
          }
        }
        const ref = feesCol.doc(crypto.randomUUID());
        tx.create(ref, {
          id: ref.id, playerId, title, amount: Math.round(amount), comment, templateId, status: "Unpaid",
          createdByUid: guard.uid, createdByName: actorName,
          createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        });
        await audit(ref.id, title, "created", `${actorName} added "${title}" (${inr(amount)}) for ${playerName}.`, [
          { field: "amount", newValue: inr(amount) }, { field: "playerId", newValue: playerId },
          ...(templateId ? [{ field: "templateId", newValue: templateId }] : []),
        ]);
        return { id: ref.id };
      }

      if (action === "recordLateFee") {
        const matchId = typeof body?.matchId === "string" ? body.matchId.trim() : "";
        if (!isSafeId(matchId)) throw new FeeError(400, "A valid matchId is required.");
        const [matchSnap, feesSnap] = await Promise.all([tx.get(db.collection("matches").doc(matchId)), tx.get(feesCol)]);
        if (!matchSnap.exists) throw new FeeError(404, "Match not found.");
        const m = matchSnap.data() || {};
        const fees = feesSnap.docs.map((d) => d.data());
        if (fees.some((f) => isLateFeeExemption(f, matchId))) return { recorded: 0, reason: "exempt" };
        if (fees.some((f) => isRecordedLateFee(f, matchId))) return { recorded: 0, reason: "already_recorded" };
        const label = `vs ${m.opponent || "Match"} (${m.date || ""})`;
        const due = computeLateFees(String(m.date || ""), matchId, playerId, label);
        for (const lf of due) {
          const ref = feesCol.doc(`lf_admin_${matchId}_${lf.weeks}`);
          tx.create(ref, {
            id: ref.id, playerId, title: lf.label, amount: lf.amount, comment: "Late fee recorded when the match fee was settled",
            templateId: `latefee_${matchId}_${lf.weeks}`, status: "Unpaid",
            createdByUid: guard.uid, createdByName: actorName,
            createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
          });
          await audit(ref.id, lf.label, "created", `Late fee ${inr(lf.amount)} recorded for ${playerName} (${label}) as a separate due by ${actorName}.`, [
            { field: "amount", newValue: inr(lf.amount) }, { field: "matchId", newValue: matchId },
          ]);
        }
        return { recorded: due.length, amount: due.reduce((s, l) => s + l.amount, 0) };
      }

      const feeId = typeof body?.feeId === "string" ? body.feeId.trim() : "";
      if (!isSafeId(feeId)) throw new FeeError(400, "A valid feeId is required.");
      const ref = feesCol.doc(feeId);
      const snap = await tx.get(ref);
      if (!snap.exists) throw new FeeError(404, "Fee not found.");
      const f = snap.data() || {};
      const label = `${f.title || "Fee"} · ${playerName}`;
      const online = Boolean(f.razorpayPaymentId || f.gatewayPaymentId || f.paymentMethod === "razorpay");

      if (action === "markPaid") {
        const method = METHODS[String(body?.method || "")];
        if (!method) throw new FeeError(400, "Choose how it was paid: cash, UPI or bank transfer.");
        if (f.status === "Paid") throw new FeeError(409, "This fee is already paid.");
        if (f.status === "Cancelled") throw new FeeError(409, "This fee was cancelled.");
        const reference = str(body?.reference, 120);
        const note = str(body?.note, 200);
        tx.update(ref, {
          status: "Paid", paymentMethod: "manual", manualMethod: method,
          collectedByUid: guard.uid, collectedByName: actorName, paidAt: nowIso,
          ...(reference ? { reference } : {}),
          paymentHistory: FieldValue.arrayUnion({ at: nowIso, status: "Paid", method, byUid: guard.uid, byName: actorName, ...(reference ? { reference } : {}), ...(note ? { note } : {}) }),
          updatedAt: FieldValue.serverTimestamp(),
        });
        await audit(feeId, label, "paid", `${METHOD_LABEL[method]} ${inr(Number(f.amount) || 0)} for "${f.title}" collected from ${playerName} by ${actorName}.${reference ? ` Ref ${reference}.` : ""}`, [
          { field: "status", oldValue: String(f.status || "Unpaid"), newValue: "Paid" },
          { field: "method", newValue: METHOD_LABEL[method] },
          { field: "collectedBy", newValue: actorName },
          ...(reference ? [{ field: "reference", newValue: reference }] : []),
        ]);
        return { status: "Paid" };
      }

      if (action === "markUnpaid") {
        const reason = str(body?.reason, 300);
        if (!reason) throw new FeeError(400, "Give a reason for reversing the payment.");
        if (f.status !== "Paid") throw new FeeError(409, "This fee is not marked Paid.");
        if (online) throw new FeeError(409, "This fee was paid online. An online payment can only be refunded through Razorpay and Finance, not reversed here.");
        tx.update(ref, {
          status: "Unpaid",
          paymentMethod: FieldValue.delete(), manualMethod: FieldValue.delete(), paidAt: FieldValue.delete(),
          collectedByUid: FieldValue.delete(), collectedByName: FieldValue.delete(), reference: FieldValue.delete(),
          paymentHistory: FieldValue.arrayUnion({ at: nowIso, status: "Unpaid", method: "reversal", byUid: guard.uid, byName: actorName, note: reason, original: { method: f.manualMethod || f.paymentMethod || null, collectedByName: f.collectedByName || null } }),
          updatedAt: FieldValue.serverTimestamp(),
        });
        await audit(feeId, label, "status_change", `Payment for "${f.title}" (${playerName}) reversed by ${actorName}; owed again. Reason: ${reason}`, [
          { field: "status", oldValue: "Paid", newValue: "Unpaid" }, { field: "reason", newValue: reason },
        ]);
        return { status: "Unpaid" };
      }

      if (action === "cancel") {
        const reason = str(body?.reason, 300);
        if (!reason) throw new FeeError(400, "Give a reason for cancelling the fee.");
        if (f.status === "Cancelled") return { status: "Cancelled", changed: false };
        if (f.status === "Paid") throw new FeeError(409, "A paid fee can't be cancelled. Reverse the payment first (cash/UPI/bank only).");
        tx.update(ref, { status: "Cancelled", cancelledBy: actorName, cancelledByUid: guard.uid, cancelledAt: FieldValue.serverTimestamp(), cancelReason: reason, updatedAt: FieldValue.serverTimestamp() });
        await audit(feeId, label, "status_change", `"${f.title}" (${inr(Number(f.amount) || 0)}) for ${playerName} cancelled by ${actorName}. Reason: ${reason}`, [
          { field: "status", oldValue: String(f.status || "Unpaid"), newValue: "Cancelled" }, { field: "reason", newValue: reason },
        ]);
        return { status: "Cancelled" };
      }

      throw new FeeError(400, "Unknown action.");
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err: any) {
    if (err instanceof FeeError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err?.code === 6 || String(err?.message || "").includes("ALREADY_EXISTS")) {
      return NextResponse.json({ ok: true, recorded: 0, reason: "already_recorded" });
    }
    console.error("[finance/other-fees] failed:", err?.message || err);
    return NextResponse.json({ error: "The change could not be saved. Nothing was changed; try again." }, { status: 500 });
  }
}
