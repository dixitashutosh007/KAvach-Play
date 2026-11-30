/**
 * POST /api/admin/shop/orders — Club Admin / Super Admin order management (server-audited).
 *
 * Every consequential change to a merchOrders document goes through here; the Firestore rules
 * no longer let any client change payment, fulfilment, price or ownership fields directly.
 * Each action re-reads the order inside a transaction and writes the change and its audit
 * entry together. Payment and fulfilment are independent.
 *
 *  { action: "fulfilment", orderId, orderStatus }      stored status values only (lib/shop.ts)
 *  { action: "markCashPaid", orderId, note? }          Unpaid/Failed → Paid; records collector + time
 *  { action: "markUnpaid", orderId, reason }           undo a mistaken CASH collection only
 *                                                      (online payments are never reversed here)
 *  { action: "editDetails", orderId, size?, spec?, jerseyName?, jerseyNumber?, customSelections?, quantity? }
 *        re-priced on the server; a Paid order's amount can never change
 *  { action: "delete", orderId, reason }               Unpaid/Failed orders with no gateway payment;
 *                                                      the full order is kept in the audit entry
 *
 * markCashPaid, delete and amount-changing edits answer 409 { code: "PAYMENT_IN_PROGRESS" } while
 * the player has a recent pending My Dues checkout for the order; resend with
 * `confirmPendingPayment: true` to proceed (recorded in the audit entry).
 *
 * Finance Admins are not Shop managers (D-22) and get 403 here; they keep read access.
 */
import { NextResponse } from "next/server.js";
import { FieldValue } from "firebase-admin/firestore";
import { requireClubAdmin } from "../../../../../lib/server-auth.ts";
import { getServerFirestore } from "../../../../../lib/server-db.ts";
import { actorNameFor, writeServerAudit } from "../../../../../lib/server-audit.ts";
import { isSafeId } from "../../../../../lib/weekend-ops-server.ts";
import { ShopPriceError, fulfilmentLabel, isFulfilmentStatus, moqProgress, pendingPaymentForOrder, priceMerchSelection } from "../../../../../lib/shop.ts";

class ActionError extends Error {
  status: number;
  code?: string;
  details?: Record<string, unknown>;
  constructor(status: number, message: string, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : undefined);
const hasGatewayPayment = (o: any) => Boolean(o.razorpayPaymentId || o.gatewayPaymentId);

export async function POST(req: Request) {
  const guard = await requireClubAdmin(req);
  if (!guard.ok) return guard.response;
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const action = String(body?.action || "");
  const orderId = typeof body?.orderId === "string" ? body.orderId.trim() : "";
  if (!isSafeId(orderId)) return NextResponse.json({ error: "A valid orderId is required." }, { status: 400 });

  const db = getServerFirestore();
  const actorName = await actorNameFor(db, guard.uid);
  const nowIso = new Date().toISOString();

  try {
    const result = await db.runTransaction(async (tx) => {
      const ref = db.collection("merchOrders").doc(orderId);
      const snap = await tx.get(ref);
      if (!snap.exists) throw new ActionError(404, "Order not found.");
      const o = snap.data() || {};
      const label = `${o.playerName || "Player"} - ${o.merchName || "Item"}`;
      const audit = (summary: string, changes: { field: string; oldValue?: string; newValue?: string }[], extra: Record<string, unknown> = {}) =>
        writeServerAudit(
          db,
          { actorId: guard.uid, actorName, action: action === "delete" ? "deleted" : "updated", entity: "merch_order", entityId: orderId, entityLabel: label, changes, summary, ...extra },
          tx,
        );

      // F-04: a player may be paying for this order in My Dues right now. Settling, deleting or
      // re-pricing it would make that captured payment unappliable (refund needed), so refuse
      // unless the admin explicitly confirms; the override is recorded in the audit entry.
      const pendingPaymentGuard = async (what: string) => {
        if (typeof o.playerId !== "string" || !o.playerId) return [] as { field: string; newValue: string }[];
        const snap = await tx.get(db.collection("razorpayIntents").where("playerId", "==", o.playerId));
        const pending = pendingPaymentForOrder(snap.docs.map((d) => ({ id: d.id, data: d.data() })), orderId, Date.now());
        if (!pending) return [];
        const mins = Math.max(1, Math.round((Date.now() - pending.startedAtMs) / 60000));
        if (body?.confirmPendingPayment !== true) {
          throw new ActionError(
            409,
            `${o.playerName || "The player"} started paying for this order online ${mins} min ago. If that payment completes after you ${what}, it can't be applied and must be refunded through Finance.`,
            "PAYMENT_IN_PROGRESS",
            { intentId: pending.intentId, startedAt: new Date(pending.startedAtMs).toISOString() },
          );
        }
        return [{ field: "pendingOnlinePayment", newValue: `intent ${pending.intentId} started ${new Date(pending.startedAtMs).toISOString()}; admin proceeded` }];
      };

      if (action === "fulfilment") {
        const next = body?.orderStatus;
        if (!isFulfilmentStatus(next)) throw new ActionError(400, "Choose a valid fulfilment status.");
        if (o.orderStatus === next) return { changed: false };
        tx.update(ref, {
          orderStatus: next,
          fulfilmentHistory: FieldValue.arrayUnion({ at: nowIso, from: o.orderStatus || null, to: next, byUid: guard.uid, byName: actorName }),
          ...(next === "Fulfilled" ? { deliveredAt: nowIso } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        });
        await audit(`Fulfilment for ${label}: ${fulfilmentLabel(o.orderStatus)} → ${fulfilmentLabel(next)}.`, [
          { field: "orderStatus", oldValue: String(o.orderStatus || ""), newValue: next },
        ]);
        return { changed: true, orderStatus: next };
      }

      if (action === "markCashPaid") {
        if (o.paymentStatus === "Paid") throw new ActionError(409, "This order is already paid.");
        if (hasGatewayPayment(o)) throw new ActionError(409, "This order has an online payment on record; reconcile it in Finance instead.");
        const pendingChanges = await pendingPaymentGuard("record cash");
        const note = str(body?.note, 200) || "";
        // One MOQ rule (lib/shop.ts): reads first, then writes.
        const promote: any[] = [];
        let readySelf = false;
        if (typeof o.merchId === "string" && o.merchId) {
          const [mSnap, batchSnap] = await Promise.all([
            tx.get(db.collection("merchandises").doc(o.merchId)),
            tx.get(db.collection("merchOrders").where("merchId", "==", o.merchId)),
          ]);
          const orders = batchSnap.docs.map((d) => (d.id === orderId ? { ...d.data(), paymentStatus: "Paid" } : d.data()));
          if (mSnap.exists && moqProgress(mSnap.data(), orders).reached) {
            for (const d of batchSnap.docs) {
              if (d.data()?.orderStatus !== "Awaiting Min Order Qnty") continue;
              if (d.id === orderId) readySelf = true;
              else promote.push(d);
            }
          }
        }
        for (const d of promote) {
          tx.update(d.ref, {
            orderStatus: "Ready to Place Order",
            fulfilmentHistory: FieldValue.arrayUnion({ at: nowIso, from: "Awaiting Min Order Qnty", to: "Ready to Place Order", byName: "Minimum quantity reached" }),
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        tx.update(ref, {
          ...(readySelf ? { orderStatus: "Ready to Place Order" } : {}),
          paymentStatus: "Paid",
          paymentMethod: "cash",
          cashCollectedByUid: guard.uid,
          cashCollectedByName: actorName,
          cashCollectedAt: nowIso,
          paidAt: nowIso,
          paymentHistory: FieldValue.arrayUnion({ at: nowIso, status: "Paid", method: "cash", byUid: guard.uid, byName: actorName, ...(note ? { note } : {}) }),
          updatedAt: FieldValue.serverTimestamp(),
        });
        await audit(`Cash ₹${Number(o.price) || 0} collected for ${label} by ${actorName}.${note ? ` Note: ${note}` : ""}`, [
          { field: "paymentStatus", oldValue: String(o.paymentStatus || "Unpaid"), newValue: "Paid" },
          { field: "paymentMethod", newValue: "cash" },
          { field: "cashCollectedBy", newValue: actorName },
          ...pendingChanges,
        ]);
        return { changed: true, paymentStatus: "Paid" };
      }

      if (action === "markUnpaid") {
        const reason = str(body?.reason, 300);
        if (!reason) throw new ActionError(400, "Give a reason for reversing the cash collection.");
        if (o.paymentStatus !== "Paid") throw new ActionError(409, "This order is not marked Paid.");
        if (o.paymentMethod !== "cash" || hasGatewayPayment(o)) {
          throw new ActionError(409, "Only a cash collection recorded here can be reversed. Online payments need a refund through Finance.");
        }
        tx.update(ref, {
          paymentStatus: "Unpaid",
          paymentMethod: FieldValue.delete(),
          paidAt: FieldValue.delete(),
          cashReversals: FieldValue.arrayUnion({
            at: nowIso, byUid: guard.uid, byName: actorName, reason,
            original: { collectedByName: o.cashCollectedByName || null, collectedAt: o.cashCollectedAt || null },
          }),
          cashCollectedByUid: FieldValue.delete(),
          cashCollectedByName: FieldValue.delete(),
          cashCollectedAt: FieldValue.delete(),
          paymentHistory: FieldValue.arrayUnion({ at: nowIso, status: "Unpaid", method: "cash_reversal", byUid: guard.uid, byName: actorName, note: reason }),
          updatedAt: FieldValue.serverTimestamp(),
        });
        await audit(`Cash collection for ${label} reversed by ${actorName} (back to the player's dues). Reason: ${reason}`, [
          { field: "paymentStatus", oldValue: "Paid", newValue: "Unpaid" },
          { field: "reason", newValue: reason },
        ]);
        return { changed: true, paymentStatus: "Unpaid" };
      }

      if (action === "editDetails") {
        const patch: Record<string, unknown> = {};
        const changes: { field: string; oldValue?: string; newValue?: string }[] = [];
        for (const [field, max] of [["size", 40], ["spec", 200], ["jerseyName", 40], ["jerseyNumber", 10]] as const) {
          if (body[field] === undefined) continue;
          const v = str(body[field] === null ? "" : String(body[field]), max) || "";
          if ((o[field] || "") === v) continue;
          patch[field] = v ? v : FieldValue.delete();
          changes.push({ field, oldValue: String(o[field] || ""), newValue: v });
        }
        if (body.customSelections !== undefined || body.quantity !== undefined) {
          const mSnap = await tx.get(db.collection("merchandises").doc(String(o.merchId || "")));
          if (!mSnap.exists) throw new ActionError(409, "The product no longer exists, so options can't be changed.");
          const quantity = body.quantity !== undefined ? Number(body.quantity) : Number(o.quantity) || 1;
          const selections = body.customSelections !== undefined ? body.customSelections : o.customSelections || {};
          if (selections === null || typeof selections !== "object" || Array.isArray(selections)) throw new ActionError(400, "customSelections must be a key-value object.");
          const price = priceMerchSelection(mSnap.data(), selections, quantity);
          if (price.total !== Number(o.price)) {
            if (o.paymentStatus === "Paid" || hasGatewayPayment(o)) {
              throw new ActionError(409, `That change would alter the amount (₹${o.price} → ₹${price.total}) of a paid order. Create a new order instead.`);
            }
            changes.push(...(await pendingPaymentGuard("change the amount")));
            Object.assign(patch, {
              price: price.total,
              priceSnapshot: { unitPrice: price.unitPrice, quantity, totalAmount: price.total, currency: "INR" },
              priceBreakdown: { basePrice: price.basePrice, customAdditions: price.customAdditions, unitPrice: price.unitPrice, quantity, totalPrice: price.total, items: price.items },
              customPriceAdditions: price.customAdditions > 0 ? price.customAdditions : FieldValue.delete(),
              trustedSource: "server",
            });
            changes.push({ field: "price", oldValue: `₹${o.price}`, newValue: `₹${price.total}` });
          }
          if (JSON.stringify(price.selections) !== JSON.stringify(o.customSelections || {})) {
            patch.customSelections = price.selections;
            changes.push({ field: "customSelections", oldValue: JSON.stringify(o.customSelections || {}), newValue: JSON.stringify(price.selections) });
          }
          if (quantity !== (Number(o.quantity) || 1)) {
            patch.quantity = quantity;
            changes.push({ field: "quantity", oldValue: String(o.quantity || 1), newValue: String(quantity) });
          }
        }
        if (changes.length === 0) return { changed: false };
        tx.update(ref, { ...patch, updatedAt: FieldValue.serverTimestamp() });
        await audit(`Order details for ${label} edited by ${actorName}: ${changes.map((c) => c.field).join(", ")}.`, changes);
        return { changed: true };
      }

      if (action === "delete") {
        const reason = str(body?.reason, 300);
        if (!reason) throw new ActionError(400, "Give a reason for deleting the order.");
        if (o.paymentStatus === "Paid" || hasGatewayPayment(o)) {
          throw new ActionError(409, "Paid orders are payment records and can't be deleted. Reverse the cash collection first, or refund an online payment through Finance.");
        }
        const pendingChanges = await pendingPaymentGuard("delete it");
        tx.delete(ref);
        await audit(`Order ${label} (₹${o.price}, ${o.paymentStatus || "Unpaid"}) deleted by ${actorName}. Reason: ${reason}`, [
          { field: "order", oldValue: JSON.stringify({ ...o, createdAt: undefined, updatedAt: undefined }).slice(0, 4000), newValue: "(deleted)" },
          { field: "reason", newValue: reason },
          ...pendingChanges,
        ]);
        return { changed: true, deleted: true };
      }

      throw new ActionError(400, "Unknown action.");
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err: any) {
    if (err instanceof ActionError) {
      return NextResponse.json({ error: err.message, ...(err.code ? { code: err.code } : {}), ...(err.details || {}) }, { status: err.status });
    }
    if (err instanceof ShopPriceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[admin/shop/orders] failed:", err?.message || err);
    return NextResponse.json({ error: "The change could not be saved. Nothing was changed; try again." }, { status: 500 });
  }
}
