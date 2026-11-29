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
} from "../lib/admin-search-server.ts";

function fakeDb(rows, { failIndexedQuery = null } = {}) {
  const log = [];
  const make = (filters = [], limitN = Infinity, after = null) => ({
    where(field, op, value) { return make([...filters, [field, op, value]], limitN, after); },
    select() { return make(filters, limitN, after); },
    limit(n) { return make(filters, n, after); },
    startAfter(doc) { return make(filters, limitN, doc); },
    async get() {
      log.push({ filters });
      if (filters.length && failIndexedQuery) throw failIndexedQuery;
      let docs = rows.filter((r) => filters.every(([f, , v]) => v.includes(r.data[f])));
      if (after) docs = docs.slice(docs.findIndex((d) => d.path === after.ref.path) + 1);
      docs = docs.slice(0, limitN).map((r) => ({ id: r.id, ref: { path: r.path, parent: { parent: { id: r.matchId } } }, data: () => r.data }));
      return { empty: docs.length === 0, docs };
    },
  });
  return { log, collectionGroup: (name) => { assert.equal(name, "payments"); return make(); } };
}

const rows = [
  { id: "a", matchId: "m1", path: "matches/m1/payments/a", data: { playerId: "p1", status: "Paid" } },
  { id: "b", matchId: "m1", path: "matches/m1/payments/b", data: { playerId: "p2", status: "Not Playing" } },
  { id: "c", matchId: "m2", path: "matches/m2/payments/c", data: { playerId: "p3", status: "Unpaid" } },
  { id: "d", matchId: "m2", path: "matches/m2/payments/d", data: { playerId: "p4", status: "Not Playing" } },
];

describe("Admin search: payments scan reads fee records only", () => {
  it("queries payments by status (indexed) and returns only fee rows with their matchId", async () => {
    const db = fakeDb(rows);
    const out = await fetchSearchablePayments(db, ["playerId", "status"]);
    assert.deepEqual(out.map((r) => [r.id, r.matchId]), [["a", "m1"], ["c", "m2"]]);
    assert.deepEqual(db.log[0].filters, [["status", "in", [...SEARCHABLE_PAYMENT_STATUSES]]]);
    assert.ok(!SEARCHABLE_PAYMENT_STATUSES.includes("Not Playing"));
  });
  it("falls back to a full scan filtered in memory when the index is missing (FAILED_PRECONDITION)", async () => {
    const db = fakeDb(rows, { failIndexedQuery: Object.assign(new Error("requires an index"), { code: 9 }) });
    const warn = console.warn; console.warn = () => {};
    try {
      const out = await fetchSearchablePayments(db, ["playerId", "status"]);
      assert.deepEqual(out.map((r) => r.id), ["a", "c"]);
      assert.equal(db.log.at(-1).filters.length, 0, "fallback query is unfiltered");
    } finally { console.warn = warn; }
  });
  it("other errors are not swallowed", async () => {
    const db = fakeDb(rows, { failIndexedQuery: Object.assign(new Error("permission"), { code: 7 }) });
    await assert.rejects(fetchSearchablePayments(db, ["status"]), /permission/);
  });
  it("projected scans use large pages and the index is declared", () => {
    assert.equal(getEffectiveSearchPageSize(), 2000);
    const idx = JSON.parse(fs.readFileSync("firestore.indexes.json", "utf8"));
    const o = idx.fieldOverrides.find((f) => f.collectionGroup === "payments" && f.fieldPath === "status");
    assert.ok(o && o.indexes.some((i) => i.queryScope === "COLLECTION_GROUP" && i.order === "ASCENDING"));
    for (const scope of [["ASCENDING", "COLLECTION"], ["DESCENDING", "COLLECTION"]]) {
      assert.ok(o.indexes.some((i) => i.order === scope[0] && i.queryScope === scope[1]), "default collection indexes preserved");
    }
  });
  it("route still authorises before any work and enforces the rate limit before returning results", () => {
    const route = fs.readFileSync("app/api/admin/search/route.ts", "utf8");
    const guard = route.indexOf('requireRole(req, ["superAdmin", "clubAdmin", "financeAdmin"])');
    assert.ok(guard > 0 && guard < route.indexOf("checkSharedRateLimit("));
    assert.ok(route.indexOf("const rate = await ratePromise;") < route.indexOf("executeAdminSearch(dataset"));
    assert.match(route, /if \(!rate\.allowed\) \{\s*return NextResponse\.json\(/);
  });
  it("opening search warms the cache at most once per 25 s and ignores failures", () => {
    const c = fs.readFileSync("components/search/AdminGlobalSearch.tsx", "utf8");
    assert.match(c, /const WARM_INTERVAL_MS = 25_000;/);
    assert.match(c, /if \(now - lastWarmAt < WARM_INTERVAL_MS\) return;/);
    assert.match(c, /fetchFn\("\/api\/admin\/search\?warm=1"\)\.catch\(\(\) => \{\}\);/);
    assert.match(c, /\}, \[enabled\]\);/);
  });
});
