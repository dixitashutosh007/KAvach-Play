/**
 * "Play" wordmark: heavy italic letterforms leaning forward like a batter's
 * drive, with a stitched cricket-ball seam underneath. Matches the installed
 * app tile (public/icons/*). Colours are the approved palette: primary action
 * #D51F43, primary brand #A30F2D, gold #D6A52B (seam, as on the app icon).
 * Decorative only — callers provide the accessible name.
 * `tone="light"` is for scarlet surfaces (sign-in hero): white letterforms, same gold seam.
 */
export function PlayWordmark({ className = "", tone = "brand" }: { className?: string; tone?: "brand" | "light" }) {
  const light = tone === "light";
  return (
    <span
      aria-hidden="true"
      data-testid="play-wordmark"
      className={`relative inline-flex items-baseline font-heading font-black italic leading-none tracking-tight -skew-x-6 select-none ${className}`}
    >
      <span className={light ? "text-white" : "text-[#D51F43]"}>P</span>
      <span className={light ? "text-white/90" : "text-[#A30F2D]"}>lay</span>
      <svg
        viewBox="0 0 100 10"
        preserveAspectRatio="none"
        className="pointer-events-none absolute -bottom-1.5 left-0 h-1.5 w-full overflow-visible"
      >
        <path
          d="M2 3 Q50 11 98 3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeDasharray="4 3"
          vectorEffect="non-scaling-stroke"
          className="text-[#D6A52B]"
        />
      </svg>
    </span>
  );
}
