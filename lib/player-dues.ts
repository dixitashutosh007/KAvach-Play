import { isMatchBillable } from "./matchBillable.ts";
import { classifyMatchPayment } from "./match-finance.ts";
import type { Match, MatchPayment, MerchOrder, OtherFee, Player } from "./types.ts";

export interface BillableMatchPaymentItem {
  payment: MatchPayment;
  match: Match;
  fee: number;
}

export interface PlayerDuesSummary {
  totalDue: number;
  dueCount: number;
  hasDues: boolean;
  matchDue: number;
  otherFeeDue: number;
  /** Unpaid Club Shop orders (merchOrders is the source of truth; no otherFees copy). */
  shopDue: number;
  billableMatchPayments: BillableMatchPaymentItem[];
  unpaidOtherFees: OtherFee[];
  unpaidShopOrders: MerchOrder[];
}

/**
 * Shared, deterministic dues calculation for club members.
 *
 * Rules:
 * 1. Only considers players in `myPlayers` (verified links).
 * 2. Filters match payments to status === "Unpaid".
 * 3. Consistently EXCLUDES abandoned matches (`match.result === "Abandoned"`),
 *    as abandoned matches create no match-fee obligation (Option A policy).
 * 4. Respects `payment.feeOverride` if defined; otherwise uses `match.fee`.
 * 5. Sums unpaid other fees (`status === "Unpaid"`).
 * 6. `hasDues` and `dueCount` consistently derive from billable obligations.
 * 7. Adds unpaid Club Shop orders (`paymentStatus === "Unpaid"`, price > 0) once per order id,
 *    the same set Finance → My Dues lists. Optional: callers that pass no orders are unchanged.
 */
export function calculatePlayerDues(
  myPlayers: Player[] | undefined | null,
  payments: MatchPayment[] | undefined | null,
  matches: Match[] | undefined | null,
  otherFees: OtherFee[] | undefined | null,
  merchOrders?: MerchOrder[] | undefined | null,
): PlayerDuesSummary {
  const emptySummary: PlayerDuesSummary = {
    totalDue: 0,
    dueCount: 0,
    hasDues: false,
    matchDue: 0,
    otherFeeDue: 0,
    shopDue: 0,
    billableMatchPayments: [],
    unpaidOtherFees: [],
    unpaidShopOrders: [],
  };

  if (!myPlayers || myPlayers.length === 0) {
    return emptySummary;
  }

  const myPlayerIds = new Set(myPlayers.map((p) => p.id));

  // 1. Unpaid or under-collected match payments for my players (canonical classification)
  const candidatePayments = (payments || []).filter(
    (p) =>
      myPlayerIds.has(p.playerId) &&
      (p.status === "Unpaid" || (p.status === "Paid" && p.feeCollectedAmount !== undefined)),
  );

  const billableMatchPayments: BillableMatchPaymentItem[] = [];
  for (const payment of candidatePayments) {
    const match = (matches || []).find((m) => m.id === payment.matchId);
    // Consistently exclude non-billable matches (Abandoned matches, zero fee budget)
    if (match && isMatchBillable(match)) {
      const cls = classifyMatchPayment(payment, match.fee || 0);
      if (cls.outstanding > 0) {
        billableMatchPayments.push({ payment, match, fee: cls.outstanding });
      }
    }
  }

  const matchDue = billableMatchPayments.reduce((sum, item) => sum + item.fee, 0);

  // 2. Unpaid other fees for my players
  const unpaidOther = (otherFees || []).filter(
    (f) => myPlayerIds.has(f.playerId) && f.status === "Unpaid",
  );
  const otherFeeDue = unpaidOther.reduce((sum, f) => sum + (f.amount || 0), 0);

  // 3. Unpaid Club Shop orders for my players, each order counted once.
  const seenShop = new Set<string>();
  const unpaidShopOrders = (merchOrders || []).filter((o) => {
    if (!o || !myPlayerIds.has(o.playerId) || o.paymentStatus !== "Unpaid" || !(Number(o.price) > 0)) return false;
    if (seenShop.has(o.id)) return false;
    seenShop.add(o.id);
    return true;
  });
  const shopDue = unpaidShopOrders.reduce((sum, o) => sum + Number(o.price), 0);

  const totalDue = matchDue + otherFeeDue + shopDue;
  const dueCount = billableMatchPayments.length + unpaidOther.length + unpaidShopOrders.length;
  const hasDues = dueCount > 0 && totalDue > 0;

  return {
    totalDue,
    dueCount,
    hasDues,
    matchDue,
    otherFeeDue,
    shopDue,
    billableMatchPayments,
    unpaidOtherFees: unpaidOther,
    unpaidShopOrders,
  };
}
