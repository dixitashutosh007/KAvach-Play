"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  RecaptchaVerifier,
  signInWithPhoneNumber,
  ConfirmationResult,
  type ApplicationVerifier,
} from "firebase/auth";
import { auth } from "@/lib/firebase";
import { ChevronRight, RotateCcw } from "lucide-react";
import {
  OTP_RESEND_COOLDOWN_SECONDS,
  checkAndConsumeOtpRateLimit,
  computeRemainingCooldown,
  formatPhoneE164,
  mapPhoneAuthError,
  type OtpRateLimitState,
} from "@/lib/phone-otp";

interface PhoneAuthMock {
  signInWithPhoneNumber?: (
    authInstance: unknown,
    phoneNumber: string,
    appVerifier: ApplicationVerifier,
  ) => Promise<ConfirmationResult>;
  createRecaptchaVerifier?: () => ApplicationVerifier & { clear?: () => void };
}

function getPhoneAuthMock(): PhoneAuthMock | undefined {
  if (process.env.NODE_ENV === "production" || typeof window === "undefined") {
    return undefined;
  }
  return (window as unknown as { __KAVACH_PHONE_AUTH_MOCK__?: PhoneAuthMock }).__KAVACH_PHONE_AUTH_MOCK__;
}

export function PhoneLoginForm({
  onOtherOptions,
  themeAccent,
  themeTextAccent,
}: {
  onOtherOptions: () => void;
  themeAccent: string;
  themeTextAccent: string;
}) {
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [confirmationResult, setConfirmationResult] =
    useState<ConfirmationResult | null>(null);
  const [activePhone, setActivePhone] = useState("");
  const [loading, setLoading] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [cooldownUntilMs, setCooldownUntilMs] = useState<number | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  const sendInFlightRef = useRef(false);
  const resendInFlightRef = useRef(false);
  const rateLimitMemoryRef = useRef<OtpRateLimitState>({
    attempts: 0,
    firstAttemptTime: 0,
  });

  const ensureRecaptchaVerifier = useCallback((): ApplicationVerifier => {
    const win = window as unknown as {
      recaptchaVerifier?: (ApplicationVerifier & { clear?: () => void }) | null;
    };
    if (win.recaptchaVerifier) {
      return win.recaptchaVerifier;
    }
    const mock = getPhoneAuthMock();
    if (mock?.createRecaptchaVerifier) {
      const verifier = mock.createRecaptchaVerifier();
      win.recaptchaVerifier = verifier;
      return verifier;
    }
    const verifier = new RecaptchaVerifier(auth, "recaptcha-container", {
      size: "invisible",
    });
    win.recaptchaVerifier = verifier;
    return verifier;
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") {
      try {
        ensureRecaptchaVerifier();
      } catch (err) {
        console.error("Recaptcha init error", err);
      }
    }

    return () => {
      if (typeof window !== "undefined") {
        const win = window as unknown as {
          recaptchaVerifier?: { clear?: () => void } | null;
        };
        if (win.recaptchaVerifier) {
          try {
            win.recaptchaVerifier.clear?.();
          } catch {
            // ignore cleanup errors
          } finally {
            win.recaptchaVerifier = null;
          }
        }
      }
    };
  }, [ensureRecaptchaVerifier]);

  useEffect(() => {
    if (cooldownUntilMs === null) {
      setResendCooldown(0);
      return;
    }
    const sync = () => {
      const remaining = computeRemainingCooldown(cooldownUntilMs, Date.now());
      setResendCooldown(remaining);
      if (remaining <= 0) {
        setCooldownUntilMs(null);
      }
    };
    sync();
    const timer = window.setInterval(sync, 500);
    return () => window.clearInterval(timer);
  }, [cooldownUntilMs]);

  const initiatePhoneSignIn = async (formattedPhone: string) => {
    const appVerifier = ensureRecaptchaVerifier();
    const mock = getPhoneAuthMock();
    if (mock?.signInWithPhoneNumber) {
      return mock.signInWithPhoneNumber(auth, formattedPhone, appVerifier);
    }
    return signInWithPhoneNumber(auth, formattedPhone, appVerifier);
  };

  const requestOTP = async (e: React.FormEvent) => {
    e.preventDefault();
    const formattedPhone = formatPhoneE164(phone);
    if (!formattedPhone || sendInFlightRef.current || loading) return;

    setError("");
    setStatusMessage("");

    const limit = checkAndConsumeOtpRateLimit(
      typeof window !== "undefined" ? window.localStorage : null,
      rateLimitMemoryRef.current,
    );
    rateLimitMemoryRef.current = limit.nextState;
    if (!limit.allowed) {
      setError(limit.error || "Maximum OTP attempts reached. Please try again later.");
      return;
    }

    sendInFlightRef.current = true;
    setLoading(true);
    try {
      const result = await initiatePhoneSignIn(formattedPhone);
      setConfirmationResult(result);
      setActivePhone(formattedPhone);
      setOtp("");
      setCooldownUntilMs(Date.now() + OTP_RESEND_COOLDOWN_SECONDS * 1000);
      setResendCooldown(OTP_RESEND_COOLDOWN_SECONDS);
    } catch (err: unknown) {
      setError(mapPhoneAuthError(err, "send"));
    } finally {
      sendInFlightRef.current = false;
      setLoading(false);
    }
  };

  const resendOTP = async () => {
    if (
      !confirmationResult ||
      !activePhone ||
      resendInFlightRef.current ||
      isResending ||
      loading ||
      resendCooldown > 0
    ) {
      return;
    }

    setError("");
    setStatusMessage("");

    const limit = checkAndConsumeOtpRateLimit(
      typeof window !== "undefined" ? window.localStorage : null,
      rateLimitMemoryRef.current,
    );
    rateLimitMemoryRef.current = limit.nextState;
    if (!limit.allowed) {
      setError(limit.error || "Maximum OTP attempts reached. Please try again later.");
      return;
    }

    resendInFlightRef.current = true;
    setIsResending(true);
    try {
      const newResult = await initiatePhoneSignIn(activePhone);
      setConfirmationResult(newResult);
      setOtp("");
      setCooldownUntilMs(Date.now() + OTP_RESEND_COOLDOWN_SECONDS * 1000);
      setResendCooldown(OTP_RESEND_COOLDOWN_SECONDS);
      setStatusMessage(`A new OTP has been sent to ${activePhone}.`);
    } catch (err: unknown) {
      // Keep the existing confirmationResult intact if resend fails.
      setError(mapPhoneAuthError(err, "resend"));
    } finally {
      resendInFlightRef.current = false;
      setIsResending(false);
    }
  };

  const verifyOTP = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmationResult || !otp.trim() || loading || isResending) return;
    setError("");
    setStatusMessage("");
    setLoading(true);
    try {
      await confirmationResult.confirm(otp.trim());
    } catch (err: unknown) {
      setError(mapPhoneAuthError(err, "verify"));
    } finally {
      setLoading(false);
    }
  };

  const handleBackToPhoneEntry = () => {
    if (loading || isResending) return;
    setConfirmationResult(null);
    setActivePhone("");
    setOtp("");
    setError("");
    setStatusMessage("");
    setCooldownUntilMs(null);
    setResendCooldown(0);
  };

  return (
    <div>
      {/* Keep reCAPTCHA container mounted across both phone entry and OTP verification steps */}
      <div id="recaptcha-container" />

      {!confirmationResult ? (
        <form onSubmit={requestOTP} className="space-y-4 text-left">
          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wider text-text-secondary">
              Mobile Number
            </label>
            <div className="flex bg-surface-hover border border-border rounded-xl focus-within:border-accent transition overflow-hidden">
              <span className="px-3 py-2 flex items-center justify-center text-text-muted border-r border-border text-sm">
                +91
              </span>
              <input
                type="tel"
                data-testid="phone-input"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="9876543210"
                className="w-full min-h-[44px] px-3.5 py-2 bg-transparent text-text-primary text-sm focus:outline-none"
                required
              />
            </div>
          </div>

          {error && (
            <div
              role="alert"
              data-testid="otp-error"
              className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/20 p-2.5 rounded-lg"
            >
              {error}
            </div>
          )}

          <div className="flex gap-2 pt-2">
            <button
              type="button"
              onClick={onOtherOptions}
              data-testid="other-auth-options"
              className="flex-1 min-h-[44px] py-3 px-4 rounded-xl border border-border text-text-primary text-xs font-bold hover:bg-surface-hover transition cursor-pointer text-center"
            >
              Google Sign-In
            </button>
            <button
              type="submit"
              disabled={loading}
              data-testid="send-otp-btn"
              className="flex-1 min-h-[44px] py-3 px-4 rounded-xl bg-accent text-text-accent text-xs font-bold hover:opacity-95 transition shadow-[0_4px_12px_rgba(213,31,67,0.2)] flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: themeAccent, color: themeTextAccent }}
            >
              {loading ? (
                <div className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" />
              ) : (
                <>
                  <span>Send OTP</span>
                  <ChevronRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        </form>
      ) : (
        <form onSubmit={verifyOTP} className="space-y-4 text-left">
          <div className="space-y-1">
            <label className="text-[10px] font-bold uppercase tracking-wider text-text-secondary">
              Enter OTP Sent to {activePhone || `+91${phone}`}
            </label>
            <input
              type="text"
              inputMode="numeric"
              data-testid="otp-input"
              value={otp}
              autoComplete="one-time-code"
              onChange={(e) => setOtp(e.target.value)}
              placeholder="123456"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-surface-hover border border-border text-text-primary text-sm focus:outline-none focus:border-accent transition text-center tracking-widest text-lg font-mono"
              required
            />
          </div>

          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-text-secondary">
              {resendCooldown > 0
                ? `Resend available in ${resendCooldown}s`
                : "Didn\u2019t receive the code?"}
            </span>
            <button
              type="button"
              onClick={resendOTP}
              disabled={resendCooldown > 0 || isResending || loading}
              data-testid="resend-otp-btn"
              className="min-h-[44px] px-2.5 inline-flex items-center gap-1.5 font-bold text-accent hover:underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:no-underline"
            >
              <RotateCcw className={`w-3.5 h-3.5 ${isResending ? "animate-spin" : ""}`} />
              {isResending
                ? "Resending..."
                : resendCooldown > 0
                  ? `Resend OTP (${resendCooldown}s)`
                  : "Resend OTP"}
            </button>
          </div>

          {statusMessage && (
            <div
              role="status"
              data-testid="otp-status"
              className="text-xs text-emerald-500 bg-emerald-500/10 border border-emerald-500/20 p-2.5 rounded-lg"
            >
              {statusMessage}
            </div>
          )}

          {error && (
            <div
              role="alert"
              data-testid="otp-error"
              className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/20 p-2.5 rounded-lg"
            >
              {error}
            </div>
          )}

          <div className="flex gap-2 pt-2">
            <button
              type="button"
              onClick={handleBackToPhoneEntry}
              disabled={loading || isResending}
              data-testid="otp-back-btn"
              className="min-h-[44px] py-3 px-4 rounded-xl border border-border text-text-primary text-xs font-bold hover:bg-surface-hover transition cursor-pointer disabled:opacity-50"
            >
              Back
            </button>
            <button
              type="submit"
              disabled={loading || isResending}
              data-testid="verify-otp-btn"
              className="flex-1 min-h-[44px] py-3 px-4 rounded-xl bg-accent text-text-accent text-xs font-bold hover:opacity-95 transition shadow-[0_4px_12px_rgba(213,31,67,0.2)] flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: themeAccent, color: themeTextAccent }}
            >
              {loading ? (
                <div className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin" />
              ) : (
                <>
                  <span>Verify & Login</span>
                  <ChevronRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
