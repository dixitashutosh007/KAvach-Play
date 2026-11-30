"use client";

/**
 * Settle or reverse an other fee (custom fee, No Show, late fee) — replaces the old one-click
 * Paid/Unpaid toggles. Everything goes through the server-audited /api/finance/other-fees:
 *  - Unpaid  → "Record payment": choose Cash / UPI / Bank (+ optional reference), then confirm.
 *  - Paid by hand → "Reverse": needs a reason; the fee is owed again.
 *  - Paid online → shown as "Paid online"; never reversed here (refunds go through Razorpay).
 */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import type { OtherFee } from "@/lib/types";
import { useToast } from "@/components/ui/Toast";
import { useConfirm } from "@/components/ui/ConfirmDialog";

type Store = { updateOtherFeeStatus: (playerId: string, feeId: string, status: OtherFee["status"], m?: "manual" | "razorpay", opts?: { method?: string; reference?: string; reason?: string }) => Promise<void> };

const METHODS = [
  ["cash", "Cash"],
  ["upi", "UPI"],
  ["bank", "Bank"],
] as const;

export const isPaidOnline = (f: any) => Boolean(f?.razorpayPaymentId || f?.gatewayPaymentId || f?.paymentMethod === "razorpay");

export function OtherFeePaymentControls({ store, fee, playerName }: { store: Store; fee: OtherFee & Record<string, any>; playerName: string }) {
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<(typeof METHODS)[number][0]>("cash");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok, "success");
      setOpen(false);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update the fee.", "error");
    } finally {
      setBusy(false);
    }
  };

  if (fee.status === "Paid") {
    if (isPaidOnline(fee)) {
      return <span data-testid="fee-paid-online" className="text-[10px] font-bold text-emerald-700 whitespace-nowrap">Paid online</span>;
    }
    return (
      <button
        type="button"
        data-testid="fee-reverse"
        disabled={busy}
        onClick={async () => {
          const reason = window.prompt(`Reverse the payment for "${fee.title}" (${playerName})? It becomes owed again. Give a reason:`);
          if (reason && reason.trim()) await run(() => store.updateOtherFeeStatus(fee.playerId, fee.id, "Unpaid", undefined, { reason: reason.trim() }), "Payment reversed; the fee is owed again.");
        }}
        className="min-h-[32px] text-[10px] font-bold uppercase tracking-wider px-2 rounded-lg border border-border text-text-secondary hover:text-text-primary whitespace-nowrap cursor-pointer disabled:opacity-50"
      >
        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : "Reverse"}
      </button>
    );
  }
  if (fee.status !== "Unpaid") return null;

  return (
    <div className="relative">
      <button
        type="button"
        data-testid="fee-record-payment"
        onClick={() => setOpen((o) => !o)}
        className="min-h-[32px] text-[10px] font-bold uppercase tracking-wider px-2 rounded-lg bg-accent/15 text-accent hover:bg-accent/25 whitespace-nowrap cursor-pointer"
      >
        Record payment
      </button>
      {open && (
        <div data-testid="fee-record-payment-panel" className="absolute right-0 z-30 mt-1 w-60 space-y-2 rounded-xl border border-border bg-surface p-3 shadow-xl">
          <p className="text-xs font-bold text-text-primary">
            ₹{fee.amount} · {fee.title}
          </p>
          <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label="Paid by">
            {METHODS.map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={method === k}
                onClick={() => setMethod(k)}
                className={`min-h-[36px] rounded-lg border text-xs font-bold cursor-pointer ${method === k ? "border-accent bg-accent/10 text-accent" : "border-border text-text-secondary"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {method !== "cash" && (
            <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Reference / UTR (optional)" className="h-9 w-full rounded-lg border border-border bg-surface px-2 text-xs" />
          )}
          <div className="flex gap-2">
            <button type="button" onClick={() => setOpen(false)} className="flex-1 min-h-[36px] rounded-lg border border-border text-xs font-bold cursor-pointer">
              Cancel
            </button>
            <button
              type="button"
              data-testid="fee-record-payment-confirm"
              disabled={busy}
              onClick={async () => {
                if (await confirm({ title: "Record payment?", message: `₹${fee.amount} for "${fee.title}" from ${playerName}, paid by ${METHODS.find((m) => m[0] === method)?.[1]}. You'll be recorded as the collector.`, confirmLabel: "Record" }))
                  await run(() => store.updateOtherFeeStatus(fee.playerId, fee.id, "Paid", "manual", { method, reference: reference.trim() || undefined }), "Payment recorded.");
              }}
              className="flex-1 min-h-[36px] rounded-lg bg-accent text-text-accent text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {busy ? "Saving…" : "Record"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
