/**
 * Consolidated UI refinement & Settings optimisation (2026-11-29).
 * Production modules are imported where they are pure (manifest, roster logic, weekend ops);
 * layout decisions are asserted against the component source.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import manifest from "../app/manifest.ts";
import { filterAndSortRoster, selectRosterExport, buildRosterCsv } from "../lib/club-roster.ts";
import { resultsPrompt, lastOccurrence } from "../lib/weekend-ops.ts";
import { evaluateWeeklyActionCentre } from "../lib/action-centre.ts";

const src = (f) => fs.readFileSync(path.resolve(f), "utf8");
const pngSize = (f) => {
  const b = fs.readFileSync(path.resolve(f));
  assert.equal(b.toString("ascii", 1, 4), "PNG", `${f} is a PNG`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

describe("App tile branding: Play + KAvach logo", () => {
  it("manifest names the tile 'Play' and every icon file exists at its declared size", () => {
    const m = manifest();
    assert.equal(m.short_name, "Play");
    assert.equal(m.name, "KAvach Play");
    assert.ok(m.icons.some((i) => i.purpose === "maskable"));
    for (const icon of m.icons) {
      const [w, h] = pngSize(path.join("public", icon.src));
      assert.equal(`${w}x${h}`, icon.sizes, icon.src);
    }
  });
  it("browser and Apple touch icons are provided through Next file conventions", () => {
    assert.deepEqual(pngSize("app/icon.png"), [64, 64]);
    assert.deepEqual(pngSize("app/apple-icon.png"), [180, 180]);
    const layout = src("app/layout.tsx");
    assert.match(layout, /appleWebApp: \{ capable: true, title: "Play"/);
    assert.match(layout, /themeColor: "#A30F2D"/);
  });
  it("the header tile is the KAvach logo + Play wordmark, with the club name as its accessible name", () => {
    const header = src("components/layout/AppHeader.tsx");
    assert.match(header, /src=\{logoUrl \|\| "\/kavach-logo\.png"\}/);
    assert.match(header, /aria-label=\{`\$\{clubName\} Play`\}/);
    assert.match(header, /<PlayWordmark \/>/);
    const mark = src("components/layout/PlayWordmark.tsx");
    assert.match(mark, /aria-hidden="true"/);
    assert.match(mark, /italic/);
    assert.match(mark, /strokeDasharray/); // stitched seam
  });
});

describe("Player Roster: Active by default, status as a secondary control", () => {
  const tab = src("components/PlayersTab.tsx");
  const players = [
    { id: "a", name: "Asha", inviteStatus: "Accepted" },
    { id: "b", name: "Bala", inviteStatus: "Accepted", disabled: true },
  ];
  it("default state is Active and the active filter hides inactive players", () => {
    assert.match(tab, /useState<RosterStatusFilter>\("active"\)/);
    assert.deepEqual(filterAndSortRoster(players, { statusFilter: "active" }).map((p) => p.id), ["a"]);
  });
  it("inactive players remain reachable, searchable and manageable", () => {
    assert.deepEqual(filterAndSortRoster(players, { statusFilter: "inactive", query: "bal" }).map((p) => p.id), ["b"]);
    assert.match(tab, /<option value="inactive">Inactive \(\{rosterSummary\.inactivePlayers\}\)<\/option>/);
    assert.match(tab, /data-testid="roster-status-chip"/);
  });
  it("status control is the last, compact item of the single-line filter row (not a KPI tile)", () => {
    const row = tab.slice(tab.indexOf('data-testid="roster-filter-row"'));
    assert.ok(row.indexOf('data-testid="roster-sort-select"') < row.indexOf('data-testid="roster-status-filter"'));
    assert.doesNotMatch(tab, /kpi-inactive-players/);
    assert.match(tab, /className="grid grid-cols-3 gap-2" data-testid="roster-kpi-cards"/);
  });
});

describe("Settings audit", () => {
  const s = src("components/SettingsTab.tsx");
  it("Google Calendar configuration moved to Match Center: Settings no longer holds, saves or clears it", () => {
    assert.doesNotMatch(s, /googleCalendarId|checkCalendarStatus|Google Calendar Integration|Resync All Matches/);
    const tb = src("components/MatchToolbar.tsx");
    // Same field, same update mechanism, inside the existing collapsed tools section.
    const config = tb.slice(tb.indexOf('data-testid="calendar-config"'));
    assert.ok(tb.indexOf('<details') < tb.indexOf('data-testid="calendar-config"'), "config sits inside the collapsed section");
    assert.match(tb, /await store\.updateAppConfig\(\{ googleCalendarId: pendingId \}\);/);
    assert.match(tb, /if \(!pendingId\) \{/); // empty never saved -> the existing ID is preserved
    assert.match(tb, /body: JSON\.stringify\(\{ action: "status" \}\)/); // Test Connection
    assert.match(config, /Share the calendar with this email/);
    assert.match(config, /data-testid="calendar-config-state"/);
    assert.match(tb, /const canEditConfig = Boolean\(hasAdminClaim\);/); // appConfig writes stay Super Admin only
    for (const id of ["cal-sync", "cal-check", "cal-reset", "cal-view", "cal-export"]) assert.ok(tb.includes(`data-testid="${id}"`), id);
    assert.match(src("app/api/calendar/sync/route.ts"), /action: "resync"/);
  });
  it("email template editor offers only the template a sender reads (receipts); Due Reminder retired 2026-11-29", () => {
    assert.doesNotMatch(s, /Due Reminder|due_reminder/);
    assert.match(s, /const activeTemplateKey = "payment_success" as const;/);
    assert.match(s, /Receipt Confirm/);
    assert.doesNotMatch(s, /Join verification/);
    assert.match(s, /\{ \.\.\.defaultTemplates, \.\.\.\(store\.appConfig\?\.emailTemplates \|\| \{\}\) \}/);
  });
  it("Studio member-card flag is relocated into App Features (same appConfig field)", () => {
    assert.doesNotMatch(s, /Studio Functionality/);
    assert.match(s, /data-testid="feature-toggle-studioMemberCard"[\s\S]*checked=\{isStudioEnabled\}/);
    assert.match(s, /isStudioEnabled,/); // still saved
  });
  it("theme default is labelled truthfully; seed tool is development-only", () => {
    assert.doesNotMatch(s, /Let Users Choose/);
    assert.match(s, /<option value="">KAvach Light \(default\)<\/option>/);
    assert.match(s, /process\.env\.NODE_ENV !== "production" && \(\s*<button\s+type="button"\s+onClick=\{handleSeedData\}/);
  });
  it("no dark-theme tints left that are unreadable on the light theme", () => {
    assert.doesNotMatch(s, /text-amber-200|text-emerald-300|text-red-300|bg-surface-hover0/);
  });
});

describe("Monday match results: existing admin prompts (verified, not duplicated)", () => {
  it("results prompt opens Sunday 19:00 IST and is still due on Monday for a Saturday match without a result", () => {
    // Monday 2026-11-30 10:00 IST
    const monday = Date.parse("2026-11-30T10:00:00+05:30");
    assert.equal(lastOccurrence(monday, 0, 19), Date.parse("2026-11-29T19:00:00+05:30"));
    const match = { id: "m1", date: "2026-11-28", time: "07:00", format: "T20", result: "Pending" };
    const r = resultsPrompt([match], monday, "recurring");
    assert.deepEqual(r.items.map((m) => m.id), ["m1"]);
    assert.deepEqual(resultsPrompt([{ ...match, result: "KAvach Won" }], monday, "recurring").items, []);
  });
  it("Action Centre shows 'Add Results of Weekly Matches' as overdue on Monday until results exist", () => {
    const monday = Date.parse("2026-11-30T10:00:00+05:30");
    const match = { id: "m1", date: "2026-11-28", time: "07:00", format: "T20", result: "Pending" };
    const item = (matches) =>
      evaluateWeeklyActionCentre({ nowMs: monday, mode: "recurring", matches, squadCountByMatchId: { m1: 11 } }, 0)
        .currentWeek.actions.filter((a) => a.id === "add_results");
    const due = item([match]);
    assert.equal(due.length, 1, "exactly one results action (no duplicate reminder)");
    assert.equal(due[0].isDue, true);
    assert.equal(due[0].completed, false);
    assert.equal(item([{ ...match, result: "KAvach Won" }])[0].completed, true);
  });
});

describe("QA remediation for b585f3c", () => {
  const players = [
    { id: "a", name: "Asha", inviteStatus: "Accepted" },
    { id: "b", name: "Bala", inviteStatus: "Accepted", disabled: true },
    { id: "c", name: "Chetan", inviteStatus: "Accepted", isStudioMember: true },
  ];
  it("QA-02 export defaults to ALL players (incl. inactive); 'view' exports exactly what is shown", () => {
    const all = selectRosterExport(players);
    assert.deepEqual(all.map((p) => p.id).sort(), ["a", "b", "c"]);
    const visible = filterAndSortRoster(players, { statusFilter: "active" });
    assert.deepEqual(selectRosterExport(players, "view", visible).map((p) => p.id), visible.map((p) => p.id));
    const csv = buildRosterCsv(all).trim().split("\n");
    assert.equal(csv.length, 1 + 3, "header + one row per exported player");
    assert.ok(csv.some((l) => l.includes("Bala") && /Inactive/.test(l)), "inactive player is in the default export");
    const tab = src("components/PlayersTab.tsx");
    assert.match(tab, /const rows = selectRosterExport\(store\.players, scope, displayPlayers\);/);
    assert.match(tab, /Exported all \$\{rows\.length\} player\(s\)/);
    assert.match(tab, /data-testid="roster-export-all"[\s\S]*data-testid="roster-export-view"/);
    assert.doesNotMatch(tab, /buildRosterCsv\(displayPlayers\)/);
    assert.match(tab, /<BulkEditTable store=\{store\} players=\{displayPlayers\} \/>/); // table view unchanged
  });
  it("QA-01 header: compact brand and icon-only persona switch below 440px; badge overlays", () => {
    const h = src("components/layout/AppHeader.tsx");
    assert.match(h, /text-base min-\[360px\]:text-lg min-\[390px\]:text-xl sm:text-2xl/);
    assert.match(h, /<span className="hidden min-\[440px\]:inline">Player<\/span>/);
    assert.match(h, /<span className="hidden min-\[440px\]:inline">Admin<\/span>/);
    assert.match(h, /aria-label="Switch to Player view"/);
    assert.match(h, /data-testid="header-persona-pending"[\s\S]*absolute -top-1 -right-1/);
    assert.match(h, /min-w-0 flex-1 flex items-center gap-2 overflow-hidden/);
  });
  it("QA-03 wordmark and app icon use approved palette colours only", () => {
    const mark = src("components/layout/PlayWordmark.tsx");
    const colours = new Set((mark.match(/#[0-9A-Fa-f]{6}/g) || []).map((c) => c.toUpperCase()));
    assert.deepEqual([...colours].sort(), ["#A30F2D", "#D51F43", "#D6A52B"]);
    assert.doesNotMatch(mark, /text-scarlet|text-deep-wine/);
    const gen = src("scripts/generate-app-icons.cjs");
    const iconColours = new Set((gen.match(/#[0-9A-Fa-f]{6}/g) || []).map((c) => c.toUpperCase()));
    for (const c of iconColours) assert.ok(["#A30F2D", "#D51F43", "#D6A52B"].includes(c), c);
  });
  it("QA-04 filter row shows a 'more filters' control on overflow; status strip is outside the scroller", () => {
    const tab = src("components/PlayersTab.tsx");
    assert.match(tab, /data-testid="roster-more-filters"[\s\S]{0,200}aria-label="Show more filters, including active and inactive players"/);
    const row = tab.indexOf('data-testid="roster-filter-row"');
    const rowEnd = tab.indexOf("{filterRowHasMore && (", row);
    const chip = tab.indexOf('data-testid="roster-status-chip"');
    assert.ok(row > 0 && rowEnd > row && chip > rowEnd, "chip renders after (not inside) the scrolling row");
  });
  it("Razorpay: order API returns the key it used and checkouts prefer it", () => {
    const route = src("app/api/razorpay/order/route.ts");
    assert.equal((route.match(/keyId: finalKeyId,/g) || []).length, 6);
    for (const f of ["components/MatchesTab.tsx", "components/FinanceTab.tsx", "components/StudioTab.tsx"]) assert.match(src(f), /key: data\.keyId \|\| rzpId,/, f);
    assert.match(src("components/shop/PlayerShop.tsx"), /const key = data\.keyId \|\| store\.appConfig\?\.razorpayKeyId/);
  });
});
