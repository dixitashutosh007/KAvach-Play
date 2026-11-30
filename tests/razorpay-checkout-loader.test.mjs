/**
 * F-01 regression: lib/razorpay-checkout.ts (production module) with a fake document/window.
 * The Player Store must be able to start checkout when opened directly (no other screen has
 * loaded the script), must wait for the script before creating an order/reservation, and must
 * never add the script twice.
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  loadRazorpayCheckout,
  resetRazorpayCheckoutLoaderForTesting,
  RAZORPAY_CHECKOUT_SCRIPT_ID,
  RAZORPAY_CHECKOUT_SRC,
} from "../lib/razorpay-checkout.ts";

function fakeEnv() {
  const byId = new Map();
  const appended = [];
  const makeTag = () => {
    const listeners = {};
    return {
      id: "", src: "", async: false, removed: false,
      addEventListener: (t, f) => ((listeners[t] ||= []).push(f)),
      removeEventListener: (t, f) => (listeners[t] = (listeners[t] || []).filter((x) => x !== f)),
      fire: (t) => (listeners[t] || []).slice().forEach((f) => f()),
      remove() { this.removed = true; byId.delete(this.id); },
    };
  };
  const document = {
    getElementById: (id) => byId.get(id) || null,
    createElement: () => makeTag(),
    body: { appendChild: (t) => { appended.push(t); byId.set(t.id, t); } },
  };
  return { document, window: {}, appended, byId, makeTag };
}

describe("Razorpay Checkout loader (Player Store opened directly)", () => {
  beforeEach(() => resetRazorpayCheckoutLoaderForTesting());

  it("adds the shared script once and resolves only when window.Razorpay exists", async () => {
    const env = fakeEnv();
    const a = loadRazorpayCheckout(env);
    const b = loadRazorpayCheckout(env); // a second caller while loading
    assert.equal(env.appended.length, 1, "one tag");
    const tag = env.appended[0];
    assert.equal(tag.id, RAZORPAY_CHECKOUT_SCRIPT_ID);
    assert.equal(tag.src, RAZORPAY_CHECKOUT_SRC);
    class Rzp {}
    env.window.Razorpay = Rzp;
    tag.fire("load");
    assert.equal(await a, Rzp);
    assert.equal(await b, Rzp);
    assert.equal(await loadRazorpayCheckout(env), Rzp);
    assert.equal(env.appended.length, 1, "never added again");
  });

  it("reuses a tag another screen (FinanceTab / Matches / Studio) already added", async () => {
    const env = fakeEnv();
    const existing = env.makeTag();
    existing.id = RAZORPAY_CHECKOUT_SCRIPT_ID;
    env.byId.set(existing.id, existing);
    const p = loadRazorpayCheckout(env);
    assert.equal(env.appended.length, 0, "no duplicate tag");
    env.window.Razorpay = function R() {};
    existing.fire("load");
    assert.equal(await p, env.window.Razorpay);
  });

  it("is immediate when the script is already loaded", async () => {
    const env = fakeEnv();
    env.window.Razorpay = function R() {};
    assert.equal(await loadRazorpayCheckout(env), env.window.Razorpay);
    assert.equal(env.appended.length, 0);
  });

  it("a failed load rejects with a clear message, removes its tag, and a retry can succeed", async () => {
    const env = fakeEnv();
    const p = loadRazorpayCheckout(env);
    env.appended[0].fire("error");
    await assert.rejects(p, /couldn't load/);
    assert.equal(env.appended[0].removed, true);
    const retry = loadRazorpayCheckout(env);
    assert.equal(env.appended.length, 2, "a fresh tag on retry");
    env.window.Razorpay = function R() {};
    env.appended[1].fire("load");
    assert.ok(await retry);
  });

  it("times out instead of waiting forever", async () => {
    const env = fakeEnv();
    await assert.rejects(loadRazorpayCheckout({ ...env, timeoutMs: 5 }), /couldn't load/);
  });
});

describe("Player Store wiring (STATIC source checks)", () => {
  const src = fs.readFileSync("components/shop/PlayerShop.tsx", "utf8");
  it("waits for the checkout script BEFORE creating the Razorpay order / reservation", () => {
    const order = src.slice(src.indexOf("const order = async"), src.indexOf("const confirm = async"));
    const load = order.indexOf("await loadRazorpayCheckout()");
    const create = order.indexOf('shopFetch("/api/razorpay/order"');
    assert.ok(load > 0 && create > load, "script loaded first");
    assert.match(order.slice(load, create), /catch \(e\) \{\s*setBusy\(false\);\s*return toast\(/, "a load failure stops before any order is created");
    assert.doesNotMatch(order, /\(window as any\)\.Razorpay/);
  });
  it("preloads when a paid product is opened", () => {
    assert.match(src, /if \(canOrder && Number\(merch\.basePrice\) > 0\) void loadRazorpayCheckout\(\)/);
  });
});
