/**
 * Online payment confirmation for player checkouts (My Dues, a match's Pay button, Studio).
 *
 * The Razorpay webhook is the only writer of paid state. After Razorpay reports success the
 * browser must NOT mark anything Paid itself (the Firestore rules refuse it, which used to show
 * players "Payment successful but status update failed"). Instead it waits, with
 * waitForServerOrder (lib/merch-order-confirmation.ts), until documents the player can already
 * read show the webhook's result. A timeout means "still confirming", never "failed".
 */
import type { ServerOrderReadResult } from "./merch-order-confirmation.ts";

/** Reads one Firestore document by path; resolves null when it doesn't exist. */
export type DocReader = (path: string) => Promise<Record<string, any> | null>;

export type PayableItem =
  | { kind: "match"; matchId: string; paymentId: string }
  | { kind: "other"; playerId: string; feeId: string }
  | { kind: "merch"; orderId: string }
  /** Created and settled by the webhook itself; nothing to read beforehand. */
  | { kind: "lateFee" };

export function payableItemPath(item: PayableItem): string | null {
  switch (item.kind) {
    case "match":
      return `matches/${item.matchId}/payments/${item.paymentId}`;
    case "other":
      return `players/${item.playerId}/otherFees/${item.feeId}`;
    case "merch":
      return `merchOrders/${item.orderId}`;
    default:
      return null;
  }
}

export function isItemSettled(item: PayableItem, data: Record<string, any> | null): boolean {
  if (item.kind === "lateFee") return true;
  if (!data) return false;
  return item.kind === "merch" ? data.paymentStatus === "Paid" : data.status === "Paid";
}

/** "found" once every item reads as Paid (a read error counts as not yet). */
export function makeItemsPaidReader(read: DocReader, items: PayableItem[]): () => Promise<ServerOrderReadResult> {
  return async () => {
    for (const item of items) {
      const path = payableItemPath(item);
      if (!path) continue;
      let data: Record<string, any> | null = null;
      try {
        data = await read(path);
      } catch {
        return "absent";
      }
      if (!isItemSettled(item, data)) return "absent";
    }
    return "found";
  };
}

/**
 * Studio renewal: the webhook extends `studioExpiryDate` on the player and/or the account.
 * Confirmed once the date read from `path` differs from the one captured before checkout.
 */
export function makeStudioRenewalReader(read: DocReader, path: string, expiryBefore: string | null | undefined): () => Promise<ServerOrderReadResult> {
  return async () => {
    try {
      const data = await read(path);
      const now = data?.studioExpiryDate ?? data?.studioEndDate ?? null;
      return now && now !== (expiryBefore ?? null) ? "found" : "absent";
    } catch {
      return "absent";
    }
  };
}

export const PAYMENT_PENDING_MESSAGE =
  "Payment received. It's being confirmed and will show here in a minute; no need to pay again.";
