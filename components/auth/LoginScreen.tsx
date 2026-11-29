"use client";

import { useState } from "react";
import Link from "next/link";
import { motion } from "motion/react";
import { ChevronRight } from "lucide-react";
import { PhoneLoginForm } from "@/components/PhoneLoginForm";
import { LoginBrandHero } from "@/components/auth/LoginBrandHero";

/**
 * The unauthenticated landing page: KAvach branding (shield, "Play" wordmark and a
 * looping white-ball delivery, see LoginBrandHero) + choice of phone OTP,
 * Google, or email/password login. Owns all its own state — the parent
 * only supplies the auth actions and theme.
 */
export function LoginScreen({
  onGoogleSignIn,
  onEmailSignIn,
  themeStyles,
  accentColor,
  textAccentColor,
}: {
  onGoogleSignIn: () => Promise<void>;
  onEmailSignIn?: (email: string, password: string) => Promise<void>;
  themeStyles: React.CSSProperties;
  accentColor: string;
  textAccentColor: string;
}) {
  const [authMethod, setAuthMethod] = useState<"phone" | "google_email">("phone");
  const [emailForm, setEmailForm] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);

  const handleGoogleSignIn = async () => {
    setAuthError("");
    setIsGoogleLoading(true);
    try {
      await onGoogleSignIn();
    } catch (err: any) {
      setAuthError(err.message || "Authentication failed.");
    } finally {
      setIsGoogleLoading(false);
    }
  };

  return (
    <div
      className="min-h-screen relative flex flex-col items-center justify-center p-4 overflow-hidden z-10"
      style={themeStyles}
    >
      {/* Animated ambient background orbs */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
        <motion.div
          animate={{ scale: [1, 1.25, 1], x: [0, 40, 0], y: [0, -30, 0] }}
          transition={{ duration: 10, repeat: Infinity, ease: "easeInOut" }}
          className="absolute top-1/4 -left-20 w-80 h-80 rounded-full bg-[#D51F43]/10 blur-3xl pointer-events-none"
        />
        <motion.div
          animate={{ scale: [1.3, 1, 1.3], x: [0, -40, 0], y: [0, 40, 0] }}
          transition={{ duration: 12, repeat: Infinity, ease: "easeInOut" }}
          className="absolute bottom-1/4 -right-20 w-80 h-80 rounded-full bg-[#D6A52B]/10 blur-3xl pointer-events-none"
        />
      </div>

      <motion.div
        initial={{ opacity: 0, y: 40, scale: 0.93 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 90, damping: 15, mass: 0.9, delay: 0.05 }}
        data-testid="login-card"
        className="bg-surface relative rounded-2xl max-w-sm w-full text-center border border-border shadow-[0_20px_50px_rgba(163,15,45,0.18)] z-10 overflow-hidden"
      >
        <LoginBrandHero />
        <div className="p-6 sm:p-8">

        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.35 }}
          className="mb-6"
        >
          <h1 className="font-extrabold text-2xl tracking-tight text-text-primary">
            KAvach Play
          </h1>
          <span className="text-[#A30F2D] text-[10px] font-bold uppercase tracking-[0.3em] block mt-1 mb-2">
            KAvach Cricket Club
          </span>
          <p className="text-text-secondary text-sm leading-relaxed max-w-[280px] mx-auto">
            Matches, availability, dues and club news in one place. Sign in to join the team.
          </p>
        </motion.div>

        {authMethod === "phone" ? (
          <PhoneLoginForm
            onOtherOptions={() => setAuthMethod("google_email")}
            themeAccent={accentColor}
            themeTextAccent={textAccentColor}
          />
        ) : !emailForm ? (
          <div className="space-y-4">
            <motion.button
              whileHover={{ scale: 1.03, y: -1 }}
              whileTap={{ scale: 0.97 }}
              onClick={handleGoogleSignIn}
              disabled={isGoogleLoading}
              className="w-full cursor-pointer bg-white text-black font-extrabold py-4 px-8 rounded-2xl hover:opacity-90 transition-all shadow-[0_4px_25px_rgba(255,255,255,0.25)] flex items-center justify-center gap-3"
            >
              {isGoogleLoading ? (
                <div className="w-6 h-6 border-2 border-black/50 border-t-black rounded-full animate-spin" />
              ) : (
                <svg className="w-6 h-6" viewBox="0 0 24 24">
                  <path fill="currentColor" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="currentColor" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="currentColor" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="currentColor" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
              )}
              <span className="text-base tracking-wide">
                {isGoogleLoading ? "Connecting..." : "Sign in with Google"}
              </span>
            </motion.button>

            {authError && (
              <div className="text-xs text-rose-500 bg-rose-500/10 border border-rose-500/20 p-2.5 rounded-lg mt-2">
                {authError}
              </div>
            )}

            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.3 }}
              className="pt-2 text-center space-y-2"
            >
              <button
                type="button"
                onClick={() => {
                  setEmailForm(true);
                  setAuthError("");
                }}
                data-testid="email-login-toggle"
                className="block w-full text-center font-medium text-text-secondary hover:text-text-primary text-xs transition underline-offset-4 cursor-pointer focus:outline-none"
              >
                Log in with Email & Password
              </button>
              <button
                type="button"
                onClick={() => setAuthMethod("phone")}
                className="font-medium text-text-secondary hover:text-text-primary text-xs transition underline-offset-4 cursor-pointer focus:outline-none"
              >
                &larr; Back to Mobile Login
              </button>
            </motion.div>
          </div>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!email || !password) {
                setAuthError("Please fill in both email and password.");
                return;
              }
              setAuthError("");
              setIsSubmitting(true);
              try {
                if (onEmailSignIn) {
                  await onEmailSignIn(email, password);
                }
              } catch (err: any) {
                setAuthError(err.message || "Authentication failed.");
              } finally {
                setIsSubmitting(false);
              }
            }}
            className="space-y-4 text-left"
          >
            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-text-secondary">
                Email Address
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
                data-testid="email-input"
                className="w-full px-3.5 py-2 rounded-xl bg-surface border border-border text-text-primary text-sm focus:outline-none focus:border-accent transition"
                required
              />
            </div>

            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider text-text-secondary">
                Password
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                data-testid="password-input"
                className="w-full px-3.5 py-2 rounded-xl bg-surface border border-border text-text-primary text-sm focus:outline-none focus:border-accent transition"
                required
                minLength={6}
              />
            </div>

            {authError && (
              <div className="text-xs text-rose-500 bg-rose-500/10 border border-rose-500/20 p-2.5 rounded-lg">
                {authError}
              </div>
            )}

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setEmailForm(false);
                  setAuthError("");
                }}
                className="flex-1 py-3 px-4 rounded-xl border border-border text-text-primary text-xs font-bold hover:bg-black/5 transition cursor-pointer"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                data-testid="submit-login"
                className="flex-1 py-3 px-4 rounded-xl bg-accent text-white text-xs font-bold hover:opacity-95 transition shadow-sm flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                style={{ color: textAccentColor }}
              >
                {isSubmitting ? (
                  <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                ) : (
                  <>
                    <span>Submit</span>
                    <ChevronRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </div>
          </form>
        )}
        </div>
      </motion.div>

      {/* Footer with Privacy Policy */}
      <div className="absolute bottom-6 left-0 right-0 flex flex-col items-center justify-center gap-2 z-10">
        <p className="text-text-primary/30 text-[10px]">
          &copy; {new Date().getFullYear()} KAvach Cricket Club. All rights reserved.
        </p>
        <div className="flex gap-4">
          <Link
            href="/policy"
            className="text-text-muted hover:text-text-primary text-[10px] tracking-wide transition underline-offset-4 hover:underline"
          >
            Privacy Policy
          </Link>
        </div>
      </div>
    </div>
  );
}
