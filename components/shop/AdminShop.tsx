"use client";

/**
 * Admin Shop (Club → Club Shop, Club Admin / Super Admin): one Order Management workspace,
 * product management, and ordering on behalf of another player.
 *
 * - No personal shopping and no "My Orders" here: admins buy in the Player persona.
 * - Every order change goes through the server-audited /api/admin/shop/orders
 *   (store.shopOrderAction); manual orders through /api/shop/orders (store.addMerchOrder).
 * - Payment and fulfilment are separate controls; an order can be delivered and unpaid.
 * - No WhatsApp report generation.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Eye,
  EyeOff,
  ImagePlus,
  IndianRupee,
  Loader2,
  Package,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import type { useStore } from "@/hooks/useStore";
import { useAuth } from "@/components/AuthProvider";
import { useToast } from "@/components/ui/Toast";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { authedFetch } from "@/lib/authed-fetch";
import type { Merchandise, MerchCustomField, MerchOrder } from "@/lib/types";
import {
  FULFILMENT_STATUSES,
  ShopPriceError,
  displayFulfilmentStatus,
  fulfilmentLabel,
  moqProgress,
  orderQuantity,
  orderSource,
  priceMerchSelection,
  toMillis,
  type FulfilmentStatus,
} from "@/lib/shop";
import {
  FulfilmentPill,
  PaymentPill,
  ProductImage,
  ProductOptions,
  defaultSelections,
  displaySize,
  formatShopDate,
  inr,
  needsPrintDetails,
  validatePrintDetails,
} from "./shop-ui";

type Store = ReturnType<typeof useStore>;
export type AdminShopView = "orders" | "products" | "new-order";

const CATEGORIES: Merchandise["category"][] = ["Jersey", "Pant", "Jacket", "Sweater", "Cap", "Cricket Gears", "Stickers", "Others"];

export function AdminShop({ store, initialView = "orders" }: { store: Store; initialView?: AdminShopView }) {
  const [tab, setTab] = useState<"orders" | "products">(initialView === "products" ? "products" : "orders");
  const [newOrderOpen, setNewOrderOpen] = useState(initialView === "new-order");

  return (
    <div className="space-y-4" data-testid="admin-shop">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="Shop management" className="inline-flex rounded-2xl border border-border bg-surface p-1">
          {(
            [
              ["orders", "Orders", ClipboardList],
              ["products", "Products", Package],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              data-testid={`admin-shop-tab-${id}`}
              onClick={() => setTab(id)}
              className={`flex min-h-[40px] items-center gap-2 rounded-xl px-4 text-sm font-bold transition cursor-pointer ${tab === id ? "bg-scarlet text-white" : "text-text-secondary hover:text-text-primary"}`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          data-testid="admin-shop-new-order"
          onClick={() => setNewOrderOpen(true)}
          className="flex min-h-[44px] items-center gap-2 rounded-xl border border-scarlet/40 bg-brand-surface px-4 text-sm font-bold text-scarlet transition hover:bg-scarlet hover:text-white cursor-pointer"
        >
          <UserPlus className="h-4 w-4" aria-hidden="true" />
          Order for a player
        </button>
      </div>

      {tab === "orders" ? <OrdersWorkspace store={store} /> : <ProductsManager store={store} />}
      {newOrderOpen && <ManualOrderDialog store={store} onClose={() => setNewOrderOpen(false)} />}
    </div>
  );
}

/* ───────────────────────────── Orders workspace ───────────────────────────── */

type Filters = { q: string; product: string; payment: string; fulfilment: string; source: string; from: string; to: string };
const EMPTY_FILTERS: Filters = { q: "", product: "", payment: "", fulfilment: "", source: "", from: "", to: "" };

function OrdersWorkspace({ store }: { store: Store }) {
  const { toast } = useToast();
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = useState<FulfilmentStatus | "">("");
  const [bulkBusy, setBulkBusy] = useState(false);
  // Render one layout (table ≥ md, cards below) so an expanded order exists once in the DOM.
  const [wide, setWide] = useState(() => typeof window === "undefined" || window.matchMedia("(min-width: 768px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const products = store.merchandises || [];
  const merchById = useMemo(() => new Map(products.map((m) => [m.id, m])), [products]);
  const allOrders = store.merchOrders || [];
  const reachedByMerch = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const m of products) map.set(m.id, moqProgress(m, allOrders.filter((o) => o.merchId === m.id)).reached);
    return map;
  }, [products, allOrders]);
  const statusOf = (o: MerchOrder) => displayFulfilmentStatus(o, reachedByMerch.get(o.merchId) === true);

  const rows = useMemo(() => {
    const q = filters.q.trim().toLowerCase();
    const from = filters.from ? new Date(`${filters.from}T00:00:00`).getTime() : 0;
    const to = filters.to ? new Date(`${filters.to}T23:59:59.999`).getTime() : 0;
    return allOrders
      .filter((o) => {
        if (filters.product && o.merchId !== filters.product) return false;
        if (filters.payment && (o.paymentStatus || "Unpaid") !== filters.payment) return false;
        if (filters.fulfilment && statusOf(o) !== filters.fulfilment) return false;
        if (filters.source && orderSource(o as any) !== filters.source) return false;
        const t = toMillis(o.createdAt);
        if (from && t < from) return false;
        if (to && t > to) return false;
        if (q) {
          const hay = `${o.playerName} ${o.merchName} ${o.id} ${o.jerseyName || ""} ${o.jerseyNumber || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
    // statusOf depends on reachedByMerch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allOrders, filters, reachedByMerch]);

  const totals = useMemo(() => {
    const unpaid = rows.filter((o) => o.paymentStatus !== "Paid");
    return {
      count: rows.length,
      unpaidAmount: unpaid.reduce((s, o) => s + (Number(o.price) || 0), 0),
      unpaidCount: unpaid.length,
      toOrder: rows.filter((o) => statusOf(o) === "Ready to Place Order").length,
      toDeliver: rows.filter((o) => statusOf(o) === "Order Received").length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const active = Object.entries(filters).filter(([, v]) => v).length;
  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const allVisibleSelected = rows.length > 0 && rows.every((o) => selected.has(o.id));

  const applyBulk = async () => {
    if (!bulkStatus || selected.size === 0) return;
    setBulkBusy(true);
    let ok = 0;
    const failed: string[] = [];
    for (const id of selected) {
      try {
        await store.shopOrderAction("fulfilment", id, { orderStatus: bulkStatus });
        ok += 1;
      } catch (e) {
        failed.push(e instanceof Error ? e.message : id);
      }
    }
    setBulkBusy(false);
    setSelected(new Set());
    setBulkStatus("");
    toast(failed.length ? `${ok} updated, ${failed.length} failed: ${failed[0]}` : `${ok} order${ok === 1 ? "" : "s"} set to ${fulfilmentLabel(bulkStatus)}.`, failed.length ? "error" : "success");
  };

  return (
    <section className="space-y-3" aria-label="Order management" data-testid="order-workspace">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Stat label="Orders" value={String(totals.count)} />
        <Stat label="Unpaid" value={inr(totals.unpaidAmount)} sub={`${totals.unpaidCount} order${totals.unpaidCount === 1 ? "" : "s"}`} tone={totals.unpaidCount ? "warn" : undefined} />
        <Stat label="Ready for vendor" value={String(totals.toOrder)} />
        <Stat label="To deliver" value={String(totals.toDeliver)} />
      </div>

      <div className="space-y-2 rounded-2xl border border-border bg-surface p-3" data-testid="order-filters">
        <div className="flex flex-wrap gap-2">
          <label className="relative min-w-[200px] flex-1">
            <span className="sr-only">Search orders</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" aria-hidden="true" />
            <input
              value={filters.q}
              onChange={(e) => set({ q: e.target.value })}
              placeholder="Search player, product, jersey name or order ID"
              data-testid="order-search"
              className="h-10 w-full rounded-xl border border-border bg-surface pl-9 pr-3 text-sm text-text-primary"
            />
          </label>
          <FilterSelect label="Product" value={filters.product} onChange={(v) => set({ product: v })} options={products.map((m) => [m.id, m.name])} testId="filter-product" />
          <FilterSelect label="Payment" value={filters.payment} onChange={(v) => set({ payment: v })} options={[["Paid", "Paid"], ["Unpaid", "Unpaid"], ["Failed", "Failed"]]} testId="filter-payment" />
          <FilterSelect
            label="Fulfilment"
            value={filters.fulfilment}
            onChange={(v) => set({ fulfilment: v })}
            options={FULFILMENT_STATUSES.map((s) => [s, fulfilmentLabel(s)])}
            testId="filter-fulfilment"
          />
          <FilterSelect label="Source" value={filters.source} onChange={(v) => set({ source: v })} options={[["player", "Player"], ["admin", "Admin manual"]]} testId="filter-source" />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
          <label className="flex items-center gap-1.5">
            From
            <input type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} data-testid="filter-from" className="h-9 rounded-lg border border-border bg-surface px-2 text-text-primary" />
          </label>
          <label className="flex items-center gap-1.5">
            To
            <input type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} data-testid="filter-to" className="h-9 rounded-lg border border-border bg-surface px-2 text-text-primary" />
          </label>
          {active > 0 && (
            <button type="button" onClick={() => setFilters(EMPTY_FILTERS)} className="ml-auto font-bold text-scarlet hover:underline cursor-pointer">
              Clear filters ({active})
            </button>
          )}
        </div>
      </div>

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-scarlet/30 bg-brand-surface px-3 py-2" data-testid="bulk-bar">
          <span className="text-sm font-bold text-text-primary">{selected.size} selected</span>
          <select value={bulkStatus} onChange={(e) => setBulkStatus(e.target.value as FulfilmentStatus)} className="h-9 rounded-lg border border-border bg-surface px-2 text-sm" aria-label="Set fulfilment status">
            <option value="">Set fulfilment…</option>
            {FULFILMENT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {fulfilmentLabel(s)}
              </option>
            ))}
          </select>
          <button type="button" disabled={!bulkStatus || bulkBusy} onClick={applyBulk} className="flex h-9 items-center gap-1.5 rounded-lg bg-scarlet px-3 text-sm font-bold text-white disabled:opacity-50 cursor-pointer">
            {bulkBusy && <Loader2 className="h-4 w-4 animate-spin" />} Apply
          </button>
          <button type="button" onClick={() => setSelected(new Set())} className="ml-auto text-sm font-bold text-text-secondary hover:text-text-primary cursor-pointer">
            Clear
          </button>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-surface px-6 py-12 text-center text-sm text-text-secondary">
          {allOrders.length === 0 ? "No orders yet. Orders from the Store and manual orders appear here." : "No orders match these filters."}
        </div>
      ) : (
        <>
          {/* Desktop table */}
          {wide ? (
          <div className="overflow-hidden rounded-2xl border border-border bg-surface">
            <table className="w-full text-left text-sm" data-testid="orders-table">
              <thead className="border-b border-border bg-surface-hover text-[11px] font-bold uppercase tracking-wider text-text-secondary">
                <tr>
                  <th className="w-10 px-3 py-2.5">
                    <input
                      type="checkbox"
                      aria-label="Select all visible orders"
                      checked={allVisibleSelected}
                      onChange={() => setSelected(allVisibleSelected ? new Set() : new Set(rows.map((o) => o.id)))}
                    />
                  </th>
                  <th className="px-2 py-2.5">Date</th>
                  <th className="px-2 py-2.5">Player</th>
                  <th className="px-2 py-2.5">Product</th>
                  <th className="px-2 py-2.5 text-right">Qty</th>
                  <th className="px-2 py-2.5 text-right">Amount</th>
                  <th className="px-2 py-2.5">Payment</th>
                  <th className="px-2 py-2.5">Fulfilment</th>
                  <th className="px-2 py-2.5">Source</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((o) => {
                  const open = expanded === o.id;
                  return (
                    <Fragment key={o.id}>
                      <tr
                        data-testid="order-row"
                        className={`cursor-pointer transition ${open ? "bg-brand-surface/50" : "hover:bg-surface-hover"}`}
                        onClick={() => setExpanded(open ? null : o.id)}
                      >
                        <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            aria-label={`Select order for ${o.playerName}`}
                            checked={selected.has(o.id)}
                            onChange={() =>
                              setSelected((s) => {
                                const n = new Set(s);
                                if (n.has(o.id)) n.delete(o.id);
                                else n.add(o.id);
                                return n;
                              })
                            }
                          />
                        </td>
                        <td className="whitespace-nowrap px-2 py-2.5 text-text-secondary">{formatShopDate(toMillis(o.createdAt))}</td>
                        <td className="px-2 py-2.5 font-semibold text-text-primary">{o.playerName}</td>
                        <td className="px-2 py-2.5 text-text-primary">
                          {o.merchName}
                          {displaySize(o) && <span className="ml-1 text-xs text-text-muted">· {displaySize(o)}</span>}
                        </td>
                        <td className="px-2 py-2.5 text-right tabular-nums">{orderQuantity(o)}</td>
                        <td className="px-2 py-2.5 text-right font-bold tabular-nums">{inr(o.price)}</td>
                        <td className="px-2 py-2.5">
                          <PaymentPill status={o.paymentStatus} />
                        </td>
                        <td className="px-2 py-2.5">
                          <FulfilmentPill status={statusOf(o)} />
                        </td>
                        <td className="px-2 py-2.5 text-xs text-text-secondary">{orderSource(o as any) === "admin" ? "Admin" : "Player"}</td>
                        <td className="pr-3 text-text-muted">{open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={10} className="bg-brand-surface/30 px-4 py-4">
                            <OrderDetail store={store} order={o} merch={merchById.get(o.merchId)} status={statusOf(o)} onDeleted={() => setExpanded(null)} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          ) : (
          /* Mobile cards */
          <ul className="space-y-2" data-testid="orders-cards">
            {rows.map((o) => {
              const open = expanded === o.id;
              return (
                <li key={o.id} className="overflow-hidden rounded-2xl border border-border bg-surface">
                  <button type="button" onClick={() => setExpanded(open ? null : o.id)} className="flex w-full items-start gap-3 p-3 text-left cursor-pointer" data-testid="order-card">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex justify-between gap-2">
                        <p className="truncate text-sm font-bold text-text-primary">{o.playerName}</p>
                        <p className="shrink-0 text-sm font-black tabular-nums">{inr(o.price)}</p>
                      </div>
                      <p className="truncate text-xs text-text-secondary">
                        {o.merchName} ×{orderQuantity(o)} · {formatShopDate(toMillis(o.createdAt))} · {orderSource(o as any) === "admin" ? "Admin" : "Player"}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        <PaymentPill status={o.paymentStatus} />
                        <FulfilmentPill status={statusOf(o)} />
                      </div>
                    </div>
                    {open ? <ChevronDown className="mt-1 h-4 w-4 text-text-muted" /> : <ChevronRight className="mt-1 h-4 w-4 text-text-muted" />}
                  </button>
                  {open && (
                    <div className="border-t border-border bg-brand-surface/30 p-3">
                      <OrderDetail store={store} order={o} merch={merchById.get(o.merchId)} status={statusOf(o)} onDeleted={() => setExpanded(null)} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          )}
        </>
      )}
    </section>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "warn" }) {
  return (
    <div className="rounded-2xl border border-border bg-surface px-3 py-2.5">
      <p className="text-[11px] font-bold uppercase tracking-wider text-text-secondary">{label}</p>
      <p className={`text-xl font-black tabular-nums ${tone === "warn" ? "text-amber-700 dark:text-amber-400" : "text-text-primary"}`}>{value}</p>
      {sub && <p className="text-[11px] text-text-muted">{sub}</p>}
    </div>
  );
}

function FilterSelect({ label, value, onChange, options, testId }: { label: string; value: string; onChange: (v: string) => void; options: (readonly [string, string])[] | [string, string][]; testId: string }) {
  return (
    <label className="flex-none">
      <span className="sr-only">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid={testId}
        className={`h-10 max-w-[200px] rounded-xl border px-2 text-sm ${value ? "border-scarlet/50 bg-brand-surface font-semibold text-text-primary" : "border-border bg-surface text-text-secondary"}`}
      >
        <option value="">{label}: all</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1 text-sm">
      <dt className="text-text-secondary">{label}</dt>
      <dd className="text-right font-semibold text-text-primary">{children}</dd>
    </div>
  );
}

/** The admin chose not to override a payment in progress: nothing was changed. */
class NotChangedError extends Error {}

/**
 * F-04: run an order action; if the server reports the player is paying for this order online
 * right now (PAYMENT_IN_PROGRESS), explain the risk and only proceed on explicit confirmation.
 */
async function withPaymentInProgressCheck(
  confirm: ReturnType<typeof useConfirm>["confirm"],
  call: (extra: Record<string, unknown>) => Promise<unknown>,
) {
  try {
    return await call({});
  } catch (e: any) {
    if (e?.code !== "PAYMENT_IN_PROGRESS") throw e;
    const ok = await confirm({
      title: "Payment in progress",
      message: `${e.message} Continue anyway?`,
      confirmLabel: "Continue anyway",
      destructive: true,
    });
    if (!ok) throw new NotChangedError("Nothing was changed. Wait for the payment, then check the order again.");
    return await call({ confirmPendingPayment: true });
  }
}

function OrderDetail({ store, order: o, merch, status, onDeleted }: { store: Store; order: MerchOrder; merch?: Merchandise; status: FulfilmentStatus; onDeleted: () => void }) {
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const x = o as MerchOrder & Record<string, any>;
  const breakdown = x.priceBreakdown as { basePrice?: number; customAdditions?: number; unitPrice?: number; quantity?: number; totalPrice?: number; items?: { field: string; choice: string; priceAdd: number }[] } | undefined;
  const paymentHistory: any[] = Array.isArray(x.paymentHistory) ? x.paymentHistory : [];
  const fulfilmentHistory: any[] = Array.isArray(x.fulfilmentHistory) ? x.fulfilmentHistory : [];
  const isCash = x.paymentMethod === "cash" && !x.razorpayPaymentId;
  const canDelete = o.paymentStatus !== "Paid" && !x.razorpayPaymentId && !x.gatewayPaymentId;

  const run = async (key: string, fn: () => Promise<unknown>, success: string) => {
    setBusy(key);
    try {
      await fn();
      toast(success, "success");
      return true;
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update the order.", e instanceof NotChangedError ? "info" : "error");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const askReason = (message: string) => {
    const r = window.prompt(message);
    return r && r.trim() ? r.trim() : null;
  };

  return (
    <div className="grid gap-4 lg:grid-cols-3" data-testid="order-detail">
      <div className="space-y-3">
        <div className="flex gap-3">
          {merch && <ProductImage merch={merch} className="h-16 w-16 shrink-0 rounded-xl" />}
          <div>
            <p className="font-bold text-text-primary">{o.merchName}</p>
            <p className="text-xs text-text-secondary">Order {o.id.slice(0, 8)}</p>
          </div>
        </div>
        <dl className="divide-y divide-border rounded-xl border border-border bg-surface px-3">
          <DetailRow label="Quantity">{orderQuantity(o)}</DetailRow>
          {o.size && <DetailRow label="Size">{o.size}</DetailRow>}
          {o.spec && <DetailRow label="Specification">{o.spec}</DetailRow>}
          {Object.entries(o.customSelections || {}).map(([k, v]) => (
            <DetailRow key={k} label={k}>
              {v}
            </DetailRow>
          ))}
          {o.jerseyName && (
            <DetailRow label="Print">
              {o.jerseyName} #{o.jerseyNumber}
            </DetailRow>
          )}
        </dl>
      </div>

      <div className="space-y-3">
        <p className="text-[11px] font-bold uppercase tracking-wider text-text-secondary">Price &amp; payment</p>
        <dl className="divide-y divide-border rounded-xl border border-border bg-surface px-3">
          {breakdown ? (
            <>
              <DetailRow label="Base price">{inr(breakdown.basePrice)}</DetailRow>
              {(breakdown.items || [])
                .filter((i) => i.priceAdd > 0)
                .map((i) => (
                  <DetailRow key={i.field} label={`${i.field}: ${i.choice}`}>
                    +{inr(i.priceAdd)}
                  </DetailRow>
                ))}
              {(breakdown.quantity || 1) > 1 && <DetailRow label="Unit × quantity">{`${inr(breakdown.unitPrice)} × ${breakdown.quantity}`}</DetailRow>}
            </>
          ) : (
            x.customPriceAdditions > 0 && <DetailRow label="Option add-ons">+{inr(x.customPriceAdditions)}</DetailRow>
          )}
          <DetailRow label="Total">{inr(o.price)}</DetailRow>
          <DetailRow label="Payment">
            <PaymentPill status={o.paymentStatus} />
          </DetailRow>
          {x.paymentMethod && <DetailRow label="Method">{x.paymentMethod === "razorpay" ? "Online (Razorpay)" : x.paymentMethod === "cash" ? "Cash" : x.paymentMethod}</DetailRow>}
          {x.cashCollectedByName && <DetailRow label="Cash collected by">{`${x.cashCollectedByName} · ${formatShopDate(toMillis(x.cashCollectedAt), true)}`}</DetailRow>}
          {(x.razorpayPaymentId || x.gatewayPaymentId) && <DetailRow label="Transaction">{x.razorpayPaymentId || x.gatewayPaymentId}</DetailRow>}
          {o.paymentStatus !== "Paid" && <DetailRow label="Dues">In the player&apos;s My Dues</DetailRow>}
        </dl>
        {paymentHistory.length > 0 && (
          <ol className="space-y-1 text-xs text-text-secondary" aria-label="Payment history">
            {paymentHistory.map((h, i) => (
              <li key={i}>
                {formatShopDate(toMillis(h.at), true)} · {h.status}
                {h.method ? ` (${h.method})` : ""}
                {h.byName ? ` · ${h.byName}` : ""}
                {h.reference ? ` · ${h.reference}` : ""}
                {h.note ? ` — ${h.note}` : ""}
              </li>
            ))}
          </ol>
        )}
        <div className="flex flex-wrap gap-2">
          {o.paymentStatus !== "Paid" && !x.razorpayPaymentId && (
            <button
              type="button"
              data-testid="order-mark-cash"
              disabled={busy !== null}
              onClick={async () => {
                if (await confirm({ title: "Cash collected?", message: `Record ${inr(o.price)} cash from ${o.playerName}, collected by you now. It leaves their dues.`, confirmLabel: "Record cash" }))
                  await run("cash", () => withPaymentInProgressCheck(confirm, (extra) => store.shopOrderAction("markCashPaid", o.id, extra)), "Cash collection recorded.");
              }}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-sm font-bold text-white disabled:opacity-50 cursor-pointer"
            >
              {busy === "cash" ? <Loader2 className="h-4 w-4 animate-spin" /> : <IndianRupee className="h-4 w-4" />} Mark cash collected
            </button>
          )}
          {o.paymentStatus === "Paid" && isCash && (
            <button
              type="button"
              data-testid="order-undo-cash"
              disabled={busy !== null}
              onClick={async () => {
                const reason = askReason("Why reverse this cash collection? The amount goes back to the player's dues.");
                if (reason) await run("undo", () => store.shopOrderAction("markUnpaid", o.id, { reason }), "Cash collection reversed; the order is back in the player's dues.");
              }}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-border px-3 text-sm font-bold text-text-primary disabled:opacity-50 cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" /> Reverse cash
            </button>
          )}
        </div>
      </div>

      <div className="space-y-3">
        <p className="text-[11px] font-bold uppercase tracking-wider text-text-secondary">Fulfilment</p>
        <label className="block">
          <span className="sr-only">Fulfilment status</span>
          <select
            value={status}
            disabled={busy !== null}
            data-testid="order-fulfilment-select"
            onChange={(e) => {
              const next = e.target.value as FulfilmentStatus;
              void run("fulfilment", () => store.shopOrderAction("fulfilment", o.id, { orderStatus: next }), `Status set to ${fulfilmentLabel(next)}.`);
            }}
            className="h-11 w-full rounded-xl border border-border bg-surface px-3 text-sm font-semibold text-text-primary"
          >
            {FULFILMENT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {fulfilmentLabel(s)}
              </option>
            ))}
          </select>
        </label>
        {fulfilmentHistory.length > 0 && (
          <ol className="space-y-1 text-xs text-text-secondary" aria-label="Fulfilment history">
            {fulfilmentHistory.map((h, i) => (
              <li key={i}>
                {formatShopDate(toMillis(h.at), true)} · {fulfilmentLabel(h.to)}
                {h.byName ? ` · ${h.byName}` : ""}
              </li>
            ))}
          </ol>
        )}
        <dl className="divide-y divide-border rounded-xl border border-border bg-surface px-3">
          <DetailRow label="Placed">{formatShopDate(toMillis(o.createdAt), true)}</DetailRow>
          <DetailRow label="Source">{orderSource(x) === "admin" ? "Admin manual order" : "Player"}</DetailRow>
          {x.createdByName && orderSource(x) === "admin" && <DetailRow label="Created by">{x.createdByName}</DetailRow>}
          {o.updatedAt && <DetailRow label="Last updated">{formatShopDate(toMillis(o.updatedAt), true)}</DetailRow>}
          {x.deliveredAt && <DetailRow label="Delivered">{formatShopDate(toMillis(x.deliveredAt), true)}</DetailRow>}
        </dl>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setEditing(true)} data-testid="order-edit" className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-border px-3 text-sm font-bold text-text-primary cursor-pointer">
            <Pencil className="h-4 w-4" /> Edit details
          </button>
          {canDelete && (
            <button
              type="button"
              data-testid="order-delete"
              disabled={busy !== null}
              onClick={async () => {
                const reason = askReason(`Delete ${o.playerName}'s unpaid order for ${o.merchName}? It also leaves their dues. Give a reason:`);
                if (reason && (await run("delete", () => withPaymentInProgressCheck(confirm, (extra) => store.shopOrderAction("delete", o.id, { reason, ...extra })), "Order deleted."))) onDeleted();
              }}
              className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-300 px-3 text-sm font-bold text-red-700 disabled:opacity-50 cursor-pointer"
            >
              <Trash2 className="h-4 w-4" /> Delete
            </button>
          )}
        </div>
      </div>

      {editing && <EditOrderDialog store={store} order={o} merch={merch} onClose={() => setEditing(false)} />}
    </div>
  );
}

function EditOrderDialog({ store, order: o, merch, onClose }: { store: Store; order: MerchOrder; merch?: Merchandise; onClose: () => void }) {
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const [selections, setSelections] = useState<Record<string, string>>({ ...(o.customSelections || {}) });
  const [size, setSize] = useState(o.size || "");
  const [spec, setSpec] = useState(o.spec || "");
  const [jerseyName, setJerseyName] = useState(o.jerseyName || "");
  const [jerseyNumber, setJerseyNumber] = useState(String(o.jerseyNumber || ""));
  const [quantity, setQuantity] = useState(orderQuantity(o));
  const [saving, setSaving] = useState(false);
  const paid = o.paymentStatus === "Paid";

  let preview: number | null = null;
  try {
    preview = merch ? priceMerchSelection(merch, selections, quantity).total : null;
  } catch {
    preview = null;
  }

  const save = async () => {
    setSaving(true);
    try {
      await withPaymentInProgressCheck(confirm, (extra) =>
        store.shopOrderAction("editDetails", o.id, {
          size,
          spec,
          jerseyName: jerseyName.trim(),
          jerseyNumber: jerseyNumber.trim(),
          ...(merch && (merch.customFields?.length ?? 0) > 0 ? { customSelections: selections } : {}),
          ...(quantity !== orderQuantity(o) ? { quantity } : {}),
          ...extra,
        }),
      );
      toast("Order details saved.", "success");
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not save.", e instanceof NotChangedError ? "info" : "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={`Edit order · ${o.playerName}`} onClose={onClose}>
      <div className="space-y-4">
        {merch ? (
          <ProductOptions
            merch={{ ...merch, requirePlayerDetails: merch.requirePlayerDetails || Boolean(o.jerseyName) }}
            selections={selections}
            onSelections={setSelections}
            size={size}
            onSize={setSize}
            spec={spec}
            onSpec={setSpec}
            jerseyName={jerseyName}
            onJerseyName={setJerseyName}
            jerseyNumber={jerseyNumber}
            onJerseyNumber={setJerseyNumber}
          />
        ) : (
          <p className="text-sm text-text-secondary">The product was deleted; only print details can be edited.</p>
        )}
        {!paid && <QuantityField value={quantity} onChange={setQuantity} />}
        {preview !== null && preview !== Number(o.price) && (
          <p className={`rounded-xl p-3 text-sm ${paid ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-800"}`}>
            {paid ? `This would change a paid order's amount (${inr(o.price)} → ${inr(preview)}), which isn't allowed.` : `New amount: ${inr(preview)} (was ${inr(o.price)}). The player's dues update.`}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="min-h-[44px] rounded-xl border border-border px-4 text-sm font-bold cursor-pointer">
            Cancel
          </button>
          <button type="button" onClick={save} disabled={saving} className="flex min-h-[44px] items-center gap-2 rounded-xl bg-scarlet px-4 text-sm font-bold text-white disabled:opacity-50 cursor-pointer">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save
          </button>
        </div>
      </div>
    </Modal>
  );
}

function QuantityField({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-xs font-bold text-text-secondary">Quantity</span>
      <div className="flex items-center rounded-xl border border-border">
        <button type="button" aria-label="Decrease quantity" onClick={() => onChange(Math.max(1, value - 1))} className="h-10 w-10 text-lg font-bold cursor-pointer">
          −
        </button>
        <span className="w-8 text-center font-bold tabular-nums" data-testid="quantity-value">
          {value}
        </span>
        <button type="button" aria-label="Increase quantity" onClick={() => onChange(Math.min(20, value + 1))} className="h-10 w-10 text-lg font-bold cursor-pointer">
          +
        </button>
      </div>
    </div>
  );
}

function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className={`flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-3xl bg-surface shadow-2xl sm:rounded-3xl ${wide ? "sm:max-w-2xl" : "sm:max-w-lg"}`}>
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <h2 className="text-base font-black font-heading text-text-primary">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-surface-hover cursor-pointer">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}

/* ───────────────────────────── Manual order ───────────────────────────── */

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-bold text-text-primary">
        <span className={`flex h-6 w-6 items-center justify-center rounded-full text-xs ${done ? "bg-scarlet text-white" : "bg-surface-hover text-text-secondary"}`}>{n}</span>
        {title}
      </h3>
      {children}
    </section>
  );
}

function ManualOrderDialog({ store, onClose }: { store: Store; onClose: () => void }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const me = store.appUsers.find((u) => u.id === user?.uid);
  const ownPlayerId = me?.playerId || store.players.find((p) => p.authUid === user?.uid)?.id || "";
  const [playerQuery, setPlayerQuery] = useState("");
  const [playerId, setPlayerId] = useState("");
  const [merchId, setMerchId] = useState("");
  const [selections, setSelections] = useState<Record<string, string>>({});
  const [size, setSize] = useState("");
  const [spec, setSpec] = useState("");
  const [jerseyName, setJerseyName] = useState("");
  const [jerseyNumber, setJerseyNumber] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [paymentMode, setPaymentMode] = useState<"cash" | "dues" | "">("");
  const [saving, setSaving] = useState(false);
  const keyRef = useRef(crypto.randomUUID());

  const players = useMemo(
    () => store.players.filter((p) => !p.disabled && p.id !== ownPlayerId).sort((a, b) => a.name.localeCompare(b.name)),
    [store.players, ownPlayerId],
  );
  const matches = playerQuery.trim() ? players.filter((p) => `${p.name} ${p.mobile || ""}`.toLowerCase().includes(playerQuery.trim().toLowerCase())).slice(0, 8) : [];
  const player = players.find((p) => p.id === playerId);
  const products = (store.merchandises || []).slice().sort((a, b) => Number(b.status === "Accepting Orders") - Number(a.status === "Accepting Orders") || a.name.localeCompare(b.name));
  const merch = products.find((m) => m.id === merchId);

  useEffect(() => {
    if (!merch) return;
    setSelections(defaultSelections(merch, { chestSize: player?.chestSize, waistSize: player?.waistSize }));
    setSize(player?.chestSize && merch.sizes?.includes(player.chestSize) ? player.chestSize : merch.sizes?.[0] || "");
    setSpec(merch.specs?.[0] || "");
    setJerseyName((player?.jerseyName || player?.name || "").toUpperCase().slice(0, 30));
    setJerseyNumber(String(player?.jerseyNumber || ""));
    keyRef.current = crypto.randomUUID();
  }, [merchId, playerId]); // eslint-disable-line react-hooks/exhaustive-deps

  let price: ReturnType<typeof priceMerchSelection> | null = null;
  let priceError = "";
  if (merch) {
    try {
      price = priceMerchSelection(merch, selections, quantity);
    } catch (e) {
      priceError = e instanceof ShopPriceError ? e.message : "This product can't be priced.";
    }
  }

  const submit = async () => {
    if (!player || !merch || !price || !paymentMode) return;
    const printError = validatePrintDetails(merch, jerseyName, jerseyNumber);
    if (printError) return toast(printError, "error");
    setSaving(true);
    try {
      await store.addMerchOrder({
        merchId: merch.id,
        playerId: player.id,
        quantity,
        size: size || undefined,
        spec: spec || undefined,
        customSelections: Object.keys(selections).length ? selections : undefined,
        jerseyName: needsPrintDetails(merch) ? jerseyName.trim() : undefined,
        jerseyNumber: needsPrintDetails(merch) ? jerseyNumber.trim() : undefined,
        isManual: true,
        paymentMode,
        idempotencyKey: keyRef.current,
      } as any);
      toast(paymentMode === "cash" ? `Order placed for ${player.name}; cash collection recorded.` : `Order placed for ${player.name} and added to their dues.`, "success");
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not place the order.", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="Order for a player" onClose={onClose} wide>
      <div className="space-y-5" data-testid="manual-order-dialog">
        <Step n={1} title="Player" done={Boolean(player)}>
          {player ? (
            <div className="flex items-center justify-between rounded-xl border border-scarlet/40 bg-brand-surface px-3 py-2">
              <span className="font-bold text-text-primary" data-testid="manual-selected-player">
                {player.name}
              </span>
              <button type="button" onClick={() => setPlayerId("")} className="text-sm font-bold text-scarlet cursor-pointer">
                Change
              </button>
            </div>
          ) : (
            <div className="space-y-1">
              <input
                autoFocus
                value={playerQuery}
                onChange={(e) => setPlayerQuery(e.target.value)}
                placeholder="Search by name or mobile"
                data-testid="manual-player-search"
                className="h-11 w-full rounded-xl border border-border bg-surface px-3 text-sm"
              />
              {matches.length > 0 && (
                <ul className="divide-y divide-border rounded-xl border border-border">
                  {matches.map((p) => (
                    <li key={p.id}>
                      <button type="button" onClick={() => setPlayerId(p.id)} data-testid="manual-player-option" className="w-full px-3 py-2 text-left text-sm hover:bg-surface-hover cursor-pointer">
                        {p.name}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-text-muted">The player is responsible for paying. For your own purchases, use the Shop in your Player view.</p>
            </div>
          )}
        </Step>

        <Step n={2} title="Product" done={Boolean(merch)}>
          <select value={merchId} onChange={(e) => setMerchId(e.target.value)} data-testid="manual-product" className="h-11 w-full rounded-xl border border-border bg-surface px-3 text-sm">
            <option value="">Choose a product…</option>
            {products.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} — {inr(m.basePrice)}
                {m.status !== "Accepting Orders" ? " (closed to players)" : ""}
                {m.isHidden ? " (hidden)" : ""}
              </option>
            ))}
          </select>
        </Step>

        {merch && (
          <Step n={3} title="Options" done={Boolean(price)}>
            <ProductOptions
              merch={merch}
              selections={selections}
              onSelections={setSelections}
              size={size}
              onSize={setSize}
              spec={spec}
              onSpec={setSpec}
              jerseyName={jerseyName}
              onJerseyName={setJerseyName}
              jerseyNumber={jerseyNumber}
              onJerseyNumber={setJerseyNumber}
            />
            <QuantityField value={quantity} onChange={setQuantity} />
          </Step>
        )}

        {merch && (
          <Step n={4} title="Price" done={Boolean(price)}>
            {price ? (
              <dl className="divide-y divide-border rounded-xl border border-border px-3" data-testid="manual-price">
                <DetailRow label="Base price">{inr(price.basePrice)}</DetailRow>
                {price.items
                  .filter((i) => i.priceAdd > 0)
                  .map((i) => (
                    <DetailRow key={i.field} label={`${i.field}: ${i.choice}`}>
                      +{inr(i.priceAdd)}
                    </DetailRow>
                  ))}
                {quantity > 1 && <DetailRow label="Quantity">{`${inr(price.unitPrice)} × ${quantity}`}</DetailRow>}
                <DetailRow label="Total">
                  <span className="text-lg font-black">{inr(price.total)}</span>
                </DetailRow>
              </dl>
            ) : (
              <p className="text-sm font-bold text-red-600">{priceError}</p>
            )}
            <p className="text-xs text-text-muted">Calculated from the product price; the server confirms it.</p>
          </Step>
        )}

        {price && (
          <Step n={5} title="Payment" done={Boolean(paymentMode)}>
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Payment handling">
              {(
                [
                  ["cash", "Cash collected", `Marks the order Paid. Records you as the collector, now.`],
                  ["dues", "Add to player's dues", `Unpaid order in ${player?.name || "the player"}'s My Dues, payable online.`],
                ] as const
              ).map(([id, label, sub]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={paymentMode === id}
                  data-testid={`manual-payment-${id}`}
                  onClick={() => setPaymentMode(id)}
                  className={`rounded-xl border p-3 text-left transition cursor-pointer ${paymentMode === id ? "border-scarlet bg-brand-surface" : "border-border hover:border-text-muted"}`}
                >
                  <p className="text-sm font-bold text-text-primary">{label}</p>
                  <p className="text-xs text-text-secondary">{sub}</p>
                </button>
              ))}
            </div>
          </Step>
        )}

        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <button type="button" onClick={onClose} className="min-h-[44px] rounded-xl border border-border px-4 text-sm font-bold cursor-pointer">
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!player || !price || !paymentMode || saving}
            data-testid="manual-submit"
            className="flex min-h-[44px] items-center gap-2 rounded-xl bg-scarlet px-4 text-sm font-bold text-white disabled:opacity-50 cursor-pointer"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {price ? `Place order · ${inr(price.total)}` : "Place order"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/* ───────────────────────────── Products ───────────────────────────── */

function ProductsManager({ store }: { store: Store }) {
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const [editing, setEditing] = useState<Merchandise | "new" | null>(null);
  const products = (store.merchandises || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const orders = store.merchOrders || [];

  return (
    <section className="space-y-3" aria-label="Products" data-testid="products-manager">
      <div className="flex justify-end">
        <button type="button" onClick={() => setEditing("new")} data-testid="product-add" className="flex min-h-[44px] items-center gap-2 rounded-xl bg-scarlet px-4 text-sm font-bold text-white cursor-pointer">
          <Plus className="h-4 w-4" /> Add product
        </button>
      </div>
      {products.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-surface px-6 py-12 text-center text-sm text-text-secondary">No products yet. Add the first one.</div>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {products.map((m) => {
            const batch = moqProgress(m, orders.filter((o) => o.merchId === m.id));
            const pct = Math.min(100, Math.round((batch.units / batch.moq) * 100));
            return (
              <li key={m.id} data-testid="product-item" className="flex flex-col overflow-hidden rounded-2xl border border-border bg-surface">
                <div className="flex gap-3 p-3">
                  <ProductImage merch={m} className="h-20 w-20 shrink-0 rounded-xl" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-bold text-text-primary">{m.name}</p>
                    <p className="text-xs text-text-secondary">
                      {m.category} · {inr(m.basePrice)}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${m.status === "Accepting Orders" ? "bg-emerald-50 text-emerald-700" : "bg-surface-hover text-text-secondary"}`}>
                        {m.status === "Accepting Orders" ? "Open" : "Closed"}
                      </span>
                      {m.isHidden && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-surface-hover px-2 py-0.5 text-[10px] font-bold text-text-secondary">
                          <EyeOff className="h-3 w-3" /> Hidden
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="space-y-1 px-3 pb-3">
                  <div className="flex justify-between text-xs">
                    <span className="text-text-secondary">Vendor batch</span>
                    <span className="font-bold tabular-nums text-text-primary">
                      {batch.units} / {batch.moq} paid
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-surface-hover" aria-hidden="true">
                    <div className={`h-full rounded-full ${batch.reached ? "bg-emerald-500" : "bg-scarlet"}`} style={{ width: `${pct}%` }} />
                  </div>
                  {m.targetBaselineAt && <p className="text-[11px] text-text-muted">Batch started {m.targetBaselineAt}</p>}
                </div>
                <div className="mt-auto grid grid-cols-3 border-t border-border text-xs font-bold">
                  <button type="button" onClick={() => setEditing(m)} data-testid="product-edit" className="flex min-h-[44px] items-center justify-center gap-1 hover:bg-surface-hover cursor-pointer">
                    <Pencil className="h-3.5 w-3.5" /> Edit
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (await confirm({ title: "Start a new vendor batch?", message: `The batch counter for ${m.name} restarts at 0. Orders are not changed.`, confirmLabel: "Start new batch" })) {
                        await store.updateMerchandise(m.id, { targetBaseline: batch.paidUnits, targetBaselineAt: new Date().toLocaleDateString("en-IN") });
                        toast("New batch started.", "success");
                      }
                    }}
                    className="flex min-h-[44px] items-center justify-center gap-1 border-x border-border hover:bg-surface-hover cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> New batch
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (await confirm({ title: "Delete product?", message: `Delete ${m.name}? Past orders are kept.`, destructive: true }))
                        await store.deleteMerchandise(m.id);
                    }}
                    className="flex min-h-[44px] items-center justify-center gap-1 text-red-700 hover:bg-red-50 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {editing && <ProductEditor store={store} product={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </section>
  );
}

export async function uploadProductImage(file: File, merchId: string): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  form.append("merchId", merchId);
  const res = await authedFetch("/api/admin/shop/product-image", { method: "POST", body: form });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.url) throw new Error(json?.error || "The image could not be uploaded.");
  return String(json.url);
}

function ProductEditor({ store, product, onClose }: { store: Store; product: Merchandise | null; onClose: () => void }) {
  const { toast } = useToast();
  const initialFields = (): MerchCustomField[] => {
    if (!product) return [];
    if (product.customFields?.length) return product.customFields.map((f) => ({ ...f, options: f.options.map((o) => ({ ...o })) }));
    const legacy: MerchCustomField[] = [];
    if (product.sizes?.length) legacy.push({ name: "Size", options: product.sizes.map((v) => ({ value: v, priceModifierType: "None" as const })) });
    if (product.specs?.length) legacy.push({ name: "Specification", options: product.specs.map((v) => ({ value: v, priceModifierType: "None" as const })) });
    return legacy;
  };
  const [name, setName] = useState(product?.name || "");
  const [category, setCategory] = useState<Merchandise["category"]>(product?.category || "Jersey");
  const [description, setDescription] = useState(product?.description || "");
  const [basePrice, setBasePrice] = useState(String(product?.basePrice ?? ""));
  const [moq, setMoq] = useState(String(product?.minOrderQuantity ?? 10));
  const [status, setStatus] = useState<Merchandise["status"]>(product?.status || "Accepting Orders");
  const [isHidden, setIsHidden] = useState(Boolean(product?.isHidden));
  const [requirePlayerDetails, setRequirePlayerDetails] = useState(Boolean(product?.requirePlayerDetails));
  const [fields, setFields] = useState<MerchCustomField[]>(initialFields);
  const [imageUrl, setImageUrl] = useState(product?.imageUrl || "");
  const [uploading, setUploading] = useState(false);
  const [imageError, setImageError] = useState("");
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setImageError("");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return setImageError("Use a JPEG, PNG or WebP image.");
    if (file.size > 5 * 1024 * 1024) return setImageError("Image is larger than 5 MB.");
    setUploading(true);
    try {
      setImageUrl(await uploadProductImage(file, product?.id || "new"));
    } catch (e) {
      setImageError(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const updateField = (i: number, patch: Partial<MerchCustomField>) => setFields((fs) => fs.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  const save = async () => {
    const price = Number(basePrice);
    if (!name.trim()) return toast("Give the product a name.", "error");
    if (!Number.isFinite(price) || price <= 0) return toast("Set a price above ₹0.", "error");
    const cleanFields = fields
      .map((f) => ({ name: f.name.trim(), options: f.options.filter((o) => o.value.trim()).map((o) => ({ value: o.value.trim(), priceModifierType: o.priceModifierType, ...(o.priceModifierType === "Add" ? { priceModifierValue: Number(o.priceModifierValue) || 0 } : {}) })) }))
      .filter((f) => f.name && f.options.length);
    if (new Set(cleanFields.map((f) => f.name)).size !== cleanFields.length) return toast("Option names must be unique.", "error");
    const payload: Partial<Merchandise> = {
      name: name.trim(),
      category,
      description: description.trim(),
      basePrice: price,
      sizes: [],
      specs: [],
      customFields: cleanFields,
      minOrderQuantity: Math.max(1, Math.floor(Number(moq) || 1)),
      status,
      isHidden,
      requirePlayerDetails,
      imageUrl: imageUrl || "",
    };
    setSaving(true);
    try {
      if (product) await store.updateMerchandise(product.id, payload);
      else await store.addMerchandise(payload as Omit<Merchandise, "id" | "createdAt" | "updatedAt">);
      toast(product ? "Product saved." : "Product added.", "success");
      onClose();
    } catch {
      toast("Could not save the product.", "error");
    } finally {
      setSaving(false);
    }
  };

  const input = "h-11 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text-primary";
  return (
    <Modal title={product ? `Edit ${product.name}` : "Add product"} onClose={onClose} wide>
      <div className="space-y-5" data-testid="product-editor">
        <div className="flex flex-col gap-4 sm:flex-row">
          <div className="w-full shrink-0 space-y-2 sm:w-44">
            <div className="relative aspect-square overflow-hidden rounded-2xl border border-border" data-testid="product-image-preview">
              <ProductImage merch={{ imageUrl, name: name || "Product", category }} className="h-full w-full" />
              {uploading && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-white">
                  <Loader2 className="h-6 w-6 animate-spin" />
                </div>
              )}
            </div>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" data-testid="product-image-input" onChange={(e) => void onFile(e.target.files?.[0])} />
            <div className="flex gap-2">
              <button type="button" disabled={uploading} onClick={() => fileRef.current?.click()} className="flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-border text-xs font-bold disabled:opacity-50 cursor-pointer">
                <ImagePlus className="h-4 w-4" /> {imageUrl ? "Replace" : "Upload"}
              </button>
              {imageUrl && (
                <button type="button" onClick={() => setImageUrl("")} aria-label="Remove image" className="flex min-h-[40px] w-10 items-center justify-center rounded-xl border border-border cursor-pointer">
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
            {imageError ? <p className="text-xs font-bold text-red-600" role="alert">{imageError}</p> : <p className="text-[11px] text-text-muted">JPEG, PNG or WebP, up to 5 MB.</p>}
          </div>
          <div className="flex-1 space-y-3">
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-text-secondary">Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} className={input} data-testid="product-name" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1 block text-xs font-bold text-text-secondary">Category</span>
                <select value={category} onChange={(e) => setCategory(e.target.value as Merchandise["category"])} className={input}>
                  {CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-bold text-text-secondary">Price (₹)</span>
                <input value={basePrice} onChange={(e) => setBasePrice(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal" className={input} data-testid="product-price" />
              </label>
            </div>
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-text-secondary">Description</span>
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text-primary" />
            </label>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1 block text-xs font-bold text-text-secondary">Minimum batch quantity</span>
            <input value={moq} onChange={(e) => setMoq(e.target.value.replace(/[^0-9]/g, ""))} inputMode="numeric" className={input} />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-bold text-text-secondary">Orders</span>
            <select value={status} onChange={(e) => setStatus(e.target.value as Merchandise["status"])} className={input}>
              <option value="Accepting Orders">Open for orders</option>
              <option value="Not Accepting Orders">Closed</option>
            </select>
          </label>
          <div className="flex flex-col justify-end gap-2 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={isHidden} onChange={(e) => setIsHidden(e.target.checked)} /> {isHidden ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />} Hidden from players
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={requirePlayerDetails || category === "Jersey"} disabled={category === "Jersey"} onChange={(e) => setRequirePlayerDetails(e.target.checked)} /> Print name &amp; number
            </label>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-bold text-text-primary">Options</p>
            <button type="button" onClick={() => setFields((f) => [...f, { name: "", options: [{ value: "", priceModifierType: "None" }] }])} className="flex items-center gap-1 text-sm font-bold text-scarlet cursor-pointer">
              <Plus className="h-4 w-4" /> Add option
            </button>
          </div>
          {fields.length === 0 && <p className="text-xs text-text-muted">No options, e.g. add &ldquo;Size&rdquo; with S, M, L, or &ldquo;Sleeve&rdquo; with a price add-on.</p>}
          {fields.map((f, i) => (
            <div key={i} className="space-y-2 rounded-xl border border-border p-3" data-testid="product-option-field">
              <div className="flex gap-2">
                <input value={f.name} onChange={(e) => updateField(i, { name: e.target.value })} placeholder="Option name (e.g. Size)" className={`${input} h-10`} />
                <button type="button" aria-label="Remove option" onClick={() => setFields((fs) => fs.filter((_, j) => j !== i))} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border cursor-pointer">
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              {f.options.map((o, k) => (
                <div key={k} className="grid grid-cols-[1fr_auto_88px_40px] items-center gap-2">
                  <input
                    value={o.value}
                    onChange={(e) => updateField(i, { options: f.options.map((x, j) => (j === k ? { ...x, value: e.target.value } : x)) })}
                    placeholder="Choice"
                    className={`${input} h-10`}
                  />
                  <label className="flex items-center gap-1 text-xs text-text-secondary">
                    <input
                      type="checkbox"
                      checked={o.priceModifierType === "Add"}
                      onChange={(e) => updateField(i, { options: f.options.map((x, j) => (j === k ? { ...x, priceModifierType: e.target.checked ? "Add" : "None" } : x)) })}
                    />
                    + price
                  </label>
                  <input
                    value={o.priceModifierType === "Add" ? String(o.priceModifierValue ?? "") : ""}
                    disabled={o.priceModifierType !== "Add"}
                    onChange={(e) => updateField(i, { options: f.options.map((x, j) => (j === k ? { ...x, priceModifierValue: Number(e.target.value.replace(/[^0-9]/g, "")) || 0 } : x)) })}
                    placeholder="₹"
                    inputMode="numeric"
                    className={`${input} h-10 disabled:opacity-40`}
                  />
                  <button
                    type="button"
                    aria-label="Remove choice"
                    onClick={() => updateField(i, { options: f.options.filter((_, j) => j !== k) })}
                    className="flex h-10 w-10 items-center justify-center rounded-xl text-text-muted hover:bg-surface-hover cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ))}
              <button type="button" onClick={() => updateField(i, { options: [...f.options, { value: "", priceModifierType: "None" }] })} className="text-xs font-bold text-scarlet cursor-pointer">
                + Add choice
              </button>
            </div>
          ))}
        </div>

        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <button type="button" onClick={onClose} className="min-h-[44px] rounded-xl border border-border px-4 text-sm font-bold cursor-pointer">
            Cancel
          </button>
          <button type="button" onClick={save} disabled={saving || uploading} data-testid="product-save" className="flex min-h-[44px] items-center gap-2 rounded-xl bg-scarlet px-4 text-sm font-bold text-white disabled:opacity-50 cursor-pointer">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} {product ? "Save product" : "Add product"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

