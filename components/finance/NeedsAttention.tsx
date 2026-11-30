"use client";

/**
 * Finance → Needs attention: online payments Razorpay captured but the webhook could not apply
 * automatically (already paid in cash, amount changed, order deleted, unmatched, …). The money is
 * with the club; nothing changed in the player's dues. Finance / Super Admin decide what happened
 * and record it here (GET/POST /api/finance/webhook-reconciliation). Refunds themselves are made
 * in the Razorpay dashboard; this screen records the outcome. Nothing here moves money.
 */
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { authedFetch } from "@/lib/authed-fetch";
import { useToast } from "@/components/ui/Toast";

type Item = {
  id: string;
  status: "open" | "resolved";
  reason: string;
  paymentId: string | null;
  orderId: string | null;
  intentId: string | null;
  amountPaise: number | null;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  playerName?: string | null;
  intentType?: string | null;
  resolution?: string | null;
  resolutionNote?: string | null;
  resolvedBy?: string | null;
  resolvedAt?: string | null;
};

/** Plain-language reasons (lib/webhook-dead-letter.ts DeadLetterReason). */
const REASONS: Record<string, string> = {
  OBLIGATION_SETTLED: "Already paid (e.g. cash was recorded while the player paid online, or they paid twice)",
  RENEWAL_ALREADY_SETTLED: "Studio renewal was already recorded",
  OBLIGATION_NOT_DUE: "Nothing was due any more (waived, not playing or cancelled)",
  OBLIGATION_CHANGED: "The amount changed after the player started paying",
  OBLIGATION_MISSING: "The item no longer exists (deleted after checkout started)",
  OBLIGATION_CONFLICT: "The item belongs to a different player",
  OBLIGATION_UNCLASSIFIABLE: "The item was in an unexpected state",
  LATE_FEE_ALREADY_RECORDED: "The late fee was already recorded",
  RENEWAL_BASIS_CHANGED: "The membership changed after checkout started",
  RENEWAL_LEGACY_SUPERSEDED: "An older Studio checkout was superseded",
  PAYMENT_IDENTITY_CONFLICT: "Payment details didn't match the checkout",
  NO_INTENT_ID: "Payment not linked to any checkout",
  MALFORMED_EVENT: "Unreadable payment event",
  INTENT_NOT_FOUND: "Checkout not found",
  CONFLICTING_PAYMENT: "A second, different payment for a checkout that was already paid",
  MERGE_CHAIN_INVALID: "Player merge problem",
  MERCH_ORDER_EXISTS: "Shop order already exists",
};
const FOR_LABEL: Record<string, string> = { match: "Match fee", finance_dues: "My Dues", subscription: "Studio", merch_order: "Shop" };

const RESOLUTIONS = [
  ["refund_initiated", "Refunded in Razorpay"],
  ["linked_to_obligation", "Applied to the right due by hand"],
  ["duplicate_no_action", "Already accounted for (no action)"],
  ["test_or_invalid_event", "Test / not a real payment"],
  ["other", "Other (note required)"],
] as const;

const inr = (paise: number | null) => (paise == null ? "—" : `₹${(paise / 100).toLocaleString("en-IN")}`);
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");

function apiFetch(url: string, init?: RequestInit) {
  const synthetic = process.env.NODE_ENV !== "production" && typeof window !== "undefined" && (window as any).__KAVACH_TEST_USER__ !== undefined;
  return synthetic ? fetch(url, init) : authedFetch(url, init);
}

export function useNeedsAttention(status: "open" | "resolved" = "open") {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError("");
    try {
      const res = await apiFetch(`/api/finance/webhook-reconciliation?status=${status}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "Could not load.");
      setItems(json.items || []);
    } catch (e) {
      setItems([]);
      setError(e instanceof Error ? e.message : "Could not load.");
    }
  }, [status]);
  useEffect(() => {
    void load();
  }, [load]);
  return { items, error, reload: load };
}

/** One-line banner for Finance Overview; renders nothing when there is nothing open. */
export function NeedsAttentionBanner({ onOpen }: { onOpen: () => void }) {
  const { items } = useNeedsAttention("open");
  if (!items || items.length === 0) return null;
  const total = items.reduce((s, i) => s + (i.amountPaise || 0), 0);
  return (
    <button
      type="button"
      data-testid="needs-attention-banner"
      onClick={onOpen}
      className="w-full flex items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-left cursor-pointer hover:bg-amber-100"
    >
      <AlertTriangle className="h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
      <span className="text-sm text-amber-900">
        <strong>{items.length} online payment{items.length === 1 ? "" : "s"} ({inr(total)}) need attention</strong> — received but not applied to any due.
      </span>
    </button>
  );
}

export function NeedsAttention() {
  const { toast } = useToast();
  const [view, setView] = useState<"open" | "resolved">("open");
  const { items, error, reload } = useNeedsAttention(view);
  const [resolving, setResolving] = useState<string | null>(null);
  const [resolution, setResolution] = useState<(typeof RESOLUTIONS)[number][0]>("refund_initiated");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async (id: string) => {
    if (resolution === "other" && !note.trim()) return toast("Add a note for 'Other'.", "error");
    setSaving(true);
    try {
      const res = await apiFetch("/api/finance/webhook-reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, resolution, ...(note.trim() ? { note: note.trim() } : {}) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "Could not save.");
      toast("Recorded as resolved.", "success");
      setResolving(null);
      setNote("");
      await reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not save.", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-3" data-testid="needs-attention">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-lg font-black text-text-primary">Needs attention</h2>
          <p className="text-xs text-text-secondary max-w-xl">
            Online payments Razorpay received that couldn&apos;t be applied automatically. The player&apos;s dues didn&apos;t change. Decide what happened (refund in the Razorpay dashboard, or apply by hand) and record it here.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl border border-border bg-surface p-1" role="tablist">
            {(["open", "resolved"] as const).map((v) => (
              <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)} className={`min-h-[36px] rounded-lg px-3 text-xs font-bold cursor-pointer ${view === v ? "bg-accent text-text-accent" : "text-text-secondary"}`}>
                {v === "open" ? "Open" : "Resolved"}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => void reload()} aria-label="Refresh" className="flex h-9 w-9 items-center justify-center rounded-lg border border-border cursor-pointer">
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {items === null ? (
        <div className="flex items-center gap-2 py-8 text-sm text-text-secondary"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
      ) : error ? (
        <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border bg-surface py-10 text-center">
          <CheckCircle2 className="h-6 w-6 text-emerald-600" aria-hidden="true" />
          <p className="text-sm text-text-secondary">{view === "open" ? "Nothing needs attention. Every online payment was applied." : "No resolved items yet."}</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {items.map((i) => (
            <li key={i.id} data-testid="needs-attention-item" className="rounded-2xl border border-border bg-surface p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-bold text-text-primary">
                    {i.playerName || "Unknown player"} · <span className="font-mono">{inr(i.amountPaise)}</span>
                    {i.intentType && <span className="ml-2 text-xs font-semibold text-text-secondary">{FOR_LABEL[i.intentType] || i.intentType}</span>}
                  </p>
                  <p className="text-sm text-text-secondary">{REASONS[i.reason] || i.reason}</p>
                  <p className="mt-1 text-[11px] text-text-muted">
                    {when(i.lastSeenAt)} · Razorpay payment <span className="font-mono">{i.paymentId || "—"}</span>
                  </p>
                  {i.status === "resolved" && (
                    <p className="mt-1 text-xs text-emerald-700">
                      {RESOLUTIONS.find((r) => r[0] === i.resolution)?.[1] || i.resolution} · {i.resolvedBy || ""} · {when(i.resolvedAt)}
                      {i.resolutionNote ? ` — ${i.resolutionNote}` : ""}
                    </p>
                  )}
                </div>
                {i.status === "open" && resolving !== i.id && (
                  <button type="button" data-testid="needs-attention-resolve" onClick={() => { setResolving(i.id); setResolution("refund_initiated"); setNote(""); }} className="min-h-[40px] rounded-xl bg-accent px-4 text-sm font-bold text-text-accent cursor-pointer">
                    Resolve
                  </button>
                )}
              </div>
              {resolving === i.id && (
                <div className="mt-3 space-y-2 rounded-xl border border-border p-3">
                  <label className="block text-xs font-bold text-text-secondary">
                    What happened?
                    <select value={resolution} onChange={(e) => setResolution(e.target.value as any)} className="mt-1 h-10 w-full rounded-lg border border-border bg-surface px-2 text-sm text-text-primary">
                      {RESOLUTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                  </label>
                  <textarea value={note} onChange={(e) => setNote(e.target.value.slice(0, 500))} rows={2} placeholder={resolution === "other" ? "Note (required)" : "Note (optional), e.g. Razorpay refund ID"} className="w-full rounded-lg border border-border bg-surface px-2 py-1.5 text-sm" />
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setResolving(null)} className="min-h-[40px] rounded-xl border border-border px-3 text-sm font-bold cursor-pointer">Cancel</button>
                    <button type="button" data-testid="needs-attention-save" disabled={saving} onClick={() => void save(i.id)} className="min-h-[40px] rounded-xl bg-accent px-4 text-sm font-bold text-text-accent cursor-pointer disabled:opacity-50">
                      {saving ? "Saving…" : "Mark resolved"}
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
