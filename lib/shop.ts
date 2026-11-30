/**
 * Club Shop business rules shared by the server (API routes, Razorpay order derivation)
 * and the UI. One module, so the two can never disagree.
 *
 * - Fulfilment: stored `orderStatus` values are unchanged (backward compatible); only the
 *   labels shown to people are clearer.
 * - Minimum Order Quantity (MOQ): ONE rule. A product's current vendor batch counts the
 *   quantity of PAID orders for that product, minus the product's `targetBaseline` (set when
 *   an admin starts a new batch). The batch is "reached" when that count ≥ minOrderQuantity.
 *   An order that is still "Awaiting Min Order Qnty" is shown as "Ready for Vendor Order" once
 *   its batch is reached, so no client ever has to rewrite other players' orders.
 * - Price: base price + every selected option whose modifier type is "Add" (same semantics as
 *   calculateAuthoritativeMerchPrice in lib/razorpay-order.ts), times quantity.
 * - Payment and fulfilment are independent: nothing here derives one from the other.
 */

export const FULFILMENT_STATUSES = [
  "Order Placed",
  "Awaiting Min Order Qnty",
  "Ready to Place Order",
  "Order Received",
  "Fulfilled",
] as const;
export type FulfilmentStatus = (typeof FULFILMENT_STATUSES)[number];

export const FULFILMENT_LABELS: Record<FulfilmentStatus, string> = {
  "Order Placed": "Order Placed",
  "Awaiting Min Order Qnty": "Awaiting Minimum Quantity",
  "Ready to Place Order": "Ready for Vendor Order",
  "Order Received": "Received by Club",
  Fulfilled: "Delivered to Player",
};

export const PAYMENT_STATUSES = ["Paid", "Unpaid", "Failed"] as const;
export type ShopPaymentStatus = (typeof PAYMENT_STATUSES)[number];

export function isFulfilmentStatus(v: unknown): v is FulfilmentStatus {
  return typeof v === "string" && (FULFILMENT_STATUSES as readonly string[]).includes(v);
}

export function fulfilmentLabel(status: unknown): string {
  return isFulfilmentStatus(status) ? FULFILMENT_LABELS[status] : String(status || "Order Placed");
}

type OrderLike = {
  merchId?: string;
  quantity?: number | string;
  paymentStatus?: string;
  orderStatus?: string;
};
type MerchLike = { minOrderQuantity?: number | string; targetBaseline?: number | string };

export const orderQuantity = (o: { quantity?: number | string } | null | undefined): number => {
  const q = Number(o?.quantity);
  return Number.isInteger(q) && q > 0 ? q : 1;
};

/** Current vendor batch for one product (see module doc for the rule). */
export function moqProgress(merch: MerchLike | null | undefined, ordersForMerch: OrderLike[]) {
  const moq = Math.max(1, Math.floor(Number(merch?.minOrderQuantity) || 1));
  const paidUnits = ordersForMerch
    .filter((o) => o.paymentStatus === "Paid")
    .reduce((s, o) => s + orderQuantity(o), 0);
  const baseline = Math.max(0, Math.floor(Number(merch?.targetBaseline) || 0));
  const units = Math.max(0, paidUnits - baseline);
  return { moq, paidUnits, baseline, units, reached: units >= moq };
}

/** Stored status for a NEW order: `paid` says whether it counts toward the batch now. */
export function initialFulfilmentStatus(
  merch: MerchLike | null | undefined,
  ordersForMerch: OrderLike[],
  next: { quantity: number; paid: boolean },
): FulfilmentStatus {
  const { units, moq } = moqProgress(merch, ordersForMerch);
  return units + (next.paid ? next.quantity : 0) >= moq ? "Ready to Place Order" : "Awaiting Min Order Qnty";
}

/** Status to SHOW: an awaiting order whose batch has been reached is ready for the vendor. */
export function displayFulfilmentStatus(order: OrderLike, batchReached: boolean): FulfilmentStatus {
  const s = isFulfilmentStatus(order.orderStatus) ? order.orderStatus : "Order Placed";
  return s === "Awaiting Min Order Qnty" && batchReached ? "Ready to Place Order" : s;
}

export class ShopPriceError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

type CustomFieldLike = {
  name?: string;
  required?: boolean;
  options?: { value?: string; priceModifierType?: string; priceModifierValue?: number | string }[];
};

/**
 * Authoritative price of one selection. Unknown option names, missing options (every defined
 * option field is required unless `required === false`) and invalid choices are rejected.
 */
export function priceMerchSelection(
  merch: { basePrice?: number | string; price?: number | string; customFields?: CustomFieldLike[]; customOptions?: any[] } | null | undefined,
  selections: Record<string, unknown> | null | undefined,
  quantity = 1,
) {
  const basePrice = Number(merch?.basePrice ?? merch?.price);
  if (!Number.isFinite(basePrice) || basePrice < 0) throw new ShopPriceError("Product has an invalid base price.", 409);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) throw new ShopPriceError("Quantity must be between 1 and 20.");
  const fields = new Map<string, CustomFieldLike>();
  for (const f of Array.isArray(merch?.customFields) ? merch!.customFields! : []) {
    const name = typeof f?.name === "string" ? f.name.trim() : "";
    if (name) fields.set(name, f);
  }
  // Older products: `customOptions` [{ label, required?, choices?: [{ label, price }] | price }].
  for (const opt of Array.isArray(merch?.customOptions) ? merch!.customOptions! : []) {
    const name = typeof opt?.label === "string" ? opt.label.trim() : typeof opt?.name === "string" ? opt.name.trim() : "";
    if (!name) continue;
    const choices = Array.isArray(opt.choices)
      ? opt.choices.map((c: any) => ({ value: String(c?.label ?? c?.value ?? ""), add: Number(c?.price ?? 0) }))
      : [{ value: name, add: Number(opt?.price ?? 0) }];
    for (const c of choices) {
      if (!Number.isFinite(c.add) || c.add < 0) throw new ShopPriceError(`Product option '${name}: ${c.value}' has an invalid or negative price.`, 409);
    }
    fields.set(name, {
      name,
      required: opt.required !== false,
      options: choices.filter((c: any) => c.value).map((c: any) => ({ value: c.value, priceModifierType: "Add", priceModifierValue: c.add })),
    });
  }
  const sel = selections && typeof selections === "object" ? selections : {};
  for (const key of Object.keys(sel)) {
    if (!fields.has(key)) throw new ShopPriceError(`Unknown option '${key}'.`);
  }
  let customAdditions = 0;
  const items: { field: string; choice: string; priceAdd: number }[] = [];
  const clean: Record<string, string> = {};
  for (const [name, f] of fields) {
    const raw = sel[name];
    const value = raw === undefined || raw === null ? "" : String(raw).trim();
    if (!value) {
      if (f.required !== false) throw new ShopPriceError(`Choose an option for '${name}'.`);
      continue;
    }
    const opt = (f.options || []).find((o) => o?.value === value);
    if (!opt) throw new ShopPriceError(`'${value}' is not an option for '${name}'.`);
    const add = opt.priceModifierType === "Add" ? Number(opt.priceModifierValue || 0) : 0;
    if (!Number.isFinite(add) || add < 0) throw new ShopPriceError(`Option '${name}: ${value}' has an invalid price.`, 409);
    customAdditions += add;
    clean[name] = value;
    items.push({ field: name, choice: value, priceAdd: add });
  }
  const unitPrice = basePrice + customAdditions;
  const total = Math.round(unitPrice * quantity);
  return { basePrice, customAdditions, unitPrice, quantity, total, items, selections: clean };
}

/** Products switched off by older flags (archived / out of stock / disabled) take no orders at all. */
export function isProductUnavailable(m: any): boolean {
  return m?.available === false || m?.inStock === false || m?.isArchived === true || m?.status === "Disabled";
}

/** Who placed an order, for display: admin-created orders carry `isManual` / `orderSource`. */
export function orderSource(o: { isManual?: boolean; orderSource?: string }): "admin" | "player" {
  return o.orderSource === "admin" || o.isManual === true ? "admin" : "player";
}

/** Firestore Timestamp | {seconds} | ISO string | Date → epoch ms (0 when unknown). */
export function toMillis(v: any): number {
  if (!v) return 0;
  if (typeof v.toMillis === "function") return v.toMillis();
  if (typeof v.seconds === "number") return v.seconds * 1000;
  if (typeof v._seconds === "number") return v._seconds * 1000;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : 0;
}

/**
 * Payment-in-progress check (F-04). A My Dues checkout creates a razorpayIntents document
 * { type: "finance_dues", playerId, status: "pending", createdAt, items: [{ type: "merch", merchId: <order id> }] }.
 * Intents never expire on their own, so "in progress" = still pending AND started recently.
 * If an admin settles, deletes or re-prices the order meanwhile, the captured payment can no
 * longer be applied by the webhook (it is recorded for Finance reconciliation and refund).
 */
export const PENDING_PAYMENT_WINDOW_MS = 30 * 60 * 1000;

export function pendingPaymentForOrder(
  intents: { id: string; data: any }[],
  orderId: string,
  nowMs: number,
): { intentId: string; startedAtMs: number } | null {
  let best: { intentId: string; startedAtMs: number } | null = null;
  for (const { id, data } of intents) {
    if (!data || data.status !== "pending") continue;
    const items = Array.isArray(data.items) ? data.items : [];
    if (!items.some((i: any) => i?.type === "merch" && i?.merchId === orderId)) continue;
    const startedAtMs = toMillis(data.createdAt);
    if (!startedAtMs || nowMs - startedAtMs > PENDING_PAYMENT_WINDOW_MS || startedAtMs > nowMs + 60_000) continue;
    if (!best || startedAtMs > best.startedAtMs) best = { intentId: id, startedAtMs };
  }
  return best;
}
