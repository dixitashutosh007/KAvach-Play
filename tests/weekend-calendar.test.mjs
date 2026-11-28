/**
 * Weekend Calendar Grid date validation & grouping tests (`tests/weekend-calendar.test.mjs`).
 *
 * Imports production `parseYmd` and `weekendBucketForDate` from `WeekendCalendarGrid.tsx`
 * via TypeScript transpilation — no duplicated logic.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";

const req = createRequire(import.meta.url);
const cache = new Map();
const withExt = (b) => {
  for (const e of [".tsx", ".ts", ".js"]) if (fs.existsSync(b + e)) return b + e;
  return b;
};

function load(f) {
  const abs = path.resolve(f);
  if (cache.has(abs)) return cache.get(abs);
  const src = fs.readFileSync(abs, "utf8");
  const { outputText } = ts.transpileModule(src, {
    fileName: abs,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  cache.set(abs, mod.exports);
  const localRequire = (spec) => {
    if (spec.startsWith("@/")) return load(withExt(path.resolve(".", spec.slice(2))));
    if (spec.startsWith(".")) return load(withExt(path.resolve(path.dirname(abs), spec)));
    return req(spec);
  };
  new Function("require", "module", "exports", outputText)(localRequire, mod, mod.exports);
  cache.set(abs, mod.exports);
  return mod.exports;
}

const { parseYmd, weekendBucketForDate } = load("components/matches/WeekendCalendarGrid.tsx");

describe("WeekendCalendarGrid parseYmd date validation", () => {
  it("parses valid YYYY-MM-DD and DD/MM/YYYY dates without UTC rollover", () => {
    assert.deepEqual(parseYmd("2026-11-28"), { y: 2026, m: 11, d: 28, key: "2026-11-28" });
    assert.deepEqual(parseYmd("28/11/2026"), { y: 2026, m: 11, d: 28, key: "2026-11-28" });
    assert.deepEqual(parseYmd("2026-11-28T08:00:00Z"), { y: 2026, m: 11, d: 28, key: "2026-11-28" });
  });

  it("rejects invalid calendar dates that JS Date would silently roll over", () => {
    assert.equal(parseYmd("2026-02-30"), null);
    assert.equal(parseYmd("2026-04-31"), null);
    assert.equal(parseYmd("2026-13-01"), null);
    assert.equal(parseYmd("2026-00-10"), null);
    assert.equal(parseYmd("31/04/2026"), null);
    assert.equal(parseYmd("30/02/2026"), null);
    assert.equal(parseYmd(""), null);
    assert.equal(parseYmd("not-a-date"), null);
  });

  it("handles leap years accurately", () => {
    assert.deepEqual(parseYmd("2024-02-29"), { y: 2024, m: 2, d: 29, key: "2024-02-29" });
    assert.deepEqual(parseYmd("29/02/2024"), { y: 2024, m: 2, d: 29, key: "2024-02-29" });
    assert.deepEqual(parseYmd("2000-02-29"), { y: 2000, m: 2, d: 29, key: "2000-02-29" });
    assert.equal(parseYmd("2026-02-29"), null);
    assert.equal(parseYmd("29/02/2026"), null);
    assert.equal(parseYmd("2100-02-29"), null);
  });
});

describe("WeekendCalendarGrid weekendBucketForDate grouping", () => {
  it("groups Saturday, Sunday, and mid-week fixtures into the correct weekendKey", () => {
    const sat = weekendBucketForDate(2026, 11, 28);
    assert.equal(sat.dayRole, "sat");
    assert.equal(sat.weekendKey, "2026-11-28");

    const sun = weekendBucketForDate(2026, 11, 29);
    assert.equal(sun.dayRole, "sun");
    assert.equal(sun.weekendKey, "2026-11-28");

    const wed = weekendBucketForDate(2026, 11, 25);
    assert.equal(wed.dayRole, "weekday");
    assert.equal(wed.weekendKey, "2026-11-28");
  });

  it("handles month boundaries across Saturday and Sunday cleanly", () => {
    const satJan31 = weekendBucketForDate(2026, 1, 31);
    const sunFeb1 = weekendBucketForDate(2026, 2, 1);
    assert.equal(satJan31.dayRole, "sat");
    assert.equal(sunFeb1.dayRole, "sun");
    assert.equal(satJan31.weekendKey, "2026-01-31");
    assert.equal(sunFeb1.weekendKey, "2026-01-31");

    const sunMay31 = weekendBucketForDate(2026, 5, 31);
    assert.equal(sunMay31.dayRole, "sun");
    assert.equal(sunMay31.weekendKey, "2026-05-30");
  });
});
