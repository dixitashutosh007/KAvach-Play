import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  OTP_RATE_LIMIT_MAX_ATTEMPTS,
  OTP_RATE_LIMIT_WINDOW_MS,
  OTP_RESEND_COOLDOWN_SECONDS,
  checkAndConsumeOtpRateLimit,
  computeRemainingCooldown,
  formatPhoneE164,
  mapPhoneAuthError,
} from "../lib/phone-otp.ts";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, v);
    },
    clear() {
      map.clear();
    },
  };
}

test("formatPhoneE164 normalizes local and international numbers", () => {
  assert.equal(formatPhoneE164("98765 43210"), "+919876543210");
  assert.equal(formatPhoneE164(" +1 415-555-0100 "), "+14155550100");
  assert.equal(formatPhoneE164("   "), "");
});

test("computeRemainingCooldown computes seconds accurately and clamps at 0", () => {
  assert.equal(OTP_RESEND_COOLDOWN_SECONDS, 30);
  const now = 1_700_000_000_000;
  assert.equal(computeRemainingCooldown(now + 30_000, now), 30);
  assert.equal(computeRemainingCooldown(now + 1_200, now), 2);
  assert.equal(computeRemainingCooldown(now, now), 0);
  assert.equal(computeRemainingCooldown(now - 5_000, now), 0);
  assert.equal(computeRemainingCooldown(null, now), 0);
});

test("checkAndConsumeOtpRateLimit enforces limit across initial send, resends, and Back/storage clears", () => {
  const storage = makeMemoryStorage();
  let mem = { attempts: 0, firstAttemptTime: 0 };
  const t0 = 1_700_000_000_000;

  for (let i = 1; i <= OTP_RATE_LIMIT_MAX_ATTEMPTS; i++) {
    const res = checkAndConsumeOtpRateLimit(storage, mem, t0 + i * 1000);
    assert.equal(res.allowed, true);
    mem = res.nextState;
  }

  // Even if localStorage is cleared (or Back is clicked), in-memory state still blocks 4th attempt
  storage.clear();
  const blocked = checkAndConsumeOtpRateLimit(storage, mem, t0 + 10_000);
  assert.equal(blocked.allowed, false);
  assert.match(blocked.error || "", /15 minutes/i);

  // After 15-minute window expires, attempts reset
  const reset = checkAndConsumeOtpRateLimit(storage, mem, t0 + OTP_RATE_LIMIT_WINDOW_MS + 5_000);
  assert.equal(reset.allowed, true);
  assert.equal(reset.nextState.attempts, 1);
});

test("mapPhoneAuthError returns safe user-friendly messages", () => {
  assert.match(
    mapPhoneAuthError({ code: "auth/too-many-requests" }, "resend"),
    /Firebase SMS limit reached/i,
  );
  assert.match(
    mapPhoneAuthError({ code: "auth/code-expired" }, "verify"),
    /expired/i,
  );
  assert.match(
    mapPhoneAuthError({ code: "auth/invalid-verification-code" }, "verify"),
    /Invalid OTP/i,
  );
  assert.equal(
    mapPhoneAuthError({ message: "raw internal stack detail" }, "resend"),
    "Failed to resend OTP. Please try again.",
  );
});

test("PhoneLoginForm keeps recaptcha-container mounted across both views and cleans up on unmount", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "components/PhoneLoginForm.tsx"), "utf8");
  assert.match(src, /<div id="recaptcha-container" \/>\s*\n\s*\{!confirmationResult \?/);
  assert.match(src, /recaptchaVerifier\.clear\?\.\(\)/);
});
