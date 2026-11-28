export const OTP_RESEND_COOLDOWN_SECONDS = 30;
export const OTP_RATE_LIMIT_KEY = "otp_rate_limit";
export const OTP_RATE_LIMIT_MAX_ATTEMPTS = 3;
export const OTP_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

export interface OtpRateLimitState {
  attempts: number;
  firstAttemptTime: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Formats a user-entered phone number into E.164 (defaults to +91 when no country prefix is supplied).
 */
export function formatPhoneE164(raw: string): string {
  const cleaned = raw.trim().replace(/[\s-]+/g, "");
  if (!cleaned) return "";
  return cleaned.startsWith("+") ? cleaned : `+91${cleaned}`;
}

/**
 * Computes remaining whole seconds for a resend cooldown timestamp.
 */
export function computeRemainingCooldown(cooldownUntilMs: number | null, nowMs: number = Date.now()): number {
  if (cooldownUntilMs === null || !Number.isFinite(cooldownUntilMs)) return 0;
  return Math.max(0, Math.ceil((cooldownUntilMs - nowMs) / 1000));
}

function readStoredRateLimit(storage: StorageLike | null | undefined, nowMs: number): OtpRateLimitState {
  const fallback: OtpRateLimitState = { attempts: 0, firstAttemptTime: nowMs };
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(OTP_RATE_LIMIT_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<OtpRateLimitState>;
    const attempts =
      typeof parsed.attempts === "number" && Number.isFinite(parsed.attempts) && parsed.attempts >= 0
        ? Math.floor(parsed.attempts)
        : 0;
    const firstAttemptTime =
      typeof parsed.firstAttemptTime === "number" && Number.isFinite(parsed.firstAttemptTime)
        ? parsed.firstAttemptTime
        : nowMs;
    return { attempts, firstAttemptTime };
  } catch {
    return fallback;
  }
}

/**
 * Checks and consumes one OTP send/resend attempt against both `storage` and an
 * in-memory state so Back navigation or storage errors cannot bypass the client
 * rate limit within the active session. Firebase Auth remains authoritative.
 */
export function checkAndConsumeOtpRateLimit(
  storage: StorageLike | null | undefined,
  memoryState: OtpRateLimitState,
  nowMs: number = Date.now(),
): {
  allowed: boolean;
  nextState: OtpRateLimitState;
  remainingAttempts: number;
  error?: string;
} {
  const stored = readStoredRateLimit(storage, nowMs);

  const storedActive = nowMs - stored.firstAttemptTime <= OTP_RATE_LIMIT_WINDOW_MS;
  const memActive = nowMs - memoryState.firstAttemptTime <= OTP_RATE_LIMIT_WINDOW_MS;

  let attempts = 0;
  let firstAttemptTime = nowMs;

  if (storedActive && memActive) {
    attempts = Math.max(stored.attempts, memoryState.attempts);
    firstAttemptTime = Math.min(stored.firstAttemptTime, memoryState.firstAttemptTime);
  } else if (storedActive) {
    attempts = stored.attempts;
    firstAttemptTime = stored.firstAttemptTime;
  } else if (memActive) {
    attempts = memoryState.attempts;
    firstAttemptTime = memoryState.firstAttemptTime;
  }

  if (attempts >= OTP_RATE_LIMIT_MAX_ATTEMPTS) {
    const state: OtpRateLimitState = { attempts, firstAttemptTime };
    return {
      allowed: false,
      nextState: state,
      remainingAttempts: 0,
      error: "Maximum OTP attempts reached. Please try again after 15 minutes.",
    };
  }

  const nextState: OtpRateLimitState = {
    attempts: attempts + 1,
    firstAttemptTime,
  };

  if (storage) {
    try {
      storage.setItem(OTP_RATE_LIMIT_KEY, JSON.stringify(nextState));
    } catch {
      // Ignore storage write errors; in-memory state still enforces the limit for this session.
    }
  }

  return {
    allowed: true,
    nextState,
    remainingAttempts: Math.max(0, OTP_RATE_LIMIT_MAX_ATTEMPTS - nextState.attempts),
  };
}

/**
 * Maps Firebase Phone Auth errors into safe, user-friendly messages without exposing internals.
 */
export function mapPhoneAuthError(err: unknown, context: "send" | "resend" | "verify"): string {
  const code = typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : "";
  const msg = typeof (err as { message?: unknown })?.message === "string" ? (err as { message: string }).message : "";

  if (code === "auth/operation-not-allowed" && msg.toLowerCase().includes("region")) {
    return "Registration blocked. SMS for this region is not enabled in the Firebase console. Admins: Please go to Firebase Authentication -> Settings -> SMS Region Policy and allow SMS for this country code.";
  }
  if (code === "auth/too-many-requests") {
    return "Too many requests sent. Firebase SMS limit reached. Please try again later or use Google Sign-in as an alternative.";
  }
  if (code === "auth/invalid-phone-number") {
    return "Please enter a valid mobile number.";
  }
  if (code === "auth/captcha-check-failed" || code === "auth/missing-client-identifier") {
    return "Verification check failed. Please try again.";
  }
  if (code === "auth/network-request-failed") {
    return "Network error. Please check your connection and try again.";
  }
  if (code === "auth/code-expired") {
    return "This OTP has expired. Please request a new OTP.";
  }
  if (code === "auth/invalid-verification-code") {
    return "Invalid OTP. Please check the code and try again.";
  }

  if (context === "verify") {
    return "Invalid or expired OTP. Please try again or request a new OTP.";
  }
  if (context === "resend") {
    return "Failed to resend OTP. Please try again.";
  }
  return "Failed to send OTP. Please try again.";
}
