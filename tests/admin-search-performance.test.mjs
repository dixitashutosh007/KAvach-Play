/**
 * Admin search performance guards (lib/admin-search-server.ts).
 * The production helpers are imported; Firestore is replaced by a small in-memory fake that
 * records the queries issued, so these tests run without the emulator.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  fetchSearchablePayments,
  SEARCHABLE_PAYMENT_STATUSES,
  getEffectiveSearchPageSize,
  getOrLoadRoleScopedDataset,
  clearAdminSearchCacheForTesting,
} from "../lib/admin-search-server.ts";

/** In-memory Firestore fake: collection(path) / doc / collection, where(in), select, orderBy, limit, startAfter. */
function fakeDb(docsByCollection) {
  const log = [];
  const query = (path, filters = [], limitN = Infinity, after = null) => ({
    where(field, op, value) { assert.equal(op, "in"); return query(path, [...filters, [field, value]], limitN, after); },
    select() { return query(path, filters, limitN, after); },
    orderBy() { return query(path, filters, limitN, after); },
    limit(n) { return query(path, filters, n, after); },
    startAfter(doc) { return query(path, filters, limitN, doc); },
    async get() {
      log.push({ path, filters });
      let rows = (docsByCollection[path] || []).filter((r) => filters.every(([f, v]) => v.includes(r.data[f])));
      if (after) rows = rows.slice(rows.findIndex((r) => r.id === after.id) + 1);
      const docs = rows.slice(0, limitN).map((r) => ({ id: r.id, ref: { path: `${path}/${r.id}` }, data: () => r.data }));
      return { empty: docs.length === 0, docs };
    },
  });
  const collection = (path) => ({ ...query(path), doc: (id) => ({ collection: (sub) => collection(`${path}/${id}/${sub}`) }) });
  return {
    log,
    collection,
    collectionGroup: () => { throw new Error("collection-group queries need a custom index; must not be used"); },
  };
}

const data = {
  matches: [{ id: "m1", data: {} }, { id: "m2", data: {} }],
  "matches/m1/payments": [
    { id: "a", data: { playerId: "p1", status: "Paid" } },
    { id: "b", data: { playerId: "p2", status: "Not Playing" } },
  ],
  "matches/m2/payments": [
    { id: "c", data: { playerId: "p3", status: "Unpaid" } },
    { id: "d", data: { playerId: "p4", status: "Not Playing" } },
    { id: "e", data: { playerId: "p5", status: "Waived" } },
  ],
};

describe("Admin search: payments read fee records only, without a custom index", () => {
  it("reads each match's payments filtered by status and tags rows with their matchId", async () => {
    const db = fakeDb(data);
    const out = await fetchSearchablePayments(db, ["playerId", "status"], Promise.resolve(["m1", "m2"]));
    assert.deepEqual(out.map((r) => [r.id, r.matchId]).sort(), [["a", "m1"], ["c", "m2"], ["e", "m2"]]);
    const paymentQueries = db.log.filter((q) => q.path.endsWith("/payments"));
    assert.equal(paymentQueries.length, 2, "one query per match");
    assert.equal(db.log.filter((q) => q.path === "matches").length, 0, "match ids are reused, not re-read");
    for (const q of paymentQueries) assert.deepEqual(q.filters, [["status", [...SEARCHABLE_PAYMENT_STATUSES]]]);
    assert.ok(!SEARCHABLE_PAYMENT_STATUSES.includes("Not Playing"));
  });
  it("route feeds the payments read with ids from its own matches load", () => {
    const route = fs.readFileSync("app/api/admin/search/route.ts", "utf8");
    assert.match(route, /resolveMatchIds\(rows\.map\(\(r\) => r\.id\)\);/);
    assert.match(route, /fetchSearchablePayments\(db, FINANCE_PAYMENT_SELECT, matchIdsPromise\)/);
  });
  it("never uses a collection-group query, and no custom index is required", () => {
    const lib = fs.readFileSync("lib/admin-search-server.ts", "utf8");
    const fn = lib.slice(lib.indexOf("export async function fetchSearchablePayments"));
    assert.doesNotMatch(fn, /collectionGroup\(/);
    const idx = JSON.parse(fs.readFileSync("firestore.indexes.json", "utf8"));
    assert.ok(!idx.fieldOverrides.some((f) => f.collectionGroup === "payments"), "no payments index to deploy");
  });
  it("projected scans use large pages", () => {
    assert.equal(getEffectiveSearchPageSize(), 2000);
  });
});

describe("Admin search: dataset cache", () => {
  it("serves a stale dataset immediately and refreshes it once in the background", async () => {
    clearAdminSearchCacheForTesting();
    const roles = { isSuperAdmin: false, isClubAdmin: true, isFinanceAdmin: false };
    const realNow = Date.now;
    let now = 1_000_000;
    Date.now = () => now;
    try {
      let loads = 0;
      const loader = async () => { loads += 1; return { players: [{ id: `v${loads}` }] }; };
      const first = await getOrLoadRoleScopedDataset(roles, loader);
      assert.equal(first.cacheHit, false);
      now += 60_000; // past the 30 s freshness window, inside the 5 min stale window
      const stale = await getOrLoadRoleScopedDataset(roles, loader);
      assert.equal(stale.cacheHit, true);
      assert.equal(stale.stale, true);
      assert.equal(stale.dataset.players[0].id, "v1", "answered from memory");
      await new Promise((r) => setImmediate(r));
      assert.equal(loads, 2, "exactly one background refresh");
      const fresh = await getOrLoadRoleScopedDataset(roles, loader);
      assert.equal(fresh.dataset.players[0].id, "v2");
      assert.equal(fresh.stale, undefined);
      now += 6 * 60_000; // beyond the stale window: the caller waits for a fresh load
      const cold = await getOrLoadRoleScopedDataset(roles, loader);
      assert.equal(cold.cacheHit, false);
      assert.equal(cold.dataset.players[0].id, "v3");
    } finally {
      Date.now = realNow;
      clearAdminSearchCacheForTesting();
    }
  });
});

describe("Admin search route", () => {
  const route = fs.readFileSync("app/api/admin/search/route.ts", "utf8");
  it("authorises before any work and enforces the rate limit before returning results", () => {
    const guard = route.indexOf('requireRole(req, ["superAdmin", "clubAdmin", "financeAdmin"])');
    assert.ok(guard > 0 && guard < route.indexOf("checkSharedRateLimit("));
    assert.ok(route.indexOf("const rate = await ratePromise;") < route.indexOf("executeAdminSearch(dataset"));
    assert.match(route, /if \(!rate\.allowed\) \{\s*return NextResponse\.json\(/);
  });
  it("reports a timing breakdown (no data) in meta.timings and Server-Timing", () => {
    assert.match(route, /"Server-Timing": `auth;dur=\$\{t\.authMs\}, ratelimit;dur=\$\{t\.rateMs\}, data;dur=\$\{t\.dataMs\}/);
    assert.match(route, /meta: \{ cacheHit, stale: !!stale, durationMs: Date\.now\(\) - startedAt, timings: t \}/);
  });
  it("opening search warms the cache at most once per 25 s and ignores failures", () => {
    const c = fs.readFileSync("components/search/AdminGlobalSearch.tsx", "utf8");
    assert.match(c, /const WARM_INTERVAL_MS = 25_000;/);
    assert.match(c, /if \(now - lastWarmAt < WARM_INTERVAL_MS\) return;/);
    assert.match(c, /fetchFn\("\/api\/admin\/search\?warm=1"\)\.catch\(\(\) => \{\}\);/);
  });
});
