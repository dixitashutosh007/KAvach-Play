/**
 * Dues report / table and Player of the Weekend tweaks (2026-11-29).
 * Pure logic is imported from production modules; layout decisions are asserted on the source.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { isLateFeeExemption, isRecordedLateFee } from "../lib/payment-decision.ts";

const src = (f) => fs.readFileSync(f, "utf8");
const dues = src("components/DuesAndRemindersTab.tsx");

describe("Dues report", () => {
  it("has no Email Templates / Settings link and no bulk email reminder", () => {
    assert.doesNotMatch(dues, /Email Templates \(Settings\)|finance-email-templates-shortcut|onNavigateToSettings/);
    assert.doesNotMatch(dues, /Email Remind All|Email Remind \(/);
    assert.doesNotMatch(src("components/FinanceTab.tsx"), /Settings → Email Settings/);
  });
  it("no email reminder button for any player (owner decision 2026-11-29); WhatsApp stays", () => {
    assert.doesNotMatch(dues, /\/api\/email\/send/);
    const fin = src("components/FinanceTab.tsx");
    assert.doesNotMatch(fin, /Email Remind/);
    assert.doesNotMatch(fin, /"\/api\/email\/send",[\s\S]{0,200}action: "due_reminder"/);
    assert.match(dues, /\/api\/whatsapp\/send/);
  });
  it("total, selection and WhatsApp actions sit on one non-wrapping line", () => {
    const bar = dues.slice(dues.indexOf('data-testid="dues-action-bar"'), dues.indexOf("Copy<span"));
    assert.match(bar, /flex-nowrap[^"]*whitespace-nowrap/);
    assert.doesNotMatch(bar, /flex-wrap /);
    for (const label of ["Total Due:", "Select </span>All (", "WhatsApp<span className=\"hidden sm:inline\"> All"]) assert.ok(bar.includes(label), label);
  });
});

describe("Dues table view", () => {
  it("header and rows share one fixed column template (no auto tracks), so columns align", () => {
    const cols = dues.match(/const DUES_TABLE_COLS = "([^"]+)";/)[1];
    assert.doesNotMatch(cols, /_auto|auto_/);
    assert.equal((dues.match(/className=\{`\$\{DUES_TABLE_COLS\}/g) || []).length, 2, "header + row");
  });
  it("Exempt never creates a second exemption for the same player and match", () => {
    assert.match(dues, /some\(\(f: any\) => f\.playerId === playerId && isLateFeeExemption\(f, matchId\)\)/);
  });
});

describe("Late-fee exemption scoping (UI and server share one exact rule)", () => {
  it("an exemption applies to exactly one player and one match", () => {
    const fees = [
      { playerId: "p1", templateId: "latefee_exempt_m1", title: "Late Fee Exemption:m1" },
    ];
    const exempt = (playerId, matchId) => fees.some((f) => f.playerId === playerId && isLateFeeExemption(f, matchId));
    assert.equal(exempt("p1", "m1"), true);
    assert.equal(exempt("p1", "m12"), false, "not another match whose id contains m1");
    assert.equal(exempt("p1", "m2"), false, "not another match");
    assert.equal(exempt("p2", "m1"), false, "not another player");
    assert.equal(isLateFeeExemption({ ...fees[0], status: "Cancelled" }, "m1"), false, "a cancelled exemption no longer applies");
  });
  it("a recorded late fee blocks only its own match", () => {
    assert.equal(isRecordedLateFee({ templateId: "latefee_m1" }, "m12"), false);
    assert.equal(isRecordedLateFee({ templateId: "latefee_m12_1" }, "m1"), false);
    assert.equal(isRecordedLateFee({ templateId: "latefee_m1_1" }, "m1"), true);
  });
  it("no screen keeps its own substring copy of the rule", () => {
    for (const f of ["components/DuesAndRemindersTab.tsx", "components/FinanceTab.tsx", "components/MatchesTab.tsx"]) {
      const s = src(f);
      assert.doesNotMatch(s, /startsWith\("Late Fee Exemption:"\)\s*&&\s*f\.title\?\.includes\(/, f);
      assert.doesNotMatch(s, /templateId\.includes\(`latefee_/, f);
    }
  });
});

describe("Player of the Weekend: No Player of the Week", () => {
  it("the prompt offers it, with confirmation, and posts noAward", () => {
    const w = src("components/weekend-ops/WeekendPrompts.tsx");
    assert.match(w, /data-testid="weekend-potw-none"[\s\S]*No Player of the Week/);
    assert.match(w, /confirmLabel: "Yes, no award"/);
    assert.match(w, /postJson\("\/api\/admin\/player-of-weekend", \{ weekendId: weekend\.weekendId, noAward: true, source \}\)/);
    assert.match(w, /!data\.potw\.awarded && !data\.potw\.noAward/);
  });
  it("the decision record is server-only (no client Firestore rule opens it)", () => {
    assert.doesNotMatch(src("firestore.rules"), /potwDecisions/);
  });
});
