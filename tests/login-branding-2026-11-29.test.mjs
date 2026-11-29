/**
 * Sign-in branding (owner request 2026-11-29): KAvach shield + "Play" wordmark on the
 * scarlet app-tile surface, with a cricket animation that honours reduced motion.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const login = fs.readFileSync("components/auth/LoginScreen.tsx", "utf8");
const hero = fs.readFileSync("components/auth/LoginBrandHero.tsx", "utf8");

describe("Sign-in screen branding", () => {
  it("uses the club shield and Play wordmark, not the generic shield icon", () => {
    assert.match(login, /<LoginBrandHero \/>/);
    assert.doesNotMatch(login, /from "lucide-react";[^\n]*\bShield\b/);
    assert.match(hero, /src="\/kavach-logo\.png"/);
    assert.match(hero, /<PlayWordmark tone="light"/);
    assert.match(login, /<h1[^>]*>\s*KAvach Play\s*<\/h1>/);
  });
  it("animation is decorative and stops for reduced motion", () => {
    assert.match(hero, /aria-hidden="true"/);
    assert.match(hero, /useReducedMotion\(\)/);
    assert.match(hero, /\{!reduce && \(/);
  });
  it("stays on the approved palette", () => {
    for (const c of ["#A30F2D", "#D51F43", "#D6A52B"]) assert.ok(hero.includes(c), c);
  });
  it("keeps every sign-in method (phone OTP, Google, email/password)", () => {
    assert.match(login, /<PhoneLoginForm/);
    assert.match(login, /Sign in with Google/);
    assert.match(login, /data-testid="email-login-toggle"/);
  });
});
