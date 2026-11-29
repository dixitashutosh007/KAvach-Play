/**
 * POST /api/shop/orders — server-authoritative, transactional shop order creation.
 *
 * Two callers:
 *  - A player ordering for their OWN linked player record. The Store pays online through the
 *    Razorpay checkout (/api/razorpay/order + webhook) and uses this route for ₹0 items; an
 *    order created here unpaid is the player's due (payable from My Dues), as before.
 *  - A Club Admin / Super Admin placing a MANUAL order on behalf of ANOTHER player
 *    (`isManual: true`, `paymentMode`):
 *      "cash" → Paid now; records who collected the cash and when.
 *      "dues" → Unpaid; the order itself is the player's due (existing merchOrders source of
 *               truth — no otherFees entry, no second ledger) and is payable through the normal
 *               My Dues checkout, which requires the server provenance stamped here.
 *    Admins cannot order for their own linked player record (use the Player Shop) and Finance
 *    Admins cannot create Shop orders (Shop management is a Club Admin capability, D-22).
 *
 * The server derives price (lib/shop.ts priceMerchSelection), fulfilment status (one MOQ rule,
 * lib/shop.ts) and payment status. Client-supplied price / status fields are ignored.
 * Idempotent per (actor, idempotencyKey); the order and its audit entry commit together.
 */
import crypto from "crypto";
import { NextResponse } from "next/server.js";
import { FieldValue } from "firebase-admin/firestore";
import { requireAuth, requireClubAdmin } from "../../../../lib/server-auth.ts";
import { getServerFirestore } from "../../../../lib/server-db.ts";
import { writeServerAudit } from "../../../../lib/server-audit.ts";
import { isSafeId } from "../../../../lib/weekend-ops-server.ts";
import { ShopPriceError, initialFulfilmentStatus, isProductUnavailable, moqProgress, priceMerchSelection } from "../../../../lib/shop.ts";

class OrderRequestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function stableNormalize(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (Array.isArray(val)) return val.map(stableNormalize);
  if (typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(val as Record<string, unknown>).sort()) {
      out[k] = stableNormalize((val as Record<string, unknown>)[k]);
    }
    return out;
  }
  return val;
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

export async function POST(req: Request) {
  const auth = await requireAuth(req);
  if (!auth.ok) return auth.response;

  let body: Record<string, any>;
  try {
    body = (await req.json()) as Record<string, any>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const merchId = typeof body?.merchId === "string" ? body.merchId.trim() : "";
  const playerId = typeof body?.playerId === "string" ? body.playerId.trim() : "";
  if (!isSafeId(merchId) || !isSafeId(playerId)) {
    return NextResponse.json({ error: "Valid merchId and playerId are required." }, { status: 400 });
  }
  const quantity = body?.quantity !== undefined ? Number(body.quantity) : 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
    return NextResponse.json({ error: "Quantity must be an integer between 1 and 20." }, { status: 400 });
  }
  if (
    body?.customSelections !== undefined &&
    (typeof body.customSelections !== "object" || body.customSelections === null || Array.isArray(body.customSelections))
  ) {
    return NextResponse.json({ error: "customSelections must be a key-value object." }, { status: 400 });
  }
  const customSelections = (body?.customSelections ?? {}) as Record<string, unknown>;

  const db = getServerFirestore();
  const userSnap = await db.collection("appUsers").doc(auth.uid).get();
  const userData = userSnap.exists ? userSnap.data() || {} : {};
  let linkedPlayerId = (typeof userData.playerId === "string" && userData.playerId.trim()) || auth.playerId || "";
  const ownPlayerId = linkedPlayerId || auth.uid;
  // `isManual` from someone ordering for THEMSELVES is ignored (a normal player order, as before).
  // Ordering for anyone else is a manual order and needs Shop-manager authority, resolved by the
  // role guard (Club Admin role or the Super Admin claim; Finance Admin alone is not enough —
  // requireAuth carries no roles).
  const isManual = body?.isManual === true ? playerId !== ownPlayerId || Boolean(body?.paymentMode) : playerId !== ownPlayerId;
  if (isManual) {
    const guard = await requireClubAdmin(req);
    if (!guard.ok) {
      return NextResponse.json(
        { error: body?.isManual === true ? "Only a Club Admin or Super Admin can place an order for another player." : "You can only place shop orders for your own linked player account." },
        { status: 403 },
      );
    }
    linkedPlayerId = linkedPlayerId || guard.playerId || "";
  }

  let paymentMode: "cash" | "dues" | null = null;
  if (isManual) {
    if (linkedPlayerId && linkedPlayerId === playerId) {
      return NextResponse.json(
        { error: "You can't place a manual order for your own player profile. Use the Player Shop for personal purchases." },
        { status: 403 },
      );
    }
    if (body?.paymentMode !== undefined && body.paymentMode !== "cash" && body.paymentMode !== "dues") {
      return NextResponse.json({ error: "Choose how payment is handled: cash collected or add to the player's dues." }, { status: 400 });
    }
    // Default (older clients): add to the player's dues — never Paid without an explicit cash choice.
    paymentMode = body.paymentMode === "cash" ? "cash" : "dues";
  }

  const rawKey = typeof body?.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  const safeAuditId =
    rawKey && /^[a-zA-Z0-9_-]{1,100}$/.test(rawKey)
      ? `shop_order_${crypto.createHash("sha256").update(`${auth.uid}:shop_order:${merchId}:${playerId}:${rawKey}`).digest("hex").slice(0, 32)}`
      : undefined;

  const details = {
    size: str(body.size, 40),
    spec: str(body.spec, 200),
    jerseyName: str(body.jerseyName, 40),
    jerseyNumber:
      body.jerseyNumber !== undefined && body.jerseyNumber !== null && String(body.jerseyNumber).trim()
        ? String(body.jerseyNumber).trim().slice(0, 10)
        : undefined,
  };
  const requestHash = crypto
    .createHash("sha256")
    .update(JSON.stringify(stableNormalize({ merchId, playerId, quantity, customSelections, ...details, isManual, paymentMode })))
    .digest("hex");

  const actorName = String(userData.name || "Player").slice(0, 120);

  try {
    const out = await db.runTransaction(async (tx) => {
      if (safeAuditId) {
        const auditSnap = await tx.get(db.collection("auditLogs").doc(safeAuditId));
        if (auditSnap.exists) {
          if (auditSnap.data()?.requestHash === requestHash) {
            return { deduplicated: true, id: String(auditSnap.data()?.entityId || "") };
          }
          throw new OrderRequestError(409, "Idempotency key already used with a different payload.");
        }
      }

      const [merchSnap, configSnap, playerSnap, existingOrdersSnap] = await Promise.all([
        tx.get(db.collection("merchandises").doc(merchId)),
        tx.get(db.collection("appConfig").doc("default")),
        tx.get(db.collection("players").doc(playerId)),
        tx.get(db.collection("merchOrders").where("merchId", "==", merchId)),
      ]);

      if (!playerSnap.exists) throw new OrderRequestError(404, `Player ${playerId} not found.`);
      const playerData = playerSnap.data() || {};
      if (playerData.disabled === true || playerData.status === "Disabled") {
        throw new OrderRequestError(409, "Orders cannot be placed for a disabled player account.");
      }
      if (!merchSnap.exists) throw new OrderRequestError(404, `Product ${merchId} not found.`);
      const merch = merchSnap.data() || {};
      if (isProductUnavailable(merch)) throw new OrderRequestError(409, "This product is currently unavailable.");
      // Admins may still record an order for a product that is closed to players (e.g. a late
      // cash sale); players may only order products that are open.
      if (!isManual && (merch.status === "Not Accepting Orders" || merch.isHidden === true)) {
        throw new OrderRequestError(409, "This product is not accepting orders right now.");
      }
      const shopEnabled = configSnap.exists ? configSnap.data()?.features?.shop !== false : true;
      if (!shopEnabled && !isManual) throw new OrderRequestError(403, "Club Shop is currently disabled.");

      const price = priceMerchSelection(merch, customSelections, quantity);

      const merchName = String(merch.name || "Merchandise").slice(0, 160);
      const playerName = String(playerData.name || "Player").slice(0, 120);
      const paid = price.total === 0 || paymentMode === "cash";
      const paymentStatus = paid ? "Paid" : "Unpaid";
      const existing = existingOrdersSnap.docs.map((d) => d.data() || {});
      const orderStatus = initialFulfilmentStatus(merch, existing, { quantity, paid });
      const nowIso = new Date().toISOString();

      const orderId = crypto.randomUUID();
      const orderPayload: Record<string, unknown> = {
        id: orderId,
        merchId,
        merchName,
        playerId,
        playerName,
        createdByUid: auth.uid,
        createdByName: actorName,
        orderSource: isManual ? "admin" : "player",
        quantity,
        price: price.total,
        priceBreakdown: {
          basePrice: price.basePrice,
          customAdditions: price.customAdditions,
          unitPrice: price.unitPrice,
          quantity,
          totalPrice: price.total,
          items: price.items,
        },
        // Server provenance (client-unwritable in firestore.rules): lets My Dues accept an Unpaid
        // order for online payment and lets the webhook verify the amount.
        trustedSource: "server",
        priceSnapshot: { unitPrice: price.unitPrice, quantity, totalAmount: price.total, currency: "INR" },
        ...(price.customAdditions > 0 ? { customPriceAdditions: price.customAdditions } : {}),
        orderStatus,
        paymentStatus,
        isManual,
        paymentHistory: [
          {
            at: nowIso,
            status: paymentStatus,
            ...(paymentMode === "cash"
              ? { method: "cash", byUid: auth.uid, byName: actorName, note: "Cash collected at order" }
              : paymentMode === "dues"
                ? { method: "dues", byUid: auth.uid, byName: actorName, note: "Added to the player's dues" }
                : { method: price.total === 0 ? "free" : "order" }),
          },
        ],
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (paymentMode === "cash") {
        Object.assign(orderPayload, {
          paymentMethod: "cash",
          cashCollectedByUid: auth.uid,
          cashCollectedByName: actorName,
          cashCollectedAt: nowIso,
          paidAt: nowIso,
        });
      }
      if (Object.keys(price.selections).length > 0) orderPayload.customSelections = price.selections;
      for (const [k, v] of Object.entries(details)) if (v) orderPayload[k] = v;

      tx.create(db.collection("merchOrders").doc(orderId), orderPayload);
      // One MOQ rule: a paid order that completes the batch readies the batch's waiting orders.
      if (paid && moqProgress(merch, [...existing, { paymentStatus: "Paid", quantity }]).reached) {
        for (const d of existingOrdersSnap.docs) {
          if ((d.data() || {}).orderStatus !== "Awaiting Min Order Qnty") continue;
          tx.update(d.ref, {
            orderStatus: "Ready to Place Order",
            fulfilmentHistory: FieldValue.arrayUnion({ at: nowIso, from: "Awaiting Min Order Qnty", to: "Ready to Place Order", byName: "Minimum quantity reached" }),
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
      }
      await writeServerAudit(
        db,
        {
          ...(safeAuditId ? { id: safeAuditId } : {}),
          requestHash,
          actorId: auth.uid,
          actorName,
          actorType: isManual ? "admin" : "player",
          action: "created",
          entity: "merch_order",
          entityId: orderId,
          entityLabel: `${playerName} - ${merchName}`,
          changes: [
            { field: "merchName", newValue: merchName },
            { field: "playerId", newValue: playerId },
            { field: "quantity", newValue: String(quantity) },
            { field: "price", newValue: `₹${price.total}` },
            { field: "orderStatus", newValue: orderStatus },
            { field: "paymentStatus", newValue: paymentStatus },
            ...(paymentMode ? [{ field: "paymentMode", newValue: paymentMode === "cash" ? "cash collected" : "added to dues" }] : []),
            ...(isManual ? [{ field: "createdBy", newValue: actorName }] : []),
          ],
          summary: isManual
            ? `${actorName} placed an order for ${playerName}: "${merchName}" ×${quantity} (₹${price.total}) — ${paymentMode === "cash" ? `cash collected by ${actorName}` : "added to the player's dues"}.`
            : `${actorName} placed an order: "${merchName}" ×${quantity} (₹${price.total}).`,
        },
        tx,
      );

      return { deduplicated: false, id: orderId, price: price.total, paymentStatus, orderStatus };
    });

    return NextResponse.json({ ok: true, ...out });
  } catch (err: any) {
    if (err instanceof OrderRequestError || err instanceof ShopPriceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err?.code === 6 || String(err?.message || "").includes("ALREADY_EXISTS")) {
      return NextResponse.json({ ok: true, deduplicated: true });
    }
    console.error("[shop/orders] create failed:", err?.message || err);
    return NextResponse.json({ error: "Could not place shop order." }, { status: 500 });
  }
}
