/**
 * Player Shop isolation (redesign 2026-11-29): the Player Shop has exactly two sections,
 * Store and My Orders; no Club / global orders, admin tools or WhatsApp report.
 * Static source checks (no React renderer in this repository).
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const shopTab = fs.readFileSync("components/ShopTab.tsx", "utf8");
const player = fs.readFileSync("components/shop/PlayerShop.tsx", "utf8");

test("ShopTab renders the Admin Shop only for an admin in the Admin persona", () => {
  assert.match(shopTab, /if \(persona === "admin" && isAdmin\) return <AdminShop /);
  assert.match(shopTab, /return <PlayerShop /);
});

test("Player Shop has only Store and My Orders, with no admin tools or WhatsApp report", () => {
  assert.match(player, /\["store", "Store", ShoppingBag\]/);
  assert.match(player, /\["orders", `My Orders/);
  for (const forbidden of [/global-list/, /WhatsApp/i, /shopOrderAction/, /AdminShop/, /isManual: true/, /Club \(/]) {
    assert.doesNotMatch(player, forbidden);
  }
});

test("Player Shop hides hidden products and shows only the player's own orders", () => {
  assert.match(player, /\.filter\(\(m\) => !m\.isHidden\)/);
  assert.match(player, /\.filter\(\(o\) => playerId && o\.playerId === playerId\)/);
});
