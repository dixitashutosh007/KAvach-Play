"use client";

import Image from "next/image";
import { motion, useReducedMotion } from "motion/react";
import { PlayWordmark } from "@/components/layout/PlayWordmark";

/**
 * Sign-in hero: the KAvach shield and "Play" wordmark on the scarlet app-tile surface,
 * with a looping white-ball delivery. The ball is bowled in from the right, pitches on
 * a good length, meets the bat on the shield and is driven away over the top; the shield
 * kicks on impact and a gold burst marks the hit.
 *
 * Palette: #A30F2D (brand) → #D51F43 (action), gold #D6A52B, white ball with scarlet seam.
 * Reduced motion: everything renders in its resting state; nothing loops.
 * Decorative only: the heading text lives in the parent's <h1>.
 */

// One delivery: run-up → pitch (bounce) → bat (impact) → driven over the top → gone.
const CYCLE = 3.2; // seconds per delivery
const PAUSE = 2.4; // seconds between deliveries
const TIMES = [0, 0.38, 0.55, 0.9, 1];
const BALL_X = [380, 248, 196, 40, -40];
const BALL_Y = [36, 150, 104, -12, -40];
const IMPACT_AT = TIMES[2];

export function LoginBrandHero() {
  const reduce = useReducedMotion();
  const loop = { duration: CYCLE, repeat: Infinity, repeatDelay: PAUSE, ease: "linear" as const, delay: 0.9 };

  return (
    <div
      aria-hidden="true"
      data-testid="login-brand-hero"
      className="relative h-52 overflow-hidden rounded-t-2xl bg-gradient-to-br from-[#A30F2D] via-[#B8143A] to-[#D51F43]"
    >
      {/* Pitch: a lighter strip with popping and bowling creases, seen end-on. */}
      <svg viewBox="0 0 360 208" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full">
        <path d="M150 0 L210 0 L260 208 L100 208 Z" fill="white" opacity="0.06" />
        <line x1="118" y1="176" x2="242" y2="176" stroke="white" strokeOpacity="0.18" strokeWidth="1.5" />
        <line x1="138" y1="40" x2="222" y2="40" stroke="white" strokeOpacity="0.12" strokeWidth="1.2" />
        {/* Stitched seam arcs echoing the app tile. */}
        <path d="M-10 196 Q180 150 370 196" fill="none" stroke="#D6A52B" strokeOpacity="0.55" strokeWidth="2" strokeDasharray="6 5" strokeLinecap="round" />
        <path d="M-10 18 Q180 -14 370 18" fill="none" stroke="white" strokeOpacity="0.12" strokeWidth="1.5" strokeDasharray="4 6" strokeLinecap="round" />
      </svg>

      {/* Shield + wordmark. */}
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 pt-1">
        <motion.div
          initial={reduce ? false : { scale: 0.6, opacity: 0, rotate: -12 }}
          animate={reduce ? undefined : { scale: 1, opacity: 1, rotate: 0 }}
          transition={{ type: "spring", stiffness: 170, damping: 13, delay: 0.15 }}
        >
          <motion.div
            animate={reduce ? undefined : { scale: [1, 1, 1.07, 1, 1], rotate: [0, 0, -3, 0, 0] }}
            transition={{ ...loop, times: [0, IMPACT_AT - 0.01, IMPACT_AT + 0.05, IMPACT_AT + 0.2, 1] }}
            className="drop-shadow-[0_8px_18px_rgba(0,0,0,0.35)]"
          >
            <Image src="/kavach-logo.png" alt="" width={86} height={113} priority className="h-[113px] w-[86px]" />
          </motion.div>
        </motion.div>
        <motion.div
          initial={reduce ? false : { opacity: 0, y: 10 }}
          animate={reduce ? undefined : { opacity: 1, y: 0 }}
          transition={{ delay: 0.45, duration: 0.4 }}
        >
          <PlayWordmark tone="light" className="text-[2.6rem]" />
        </motion.div>
      </div>

      {!reduce && (
        <svg viewBox="0 0 360 208" preserveAspectRatio="xMidYMid slice" className="pointer-events-none absolute inset-0 h-full w-full">
          {/* Gold burst where bat meets ball. */}
          <motion.circle
            cx={BALL_X[2]}
            cy={BALL_Y[2]}
            fill="none"
            stroke="#D6A52B"
            strokeWidth="2.5"
            initial={{ r: 0, opacity: 0 }}
            animate={{ r: [0, 0, 6, 26, 26], opacity: [0, 0, 0.95, 0, 0] }}
            transition={{ ...loop, times: [0, IMPACT_AT, IMPACT_AT + 0.01, IMPACT_AT + 0.22, 1] }}
          />
          {/* Pitch mark where the ball bounces. */}
          <motion.ellipse
            cx={BALL_X[1]}
            cy={BALL_Y[1] + 6}
            rx="9"
            ry="2.5"
            fill="white"
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, 0, 0.45, 0, 0] }}
            transition={{ ...loop, times: [0, TIMES[1], TIMES[1] + 0.01, TIMES[1] + 0.25, 1] }}
          />
          {/* The white ball, spinning on its seam. */}
          <motion.g
            initial={{ x: BALL_X[0], y: BALL_Y[0], opacity: 0 }}
            animate={{ x: BALL_X, y: BALL_Y, opacity: [1, 1, 1, 1, 0] }}
            transition={{ ...loop, times: TIMES }}
          >
            <motion.g
              animate={{ rotate: [0, -720] }}
              transition={{ ...loop }}
              style={{ transformBox: "fill-box", transformOrigin: "center" }}
            >
              <circle r="7.5" fill="white" />
              <path d="M-6.5 -2.5 Q0 1.5 6.5 -2.5" fill="none" stroke="#D51F43" strokeWidth="1.3" strokeDasharray="1.6 1.2" />
              <path d="M-6.5 2.5 Q0 6.5 6.5 2.5" fill="none" stroke="#D51F43" strokeWidth="1.3" strokeDasharray="1.6 1.2" />
            </motion.g>
          </motion.g>
        </svg>
      )}
    </div>
  );
}
