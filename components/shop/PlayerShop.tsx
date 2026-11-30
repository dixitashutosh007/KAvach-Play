"use client";

/**
 * Player Shop: exactly two sections, Store and My Orders (no Club tab, no reports,
 * no admin tools). Admins buy for themselves here, in the Player persona.
 *
 * Paying: paid items use the existing Razorpay checkout (intent "merch_order"); the webhook is
 * the only writer of the Paid order (B1 / FIN-004) and the browser just waits for it. ₹0 items
 * are recorded through POST /api/shop/orders. Unpaid orders an admin added to the player's
 * dues are paid from Finance → My Dues (same checkout as every other due).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { Loader2, Lock, Package, ShoppingBag, X } from "lucide-react";
import { db } from "@/lib/firebase";
import { authedFetch } from "@/lib/authed-fetch";
import { loadRazorpayCheckout } from "@/lib/razorpay-checkout";
import { waitForServerOrder, type ServerOrderReadResult } from "@/lib/merch-order-confirmation";
import type { useStore } from "@/hooks/useStore";
import { useAuth } from "@/components/AuthProvider";
import { useToast } from "@/components/ui/Toast";
import type { Merchandise, MerchOrder } from "@/lib/types";
import { ShopPriceError, displayFulfilmentStatus, orderQuantity, priceMerchSelection, toMillis } from "@/lib/shop";
import { isShopEnabled } from "@/lib/shop-config";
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

/** authedFetch, or plain fetch for the local synthetic e2e session (same pattern as ClubShopPanel). */
function shopFetch(url: string, init: RequestInit) {
  const synthetic = process.env.NODE_ENV !== "production" && typeof window !== "undefined" && (window as any).__KAVACH_TEST_USER__ !== undefined;
  return synthetic ? fetch(url, init) : authedFetch(url, init);
}

const PENDING_MESSAGE = "Payment received. Your order is being confirmed and will appear in My Orders shortly.";

export function PlayerShop({ store, onOpenDues }: { store: Store; onOpenDues?: () => void }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [section, setSection] = useState<"store" | "orders">("store");
  const [selected, setSelected] = useState<Merchandise | null>(null);

  const player = store.players.find((p) => p.authUid === user?.uid);
  const appUser = store.appUsers.find((u) => u.id === user?.uid);
  const playerId = appUser?.playerId || player?.id || "";
  const shopOpen = isShopEnabled(store.appConfig);

  const products = useMemo(
    () => (store.merchandises || []).filter((m) => !m.isHidden).sort((a, b) => Number(b.status === "Accepting Orders") - Number(a.status === "Accepting Orders") || a.name.localeCompare(b.name)),
    [store.merchandises],
  );
  const myOrders = useMemo(
    () => (store.merchOrders || []).filter((o) => playerId && o.playerId === playerId).sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt)),
    [store.merchOrders, playerId],
  );
  const unpaidCount = myOrders.filter((o) => o.paymentStatus !== "Paid").length;

  return (
    <div className="space-y-4" data-testid="player-shop">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black font-heading text-text-primary">Club Shop</h1>
          <p className="text-sm text-text-secondary">Official KAvach kit and gear.</p>
        </div>
      </div>

      <div role="tablist" aria-label="Shop sections" className="grid grid-cols-2 gap-1 rounded-2xl border border-border bg-surface p-1">
        {(
          [
            ["store", "Store", ShoppingBag],
            ["orders", `My Orders${myOrders.length ? ` (${myOrders.length})` : ""}`, Package],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={section === id}
            data-testid={`shop-section-${id}`}
            onClick={() => setSection(id)}
            className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl text-sm font-bold transition cursor-pointer ${
              section === id ? "bg-scarlet text-white shadow-sm" : "text-text-secondary hover:text-text-primary"
            }`}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            {label}
            {id === "orders" && unpaidCount > 0 && section !== "orders" && <span className="h-2 w-2 rounded-full bg-amber-500" aria-label="unpaid orders" />}
          </button>
        ))}
      </div>

      {section === "store" && (
        <>
          {!shopOpen && (
            <div className="rounded-2xl border border-border bg-surface p-4 text-sm text-text-secondary" data-testid="shop-closed">
              The Shop is closed for new orders right now. Your existing orders are in My Orders.
            </div>
          )}
          {products.length === 0 ? (
            <EmptyState icon={ShoppingBag} title="No products yet" body="New kit will appear here when the club adds it." />
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" data-testid="shop-product-grid">
              {products.map((m) => {
                const open = shopOpen && m.status === "Accepting Orders";
                return (
                  <button
                    key={m.id}
                    type="button"
                    data-testid="shop-product-card"
                    onClick={() => setSelected(m)}
                    className="group flex flex-col overflow-hidden rounded-2xl border border-border bg-surface text-left transition hover:border-scarlet/40 hover:shadow-md cursor-pointer"
                  >
                    <div className="relative aspect-square w-full overflow-hidden">
                      <ProductImage merch={m} className="h-full w-full transition group-hover:scale-[1.02]" />
                      {!open && (
                        <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-bold text-white">
                          <Lock className="h-3 w-3" aria-hidden="true" /> Orders closed
                        </span>
                      )}
                    </div>
                    <div className="flex flex-1 flex-col gap-0.5 p-3">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-text-muted">{m.category}</span>
                      <span className="line-clamp-2 text-sm font-bold text-text-primary">{m.name}</span>
                      <span className="mt-auto pt-1 text-base font-black text-scarlet">{inr(m.basePrice)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}

      {section === "orders" && (
        <MyOrders orders={myOrders} merchById={new Map((store.merchandises || []).map((m) => [m.id, m]))} onBrowse={() => setSection("store")} onOpenDues={onOpenDues} />
      )}

      {selected && (
        <ProductSheet
          store={store}
          merch={selected}
          playerId={playerId}
          playerName={player?.name || appUser?.name || "Player"}
          canOrder={shopOpen && selected.status === "Accepting Orders" && Boolean(playerId)}
          saved={{ chestSize: player?.chestSize || appUser?.chestSize, waistSize: player?.waistSize || appUser?.waistSize }}
          prefill={{ jerseyName: player?.jerseyName || player?.name || appUser?.name || "", jerseyNumber: player?.jerseyNumber || appUser?.jerseyNumber || "" }}
          contact={{ email: user?.email || player?.email || appUser?.email || "", mobile: player?.mobile || appUser?.mobile || "" }}
          onClose={() => setSelected(null)}
          onOrdered={() => {
            setSelected(null);
            setSection("orders");
          }}
          toast={toast}
        />
      )}
    </div>
  );
}

function EmptyState({ icon: Icon, title, body, action }: { icon: typeof Package; title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border bg-surface px-6 py-12 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-surface">
        <Icon className="h-6 w-6 text-scarlet" aria-hidden="true" />
      </span>
      <p className="text-base font-bold text-text-primary">{title}</p>
      <p className="max-w-xs text-sm text-text-secondary">{body}</p>
      {action}
    </div>
  );
}

function MyOrders({
  orders,
  merchById,
  onBrowse,
  onOpenDues,
}: {
  orders: MerchOrder[];
  merchById: Map<string, Merchandise>;
  onBrowse: () => void;
  onOpenDues?: () => void;
}) {
  if (orders.length === 0) {
    return (
      <EmptyState
        icon={Package}
        title="No orders yet"
        body="Orders you place, and orders the club places for you, show here with payment and delivery status."
        action={
          <button type="button" onClick={onBrowse} className="mt-2 min-h-[44px] rounded-xl bg-scarlet px-4 text-sm font-bold text-white cursor-pointer">
            Browse the Store
          </button>
        }
      />
    );
  }
  return (
    <ul className="space-y-3" data-testid="my-orders">
      {orders.map((o) => {
        const m = merchById.get(o.merchId);
        const options = [displaySize(o), o.spec, ...Object.entries(o.customSelections || {}).filter(([, v]) => v !== displaySize(o)).map(([k, v]) => `${k}: ${v}`)].filter(Boolean);
        const qty = orderQuantity(o);
        return (
          <li key={o.id} data-testid="my-order" className="flex gap-3 rounded-2xl border border-border bg-surface p-3">
            <ProductImage merch={m || { name: o.merchName, category: "Others" as const }} className="h-20 w-20 shrink-0 rounded-xl" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm font-bold text-text-primary">
                  {o.merchName}
                  {qty > 1 && <span className="text-text-secondary"> ×{qty}</span>}
                </p>
                <p className="shrink-0 text-sm font-black text-text-primary">{inr(o.price)}</p>
              </div>
              {options.length > 0 && <p className="text-xs text-text-secondary">{options.join(" · ")}</p>}
              {o.jerseyName && (
                <p className="text-xs font-bold uppercase text-text-secondary">
                  {o.jerseyName} #{o.jerseyNumber}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <PaymentPill status={o.paymentStatus} />
                <FulfilmentPill status={displayFulfilmentStatus(o, false)} />
                <span className="text-[11px] text-text-muted">{formatShopDate(toMillis(o.createdAt))}</span>
              </div>
              {o.paymentStatus !== "Paid" && (
                <p className="pt-1 text-xs text-text-secondary">
                  Added to your dues.{" "}
                  {onOpenDues && (
                    <button type="button" onClick={onOpenDues} className="font-bold text-scarlet underline-offset-2 hover:underline cursor-pointer">
                      Pay in My Dues
                    </button>
                  )}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function ProductSheet({
  store,
  merch,
  playerId,
  playerName,
  canOrder,
  saved,
  prefill,
  contact,
  onClose,
  onOrdered,
  toast,
}: {
  store: Store;
  merch: Merchandise;
  playerId: string;
  playerName: string;
  canOrder: boolean;
  saved: { chestSize?: string; waistSize?: string };
  prefill: { jerseyName: string; jerseyNumber: string };
  contact: { email: string; mobile: string };
  onClose: () => void;
  onOrdered: () => void;
  toast: (m: string, t?: any) => void;
}) {
  const [selections, setSelections] = useState(() => defaultSelections(merch, saved));
  const [size, setSize] = useState(() => (saved.chestSize && merch.sizes?.includes(saved.chestSize) ? saved.chestSize : merch.sizes?.[0] || ""));
  const [spec, setSpec] = useState(merch.specs?.[0] || "");
  const [jerseyName, setJerseyName] = useState(prefill.jerseyName.toUpperCase().slice(0, 30));
  const [jerseyNumber, setJerseyNumber] = useState(prefill.jerseyNumber);
  const [busy, setBusy] = useState<false | "paying" | "confirming">(false);
  const abortRef = useRef<AbortController | null>(null);
  // Stop waiting for the webhook-created order when the sheet unmounts.
  useEffect(() => () => abortRef.current?.abort(), []);
  // Start loading Razorpay Checkout as soon as a paid product is opened (the Store may be opened
  // directly, before any screen that used to load the script). One shared tag; see the loader.
  useEffect(() => {
    if (canOrder && Number(merch.basePrice) > 0) void loadRazorpayCheckout().catch(() => undefined);
  }, [canOrder, merch.basePrice]);

  let price: ReturnType<typeof priceMerchSelection> | null = null;
  let priceError = "";
  try {
    price = priceMerchSelection(merch, selections, 1);
  } catch (e) {
    priceError = e instanceof ShopPriceError ? e.message : "This product can't be priced.";
  }

  const close = () => {
    if (busy === "confirming") {
      abortRef.current?.abort();
      toast(PENDING_MESSAGE, "info");
    }
    onClose();
  };

  const syncProfile = async () => {
    // Remember the details used, so the next order pre-fills (non-fatal).
    const patch: Record<string, string> = {};
    const chest = Object.entries(selections).find(([k]) => k.toLowerCase().includes("chest") || k.toLowerCase() === "size")?.[1] || size;
    const waist = Object.entries(selections).find(([k]) => k.toLowerCase().includes("waist"))?.[1];
    if (chest) patch.chestSize = chest;
    if (waist) patch.waistSize = waist;
    if (needsPrintDetails(merch)) {
      if (jerseyName) patch.jerseyName = jerseyName;
      if (jerseyNumber) patch.jerseyNumber = jerseyNumber;
    }
    if (playerId && Object.keys(patch).length) await store.updatePlayer(playerId, patch as any).catch(() => undefined);
  };

  const order = async () => {
    if (!price) return;
    const printError = validatePrintDetails(merch, jerseyName, jerseyNumber);
    if (printError) return toast(printError, "error");
    const details = {
      merchId: merch.id,
      merchName: merch.name,
      playerId,
      playerName,
      size: size || undefined,
      spec: spec || undefined,
      customSelections: Object.keys(selections).length ? selections : undefined,
      jerseyName: needsPrintDetails(merch) ? jerseyName.trim() : undefined,
      jerseyNumber: needsPrintDetails(merch) ? jerseyNumber.trim() : undefined,
    };
    setBusy("paying");
    try {
      if (price.total === 0) {
        await store.addMerchOrder({ ...details, quantity: 1 });
        await syncProfile();
        toast("Order placed.", "success");
        return onOrdered();
      }
      // The checkout script must be ready BEFORE an order / payment reservation is created,
      // so a failed load never leaves a reservation behind.
      let Razorpay: any;
      try {
        Razorpay = await loadRazorpayCheckout();
      } catch (e) {
        setBusy(false);
        return toast(e instanceof Error ? e.message : "Online payments couldn't load. Try again.", "error");
      }
      const res = await shopFetch("/api/razorpay/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currency: "INR", intentData: { type: "merch_order", merchId: merch.id, orderPayload: details } }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not start the payment.");
      const intentId = data?.intentId ?? data?.notes?.intentId;
      const key = data.keyId || store.appConfig?.razorpayKeyId || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
      if (!key) throw new Error("Online payments are unavailable right now.");
      const checkout = new Razorpay({
        key,
        amount: data.amount,
        currency: data.currency,
        name: "KAvach Club Shop",
        description: merch.name,
        order_id: data.id,
        prefill: { name: playerName, email: contact.email, contact: contact.mobile },
        theme: { color: "#D51F43" },
        // The webhook creates the Paid order; the browser only waits for it.
        handler: () => void confirm(intentId),
        modal: { ondismiss: () => setBusy((b) => (b === "paying" ? false : b)) },
      });
      checkout.on("payment.failed", (r: any) => {
        setBusy(false);
        toast(`Payment failed: ${r?.error?.description || "please try again"}`, "error");
      });
      checkout.open();
    } catch (e) {
      setBusy(false);
      toast(e instanceof Error ? e.message : "Order failed. Please try again.", "error");
    }
  };

  const confirm = async (intentId: unknown) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy("confirming");
    const read = async (id: string): Promise<ServerOrderReadResult> => ((await getDoc(doc(db, "merchOrders", id))).exists() ? "found" : "absent");
    const result = await waitForServerOrder(read, intentId as string, { signal: controller.signal });
    if (result.status === "cancelled") return;
    setBusy(false);
    if (result.status === "confirmed") {
      toast("Payment received. Your order is confirmed.", "success");
      await syncProfile();
    } else toast(PENDING_MESSAGE, "info");
    onOrdered();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={merch.name} data-testid="shop-product-sheet">
      <div className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-3xl bg-surface shadow-2xl sm:max-w-lg sm:rounded-3xl">
        <div className="relative">
          <ProductImage merch={merch} className="h-56 w-full sm:h-64" />
          <button type="button" onClick={close} aria-label="Close" className="absolute right-3 top-3 flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white cursor-pointer">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-widest text-text-muted">{merch.category}</p>
            <h2 className="text-xl font-black font-heading text-text-primary">{merch.name}</h2>
            {merch.description && <p className="mt-1 whitespace-pre-line text-sm text-text-secondary">{merch.description}</p>}
            {merch.minOrderQuantity > 1 && (
              <p className="mt-2 text-xs text-text-muted">Ordered from the vendor in batches of at least {merch.minOrderQuantity}.</p>
            )}
          </div>
          {canOrder ? (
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
          ) : (
            <p className="rounded-xl bg-surface-hover p-3 text-sm text-text-secondary">This product isn&apos;t taking orders right now.</p>
          )}
        </div>
        {canOrder && (
          <div className="border-t border-border p-4">
            {price && price.customAdditions > 0 && (
              <p className="mb-2 text-xs text-text-secondary">
                {inr(price.basePrice)} + {inr(price.customAdditions)} options
              </p>
            )}
            {priceError && <p className="mb-2 text-xs font-bold text-red-600">{priceError}</p>}
            <button
              type="button"
              data-testid="shop-pay-button"
              disabled={!price || Boolean(busy)}
              onClick={order}
              className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-scarlet text-base font-black text-white shadow-sm transition hover:opacity-95 disabled:opacity-60 cursor-pointer"
            >
              {busy && <Loader2 className="h-5 w-5 animate-spin" />}
              {busy === "confirming" ? "Confirming payment…" : price ? (price.total === 0 ? "Place order" : `Pay ${inr(price.total)}`) : "Choose options"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
