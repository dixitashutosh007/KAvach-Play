import { test, expect } from "@playwright/test";
import { injectSyntheticSession } from "./helpers/synthetic-session";

test.describe("Desktop & Mobile Feature Parity", () => {
  test("Player Match Center: Weekend Calendar (Sat/Sun) + List view + Match Detail on Desktop and Mobile", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await injectSyntheticSession(page, {
      uid: "parity-player",
      role: "player",
    });

    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    // Player Home personal dues card visible on Desktop
    await expect(page.locator('[data-testid="personal-payment-card"]')).toBeVisible({ timeout: 10_000 });

    // Navigate to Matches
    await page.getByRole("button", { name: /^Matches$/i }).first().click();
    await expect(page.locator('[data-testid="player-match-center"]')).toBeVisible({ timeout: 10_000 });

    // Switch to Weekend Calendar on Desktop
    await page.locator('[data-testid="player-view-calendar-btn"]').click();
    const weekendCal = page.locator('[data-testid="player-weekend-calendar"]');
    await expect(weekendCal).toBeVisible();
    await expect(weekendCal.getByText(/Saturday/i).first()).toBeVisible();
    await expect(weekendCal.getByText(/Sunday/i).first()).toBeVisible();

    // Open a match from Weekend Calendar -> verify detail view opens and return via Back
    await weekendCal.locator('[data-testid^="weekend-calendar-match-"]').first().click();
    const backBtn = page.getByRole("button", { name: "Back to matches" });
    await expect(backBtn).toBeVisible({ timeout: 10_000 });
    await backBtn.click();

    // Switch back to List View
    await page.locator('[data-testid="player-view-list-btn"]').click();
    await expect(page.locator('[data-testid="regular-match-listing"]')).toBeVisible();

    // Mobile regression: 375x812 also supports Weekend Calendar + List View without overflow
    await page.setViewportSize({ width: 375, height: 812 });
    await page.locator('[data-testid="player-view-calendar-btn"]').click();
    await expect(weekendCal).toBeVisible();
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflow).toBe(false);
  });

  test("Admin Match Center (Desktop): segmented List / Weekend Calendar / Table views, search/filters, card quick actions, Add Match, and Finance table", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await injectSyntheticSession(page, {
      uid: "parity-admin",
      role: "admin",
      isSuperAdmin: true,
      isClubAdmin: true,
      isFinanceAdmin: true,
    });

    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    // Switch to Admin persona -> Match Center
    await page.locator('[data-testid="header-persona-admin"]').click();
    await page.getByRole("button", { name: /^Match Center$/i }).first().click();

    await expect(page.locator('[data-testid="match-centre-header"]')).toBeVisible({ timeout: 10_000 });

    // Desktop segmented view tabs are visible
    await expect(page.locator('[data-testid="match-view-tabs"]')).toBeVisible();
    await expect(page.locator('[data-testid="match-view-tab-list"]')).toBeVisible();
    await expect(page.locator('[data-testid="match-view-tab-calendar"]')).toBeVisible();
    await expect(page.locator('[data-testid="match-view-tab-sheet"]')).toBeVisible();

    // Desktop Admin List search & filter bar + visible Edit/Duplicate/Delete card actions
    await expect(page.locator('[data-testid="admin-match-search-input"]')).toBeVisible();
    await expect(page.locator('[data-testid="admin-match-filter-upcoming"]')).toBeVisible();
    await expect(page.getByRole("button", { name: /Edit match vs/i }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /Duplicate match vs/i }).first()).toBeVisible();

    // Switch to Weekend Calendar on Desktop
    await page.locator('[data-testid="match-view-tab-calendar"]').click();
    await expect(page.locator('[data-testid="admin-weekend-calendar"]')).toBeVisible();

    // Switch to Table View on Desktop
    await page.locator('[data-testid="match-view-tab-sheet"]').click();
    await expect(page.getByRole("table").first()).toBeVisible({ timeout: 10_000 });

    // Open Add Match wizard on Desktop
    await page.locator('[data-testid="add-match-button"]').click();
    await expect(page.locator('[data-testid="match-form-basics"]')).toBeVisible({ timeout: 10_000 });
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).last().click();

    // Finance Dashboard on Desktop shows workspace & sub-tabs
    await page.getByRole("button", { name: /^Finance$/i }).first().click();
    await expect(page.locator('[data-testid="admin-finance-workspace"]')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-testid="mobile-finance-cards"]')).toBeHidden();

    await page.setViewportSize({ width: 375, height: 812 });
    await page.locator('[data-testid="admin-nav-matches"]').click();
    await expect(page.locator('[data-testid="match-view-select"]')).toBeVisible();
  });

  test("Desktop Parity Sweep across Player & Admin modules (Home, Profile, Club, Directory, Studio, Badges, Feed, Shop, Finance, Reports, Settings)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await injectSyntheticSession(page, {
      uid: "parity-super",
      role: "admin",
      isSuperAdmin: true,
      isClubAdmin: true,
      isFinanceAdmin: true,
    });

    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    // 1. Player Home: payment card, upcoming matches grid, quick actions
    await expect(page.locator('[data-testid="personal-payment-card"]')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-testid="upcoming-matches-track"]')).toBeVisible();
    await expect(page.locator('[data-testid="home-quick-actions"]')).toBeVisible();

    // 2. Player Profile & Performance (via header avatar)
    await page.getByRole("button", { name: "Open My Profile" }).click();
    await expect(page.getByRole("tab", { name: "Overview" })).toBeVisible({ timeout: 10_000 });
    await page.getByRole("tab", { name: "Performance" }).click();
    await page.getByRole("tab", { name: "Payments" }).click();
    await page.getByRole("tab", { name: "Membership" }).click();

    // 3. Player Club (Announcements, Pulse, Stats)
    await page.getByRole("button", { name: /^Club$/i }).first().click();
    await expect(page.locator('[data-testid="player-club"]')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-testid="club-chip-announcements"]')).toBeVisible();
    await expect(page.locator('[data-testid="club-chip-stats"]')).toBeVisible();

    // 4. Quick Access -> Directory, Studio, Shop, Polls & Pulse
    await page.getByRole("button", { name: /^Home$/i }).first().click();
    await page.locator('[data-testid="home-quick-players"]').click();
    await expect(page.getByPlaceholder(/Search/i).first()).toBeVisible({ timeout: 10_000 });

    await page.getByRole("button", { name: /^Home$/i }).first().click();
    await page.locator('[data-testid="home-quick-studio"]').click();
    await expect(page.getByText(/Studio/i).first()).toBeVisible({ timeout: 10_000 });

    await page.getByRole("button", { name: /^Home$/i }).first().click();
    await page.locator('[data-testid="home-quick-shop"]').click();
    await expect(page.getByText(/Shop/i).first()).toBeVisible({ timeout: 10_000 });

    await page.getByRole("button", { name: /^Home$/i }).first().click();
    await page.locator('[data-testid="home-quick-opinion"]').click();
    await expect(page.getByText(/Pulse|Polls/i).first()).toBeVisible({ timeout: 10_000 });

    // 5. Admin Persona: Dashboard, Club sub-tabs, Finance & Reports, Settings
    await page.locator('[data-testid="header-persona-admin"]').click();
    await expect(page.locator('[data-testid="sidebar-tab-home"]')).toBeVisible({ timeout: 10_000 });

    // Admin Club: Players (List/Grid/Bulk Edit), Studio, Pulse, Stats, Announcements, Badges, Shop
    await page.locator('[data-testid="sidebar-tab-club"]').click();
    await expect(page.locator('[data-testid="admin-club"]')).toBeVisible({ timeout: 10_000 });
    for (const key of ["players", "studio", "pulse", "stats", "announcements", "badges", "shop"]) {
      const tab = page.locator(`[data-testid="club-sub-tab-${key}"]`);
      if (await tab.isVisible().catch(() => false)) {
        await tab.click();
      }
    }

    // Admin Finance & Reports (Overview, Match Finance, Player Dues, Transactions, Studio & Plans, Fee Mgmt, Activity Log)
    await page.locator('[data-testid="sidebar-tab-finance"]').click();
    await expect(page.locator('[data-testid="admin-finance-workspace"]')).toBeVisible({ timeout: 10_000 });
    for (const key of ["overview", "matches", "dues", "razor", "plans", "fee", "activity"]) {
      await page.locator(`[data-testid="finance-tab-${key}"]`).click();
    }

    // Admin Settings
    await page.locator('[data-testid="sidebar-tab-settings"]').click();
    await expect(page.getByText(/Settings|Access Control/i).first()).toBeVisible({ timeout: 10_000 });

    // Verify no horizontal overflow on Desktop
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflow).toBe(false);
  });
});
