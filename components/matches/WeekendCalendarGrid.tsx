"use client";

import { useMemo, useState } from "react";
import { Calendar, ChevronDown, ChevronRight, Clock, MapPin, Trophy } from "lucide-react";
import type { Ground, Match, Tournament } from "@/lib/types";
import { dbToInputDate, getClubCalendarDate } from "@/lib/utils";
import { formatMatchDisplayTime } from "@/lib/personal-match-payment";

interface WeekendBucket {
  weekendKey: string; // YYYY-MM-DD of Saturday
  label: string;
  monthLabel: string;
  saturday: Match[];
  sunday: Match[];
  weekday: Match[];
}

function isValidCalendarDate(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseYmd(raw: string): { y: number; m: number; d: number; key: string } | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(trimmed);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (!isValidCalendarDate(y, m, d)) return null;
    return { y, m, d, key: `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}` };
  }
  const ddmmyyyy = dbToInputDate(raw);
  const slashMatch = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(ddmmyyyy);
  if (slashMatch) {
    const d = Number(slashMatch[1]);
    const m = Number(slashMatch[2]);
    const y = Number(slashMatch[3]);
    if (!isValidCalendarDate(y, m, d)) return null;
    const key = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    return { y, m, d, key };
  }
  return null;
}

export function weekendBucketForDate(y: number, m: number, d: number): {
  weekendKey: string;
  dayRole: "sat" | "sun" | "weekday";
  satDate: Date;
} {
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay(); // 0=Sun..6=Sat
  const sat = new Date(dt);
  let dayRole: "sat" | "sun" | "weekday" = "weekday";
  if (dow === 6) {
    dayRole = "sat";
  } else if (dow === 0) {
    dayRole = "sun";
    sat.setUTCDate(sat.getUTCDate() - 1);
  } else {
    // Group mid-week fixtures with the upcoming weekend Saturday
    sat.setUTCDate(sat.getUTCDate() + (6 - dow));
  }
  const weekendKey = sat.toISOString().slice(0, 10);
  return { weekendKey, dayRole, satDate: sat };
}

function formatShortDay(dt: Date): string {
  return dt.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

export function WeekendCalendarGrid({
  matches,
  grounds,
  tournaments,
  availabilityByMatch,
  onSelectMatch,
}: {
  matches: Match[];
  grounds: Ground[];
  tournaments: Tournament[];
  availabilityByMatch?: Map<string, "available" | "unavailable" | "none">;
  onSelectMatch: (match: Match) => void;
}) {
  const [pastOpen, setPastOpen] = useState(false);
  const todayKey = getClubCalendarDate().dateString;
  const groundMap = useMemo(() => new Map(grounds.map((g) => [g.id, g])), [grounds]);
  const tournamentMap = useMemo(() => new Map(tournaments.map((t) => [t.id, t])), [tournaments]);

  const { upcomingWeekends, pastWeekends } = useMemo(() => {
    const buckets = new Map<string, WeekendBucket>();

    for (const m of matches) {
      const parsed = parseYmd(m.date);
      if (!parsed) continue;
      const { weekendKey, dayRole, satDate } = weekendBucketForDate(parsed.y, parsed.m, parsed.d);
      const sunDate = new Date(satDate);
      sunDate.setUTCDate(sunDate.getUTCDate() + 1);

      let bucket = buckets.get(weekendKey);
      if (!bucket) {
        bucket = {
          weekendKey,
          label: `${formatShortDay(satDate)} – ${formatShortDay(sunDate)}`,
          monthLabel: satDate.toLocaleDateString("en-IN", {
            month: "long",
            year: "numeric",
            timeZone: "UTC",
          }),
          saturday: [],
          sunday: [],
          weekday: [],
        };
        buckets.set(weekendKey, bucket);
      }

      if (dayRole === "sat") bucket.saturday.push(m);
      else if (dayRole === "sun") bucket.sunday.push(m);
      else bucket.weekday.push(m);
    }

    const all = Array.from(buckets.values()).sort((a, b) => a.weekendKey.localeCompare(b.weekendKey));
    const upcoming: WeekendBucket[] = [];
    const past: WeekendBucket[] = [];

    for (const b of all) {
      const satDt = new Date(`${b.weekendKey}T00:00:00Z`);
      satDt.setUTCDate(satDt.getUTCDate() + 1);
      const sunKey = satDt.toISOString().slice(0, 10);
      if (sunKey >= todayKey) {
        upcoming.push(b);
      } else {
        past.push(b);
      }
    }

    past.sort((a, b) => b.weekendKey.localeCompare(a.weekendKey));
    return { upcomingWeekends: upcoming, pastWeekends: past };
  }, [matches, todayKey]);

  const renderMatchTile = (m: Match) => {
    const ground = groundMap.get(m.groundId);
    const tourn = m.tournamentId ? tournamentMap.get(m.tournamentId) : undefined;
    const avail = availabilityByMatch?.get(m.id);
    const timeLabel = formatMatchDisplayTime(m.time);

    return (
      <button
        key={m.id}
        type="button"
        onClick={() => onSelectMatch(m)}
        data-testid={`weekend-calendar-match-${m.id}`}
        className="w-full text-left rounded-xl border border-border bg-surface p-3 hover:border-[#A30F2D]/40 hover:shadow-xs transition cursor-pointer space-y-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-text-secondary">
            <Clock className="w-3 h-3 text-[#A30F2D]" />
            {timeLabel || "TBD"} · {m.format || "T20"}
          </span>
          {avail === "available" && (
            <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
              Available
            </span>
          )}
          {avail === "unavailable" && (
            <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold">
              Unavailable
            </span>
          )}
          {m.result && m.result !== "Pending" && (
            <span className="px-2 py-0.5 rounded-full bg-surface-hover border border-border text-[10px] font-bold text-text-primary">
              {m.result}
            </span>
          )}
        </div>

        <p className="text-sm font-extrabold text-text-primary truncate">vs {m.opponent || "TBD"}</p>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-secondary">
          <span className="inline-flex items-center gap-1 truncate">
            <MapPin className="w-3 h-3 shrink-0" />
            {ground?.name || "Ground TBD"}
          </span>
          {tourn && (
            <span className="inline-flex items-center gap-1 truncate text-[#A30F2D] font-semibold">
              <Trophy className="w-3 h-3 shrink-0" />
              {tourn.name}
            </span>
          )}
        </div>
      </button>
    );
  };

  const renderBucket = (b: WeekendBucket) => (
    <div
      key={b.weekendKey}
      data-testid={`weekend-bucket-${b.weekendKey}`}
      className="rounded-2xl border border-border bg-surface-hover/50 p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex items-center gap-2">
          <Calendar className="w-4 h-4 text-[#A30F2D]" />
          <h3 className="text-sm font-black text-text-primary">{b.label}</h3>
        </div>
        <span className="text-[11px] font-semibold text-text-secondary">{b.monthLabel}</span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="space-y-2">
          <p className="text-[10px] font-bold uppercase tracking-widest text-text-secondary">
            Saturday ({b.saturday.length})
          </p>
          {b.saturday.length > 0 ? (
            b.saturday.map(renderMatchTile)
          ) : (
            <div className="rounded-xl border border-dashed border-border p-3 text-xs text-text-muted text-center">
              No Saturday match
            </div>
          )}
        </div>

        <div className="space-y-2">
          <p className="text-[10px] font-bold uppercase tracking-widest text-text-secondary">
            Sunday ({b.sunday.length})
          </p>
          {b.sunday.length > 0 ? (
            b.sunday.map(renderMatchTile)
          ) : (
            <div className="rounded-xl border border-dashed border-border p-3 text-xs text-text-muted text-center">
              No Sunday match
            </div>
          )}
        </div>
      </div>

      {b.weekday.length > 0 && (
        <div className="space-y-2 pt-1">
          <p className="text-[10px] font-bold uppercase tracking-widest text-text-secondary">
            Mid-week ({b.weekday.length})
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">{b.weekday.map(renderMatchTile)}</div>
        </div>
      )}
    </div>
  );

  if (upcomingWeekends.length === 0 && pastWeekends.length === 0) {
    return (
      <div
        data-testid="player-weekend-calendar"
        className="rounded-2xl border border-dashed border-border bg-surface p-8 text-center text-xs sm:text-sm text-text-muted"
      >
        No matches available for the Weekend Calendar.
      </div>
    );
  }

  return (
    <div data-testid="player-weekend-calendar" className="space-y-4">
      {upcomingWeekends.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-xs font-black uppercase tracking-wider text-text-secondary">
            Upcoming Weekends ({upcomingWeekends.length})
          </h2>
          {upcomingWeekends.map(renderBucket)}
        </div>
      )}

      {pastWeekends.length > 0 && (
        <div className="rounded-2xl border border-border bg-surface p-3.5 space-y-3">
          <button
            type="button"
            onClick={() => setPastOpen((v) => !v)}
            className="w-full flex items-center justify-between text-xs font-black uppercase tracking-wider text-text-primary cursor-pointer"
          >
            <span>Past Weekends ({pastWeekends.length})</span>
            {pastOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
          </button>
          {pastOpen && <div className="space-y-3">{pastWeekends.map(renderBucket)}</div>}
        </div>
      )}
    </div>
  );
}
