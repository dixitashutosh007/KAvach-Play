import { test, expect, Page } from "@playwright/test";

async function installPhoneAuthMock(
  page: Page,
  options: {
    failResendOnAttempt?: number;
    delayAttempt?: number;
    delayMs?: number;
    failVerifyCode?: string;
    failSendWithTooManyRequestsOnAttempt?: number;
  } = {},
) {
  await page.addInitScript((opts) => {
    window.localStorage.removeItem("otp_rate_limit");
    (window as any).__PHONE_MOCK_STATE__ = {
      sendCalls: [] as string[],
      confirmCalls: [] as Array<{ generation: number; code: string }>,
    };

    (window as any).__KAVACH_PHONE_AUTH_MOCK__ = {
      createRecaptchaVerifier: () => ({
        type: "recaptcha",
        verify: async () => "mock-recaptcha-token",
        clear: () => {},
      }),
      signInWithPhoneNumber: async (_auth: unknown, phoneNumber: string) => {
        const state = (window as any).__PHONE_MOCK_STATE__;
        const attempt = state.sendCalls.length + 1;
        state.sendCalls.push(phoneNumber);

        if (opts.delayAttempt === attempt && opts.delayMs) {
          await new Promise((r) => setTimeout(r, opts.delayMs));
        }

        if (opts.failSendWithTooManyRequestsOnAttempt === attempt) {
          const err: any = new Error("Too many requests");
          err.code = "auth/too-many-requests";
          throw err;
        }

        if (opts.failResendOnAttempt === attempt) {
          const err: any = new Error("Network failure during resend");
          err.code = "auth/network-request-failed";
          throw err;
        }

        const generation = attempt;
        return {
          verificationId: `mock-vid-${generation}`,
          confirm: async (code: string) => {
            state.confirmCalls.push({ generation, code });
            if (opts.failVerifyCode) {
              const err: any = new Error("OTP error");
              err.code = opts.failVerifyCode;
              throw err;
            }
            return { user: { uid: "mock-phone-uid" } };
          },
        };
      },
    };
  }, options);
}

test.describe("Phone Login Resend OTP (Mocked Firebase Auth — no real SMS)", () => {
  test("1-4: Initial send, 30s disabled cooldown, countdown expiry, resend replaces ConfirmationResult", async ({
    page,
  }) => {
    await page.clock.install();
    await installPhoneAuthMock(page);
    await page.goto("/");

    await page.locator('[data-testid="phone-input"]').fill("9876543210");
    await page.locator('[data-testid="send-otp-btn"]').click();

    const resendBtn = page.locator('[data-testid="resend-otp-btn"]');
    await expect(resendBtn).toBeVisible({ timeout: 10_000 });
    await expect(resendBtn).toBeDisabled();
    await expect(resendBtn).toContainText("30s");

    // Advance 30s so countdown reaches 0 and enables Resend OTP
    await page.clock.runFor(31_000);
    await expect(resendBtn).toBeEnabled();
    await expect(resendBtn).toHaveText(/Resend OTP/);

    // Click Resend OTP -> replaces ConfirmationResult & resets cooldown to 30s
    await resendBtn.click();
    await expect(page.locator('[data-testid="otp-status"]')).toContainText("+919876543210");
    await expect(resendBtn).toBeDisabled();
    await expect(resendBtn).toContainText("30s");

    // Verify OTP uses the NEW (generation 2) ConfirmationResult
    await page.locator('[data-testid="otp-input"]').fill("654321");
    await page.locator('[data-testid="verify-otp-btn"]').click();

    const state = await page.evaluate(() => (window as any).__PHONE_MOCK_STATE__);
    expect(state.sendCalls).toEqual(["+919876543210", "+919876543210"]);
    expect(state.confirmCalls).toEqual([{ generation: 2, code: "654321" }]);
  });

  test("5: Failed resend retains usable previous ConfirmationResult", async ({ page }) => {
    await page.clock.install();
    await installPhoneAuthMock(page, { failResendOnAttempt: 2 });
    await page.goto("/");

    await page.locator('[data-testid="phone-input"]').fill("9876543210");
    await page.locator('[data-testid="send-otp-btn"]').click();

    const resendBtn = page.locator('[data-testid="resend-otp-btn"]');
    await expect(resendBtn).toBeVisible({ timeout: 10_000 });
    await page.clock.runFor(31_000);
    await expect(resendBtn).toBeEnabled();

    // Resend fails -> shows error, keeps previous generation-1 ConfirmationResult usable
    await resendBtn.click();
    await expect(page.locator('[data-testid="otp-error"]')).toContainText(/Network error/i);

    await page.locator('[data-testid="otp-input"]').fill("111222");
    await page.locator('[data-testid="verify-otp-btn"]').click();

    const state = await page.evaluate(() => (window as any).__PHONE_MOCK_STATE__);
    expect(state.confirmCalls).toEqual([{ generation: 1, code: "111222" }]);
  });

  test("6: Duplicate resend clicks while in-flight only send once", async ({ page }) => {
    await page.clock.install();
    await installPhoneAuthMock(page, { delayAttempt: 2, delayMs: 800 });
    await page.goto("/");

    await page.locator('[data-testid="phone-input"]').fill("9876543210");
    await page.locator('[data-testid="send-otp-btn"]').click();
    await page.clock.runFor(31_000);

    const resendBtn = page.locator('[data-testid="resend-otp-btn"]');
    await expect(resendBtn).toBeEnabled();

    await resendBtn.click();
    await expect(resendBtn).toBeDisabled();
    await resendBtn.click({ force: true });
    await page.clock.runFor(1_000);

    await expect(page.locator('[data-testid="otp-status"]')).toBeVisible();
    const state = await page.evaluate(() => (window as any).__PHONE_MOCK_STATE__);
    expect(state.sendCalls.length).toBe(2);
  });

  test("7 & 8: Rate limit applies across Back navigation and Back clears stale OTP state", async ({
    page,
  }) => {
    await page.clock.install();
    await installPhoneAuthMock(page);
    await page.goto("/");

    // Attempt 1 (initial send)
    await page.locator('[data-testid="phone-input"]').fill("9876543210");
    await page.locator('[data-testid="send-otp-btn"]').click();
    await expect(page.locator('[data-testid="otp-input"]')).toBeVisible({ timeout: 10_000 });
    await page.locator('[data-testid="otp-input"]').fill("999999");

    // Back clears stale OTP and lets user change phone number
    await page.locator('[data-testid="otp-back-btn"]').click();
    await expect(page.locator('[data-testid="phone-input"]')).toBeVisible();

    // Attempt 2 (new number)
    await page.locator('[data-testid="phone-input"]').fill("9876500000");
    await page.locator('[data-testid="send-otp-btn"]').click();
    await expect(page.locator('[data-testid="otp-input"]')).toHaveValue("");

    // Attempt 3 (resend after 30s)
    await page.clock.runFor(31_000);
    await page.locator('[data-testid="resend-otp-btn"]').click();
    await expect(page.locator('[data-testid="otp-status"]')).toBeVisible();

    // Attempt 4 (Back + Send OTP) -> blocked by rate limit (max 3)
    await page.locator('[data-testid="otp-back-btn"]').click();
    await page.locator('[data-testid="send-otp-btn"]').click();
    await expect(page.locator('[data-testid="otp-error"]')).toContainText(/15 minutes/i);

    const state = await page.evaluate(() => (window as any).__PHONE_MOCK_STATE__);
    expect(state.sendCalls.length).toBe(3);
  });

  test("9 & 10: Expired OTP error handling and Mobile 360x800 usability", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.clock.install();
    await installPhoneAuthMock(page, { failVerifyCode: "auth/code-expired" });
    await page.goto("/");

    await page.locator('[data-testid="phone-input"]').fill("9876543210");
    await page.locator('[data-testid="send-otp-btn"]').click();

    await page.locator('[data-testid="otp-input"]').fill("123456");
    await page.locator('[data-testid="verify-otp-btn"]').click();
    await expect(page.locator('[data-testid="otp-error"]')).toContainText(/expired/i);

    // User stays on OTP screen and can still resend after cooldown
    await page.clock.runFor(31_000);
    const resendBtn = page.locator('[data-testid="resend-otp-btn"]');
    await expect(resendBtn).toBeEnabled();

    // Mobile touch targets >= 44px and no horizontal overflow
    const box = await resendBtn.boundingBox();
    expect(box && box.height >= 44).toBe(true);
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflow).toBe(false);
  });
});
