/**
 * "Play" wordmark: heavy italic letterforms leaning forward like a batter's
 * drive, with a stitched cricket-ball seam underneath. Matches the installed
 * app tile (public/icons/*). Decorative only — callers provide the accessible name.
 */
export function PlayWordmark({ className = "" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-testid="play-wordmark"
      className={`relative inline-flex items-baseline font-heading font-black italic leading-none tracking-tight -skew-x-6 select-none ${className}`}
    >
      <span className="text-scarlet">P</span>
      <span className="text-deep-wine">lay</span>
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
          className="text-scarlet"
        />
      </svg>
    </span>
  );
}
