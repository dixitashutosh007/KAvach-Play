"use client";

/**
 * Shared Club Shop UI pieces (Player Store, My Orders, Admin Order Management).
 * Labels and rules come from lib/shop.ts so every screen says the same thing.
 */
import { useState } from "react";
import { CheckCircle2, Clock, PackageCheck, ShoppingBag, Sparkles, Truck } from "lucide-react";
import type { Merchandise } from "@/lib/types";
import { fulfilmentLabel, type FulfilmentStatus } from "@/lib/shop";

export const inr = (n: number | undefined | null) => `₹${(Number(n) || 0).toLocaleString("en-IN")}`;

export function formatShopDate(ms: number, withTime = false) {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}

export function PaymentPill({ status }: { status?: string }) {
  const s = status || "Unpaid";
  const cls =
    s === "Paid"
      ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/30"
      : s === "Failed"
        ? "bg-red-50 text-red-700 border-red-200 dark:bg-red-500/10 dark:text-red-400 dark:border-red-500/30"
        : "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/30";
  return (
    <span data-testid="payment-pill" className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-bold whitespace-nowrap ${cls}`}>
      {s === "Unpaid" ? "Unpaid" : s}
    </span>
  );
}

const FULFILMENT_ICON: Record<FulfilmentStatus, typeof Clock> = {
  "Order Placed": Clock,
  "Awaiting Min Order Qnty": Clock,
  "Ready to Place Order": Sparkles,
  "Order Received": PackageCheck,
  Fulfilled: CheckCircle2,
};

export function FulfilmentPill({ status }: { status: FulfilmentStatus }) {
  const Icon = FULFILMENT_ICON[status] || Truck;
  const cls =
    status === "Fulfilled"
      ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/30"
      : status === "Order Received" || status === "Ready to Place Order"
        ? "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-500/10 dark:text-blue-400 dark:border-blue-500/30"
        : "bg-surface-hover text-text-secondary border-border";
  return (
    <span data-testid="fulfilment-pill" className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold whitespace-nowrap ${cls}`}>
      <Icon className="h-3 w-3" aria-hidden="true" />
      {fulfilmentLabel(status)}
    </span>
  );
}

/** Product image, or a branded placeholder when the product has none / it fails to load. */
export function ProductImage({ merch, className = "" }: { merch: Pick<Merchandise, "imageUrl" | "name" | "category">; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (merch.imageUrl && failed !== merch.imageUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={merch.imageUrl}
        alt={merch.name}
        loading="lazy"
        data-testid="product-image"
        className={`object-cover bg-surface-hover ${className}`}
        onError={() => setFailed(merch.imageUrl || null)}
      />
    );
  }
  return <ImagePlaceholder merch={merch} className={className} />;
}

function ImagePlaceholder({ merch, className = "" }: { merch: Pick<Merchandise, "name" | "category">; className?: string }) {
  return (
    <div
      data-testid="product-image-placeholder"
      className={`flex flex-col items-center justify-center gap-1 bg-gradient-to-br from-brand-surface to-surface-hover text-scarlet ${className}`}
      aria-label={`${merch.name} (no image)`}
      role="img"
    >
      <ShoppingBag className="h-8 w-8 opacity-70" aria-hidden="true" />
      <span className="text-[10px] font-bold uppercase tracking-widest text-text-muted">{merch.category}</span>
    </div>
  );
}

/** Does this product print a name and number (jersey-style)? */
export const needsPrintDetails = (m: Pick<Merchandise, "category" | "requirePlayerDetails">) =>
  m.category === "Jersey" || m.requirePlayerDetails === true;

/**
 * Option picker for one product: custom fields (with price add-ons), legacy sizes/specs, and
 * jersey print details. Pure controlled component; validation and pricing live in lib/shop.ts.
 */
export function ProductOptions({
  merch,
  selections,
  onSelections,
  size,
  onSize,
  spec,
  onSpec,
  jerseyName,
  onJerseyName,
  jerseyNumber,
  onJerseyNumber,
}: {
  merch: Merchandise;
  selections: Record<string, string>;
  onSelections: (s: Record<string, string>) => void;
  size: string;
  onSize: (v: string) => void;
  spec: string;
  onSpec: (v: string) => void;
  jerseyName: string;
  onJerseyName: (v: string) => void;
  jerseyNumber: string;
  onJerseyNumber: (v: string) => void;
}) {
  const fields = merch.customFields || [];
  return (
    <div className="space-y-4">
      {fields.map((f) => (
        <fieldset key={f.name}>
          <legend className="mb-1.5 text-xs font-bold text-text-secondary">{f.name}</legend>
          <div className="flex flex-wrap gap-2">
            {f.options.map((o) => {
              const active = selections[f.name] === o.value;
              const add = o.priceModifierType === "Add" ? Number(o.priceModifierValue || 0) : 0;
              return (
                <button
                  key={o.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelections({ ...selections, [f.name]: o.value })}
                  className={`min-h-[40px] rounded-xl border px-3 text-sm font-semibold transition cursor-pointer ${
                    active ? "border-scarlet bg-brand-surface text-scarlet" : "border-border bg-surface text-text-primary hover:border-text-muted"
                  }`}
                >
                  {o.value}
                  {add > 0 && <span className="ml-1 text-xs font-bold text-text-secondary">+{inr(add)}</span>}
                </button>
              );
            })}
          </div>
        </fieldset>
      ))}
      {fields.length === 0 && (merch.sizes?.length ?? 0) > 0 && (
        <label className="block">
          <span className="mb-1.5 block text-xs font-bold text-text-secondary">Size</span>
          <select value={size} onChange={(e) => onSize(e.target.value)} className="w-full min-h-[44px] rounded-xl border border-border bg-surface px-3 text-sm text-text-primary">
            {merch.sizes.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      )}
      {fields.length === 0 && (merch.specs?.length ?? 0) > 0 && (
        <label className="block">
          <span className="mb-1.5 block text-xs font-bold text-text-secondary">Specification</span>
          <select value={spec} onChange={(e) => onSpec(e.target.value)} className="w-full min-h-[44px] rounded-xl border border-border bg-surface px-3 text-sm text-text-primary">
            {merch.specs.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      )}
      {needsPrintDetails(merch) && (
        <div className="grid grid-cols-[1fr_96px] gap-3">
          <label className="block">
            <span className="mb-1.5 block text-xs font-bold text-text-secondary">Name to print</span>
            <input
              value={jerseyName}
              onChange={(e) => onJerseyName(e.target.value.toUpperCase().slice(0, 30))}
              className="w-full min-h-[44px] rounded-xl border border-border bg-surface px-3 text-sm font-bold uppercase text-text-primary"
              placeholder="NAME"
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-bold text-text-secondary">Number</span>
            <input
              value={jerseyNumber}
              onChange={(e) => onJerseyNumber(e.target.value.replace(/[^0-9]/g, "").slice(0, 3))}
              inputMode="numeric"
              className="w-full min-h-[44px] rounded-xl border border-border bg-surface px-3 text-sm font-bold text-text-primary"
              placeholder="07"
            />
          </label>
        </div>
      )}
    </div>
  );
}

/** Client-side checks that mirror the server's (the server is still authoritative). */
export function validatePrintDetails(merch: Merchandise, jerseyName: string, jerseyNumber: string): string | null {
  if (!needsPrintDetails(merch)) return null;
  if (!jerseyName.trim()) return "Enter the name to print.";
  if (!jerseyNumber.trim()) return "Enter the jersey number.";
  if (jerseyNumber.trim() === "10") return "Jersey number 10 is reserved. Choose another number.";
  return null;
}

/** Initial option values: first option, or the player's saved chest/waist size when it matches. */
export function defaultSelections(merch: Merchandise, saved: { chestSize?: string; waistSize?: string }) {
  const out: Record<string, string> = {};
  for (const f of merch.customFields || []) {
    const n = f.name.toLowerCase();
    const pref = n.includes("chest") || n === "size" ? saved.chestSize : n.includes("waist") ? saved.waistSize : undefined;
    out[f.name] = (pref && f.options.find((o) => o.value === pref)?.value) || f.options[0]?.value || "";
  }
  return out;
}

/** A display size: the legacy size, else a chest/size option. */
export function displaySize(o: { size?: string; customSelections?: Record<string, string> }) {
  return (
    o.size ||
    Object.entries(o.customSelections || {}).find(([k]) => {
      const kl = k.toLowerCase();
      return kl.includes("chest") || kl === "size";
    })?.[1] ||
    ""
  );
}
