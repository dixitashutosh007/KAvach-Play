"use client";

/**
 * Club Shop entry point.
 *  - Player persona (and everyone who is not managing the Shop): Store + My Orders.
 *  - Admin persona, Club Admin / Super Admin (Club → Club Shop): Order Management,
 *    Products and ordering on behalf of another player. Admins do not shop here; they use
 *    the Player persona for their own purchases.
 */
import type { useStore } from "@/hooks/useStore";
import { PlayerShop } from "@/components/shop/PlayerShop";
import { AdminShop, type AdminShopView } from "@/components/shop/AdminShop";

export function ShopTab({
  store,
  persona,
  isAdmin,
  initialView,
  onOpenDues,
}: {
  store: ReturnType<typeof useStore>;
  persona: "player" | "admin";
  isAdmin: boolean;
  /** Admin entry points (Club → Club Shop): which management view to open. */
  initialView?: AdminShopView;
  /** Player: open Finance → My Dues (unpaid Shop orders are paid there). */
  onOpenDues?: () => void;
}) {
  if (persona === "admin" && isAdmin) return <AdminShop store={store} initialView={initialView} />;
  return <PlayerShop store={store} onOpenDues={onOpenDues} />;
}
