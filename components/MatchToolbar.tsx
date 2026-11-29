"use client";

import { useEffect, useState } from "react";
import { CalendarCheck, ChevronDown, RefreshCw, ExternalLink, Download, Trash2, Save, PlugZap } from "lucide-react";
import { useStore } from "@/hooks/useStore";
import { useAuth } from "@/components/AuthProvider";
import { useToast } from "@/components/ui/Toast";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { authedFetch } from "@/lib/authed-fetch";
import { formatDate } from "@/lib/utils";

type SyncProgress = {
  phase: "checking" | "syncing" | "done";
  current: number;
  total: number;
  synced: number;
  removed: number;
  errors: number;
};

export function MatchToolbar({ store }: { store: ReturnType<typeof useStore> }) {
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [purging, setPurging] = useState(false);
  const { confirm: confirmAction } = useConfirm();
  const [syncStatus, setSyncStatus] = useState<{
    checked: boolean;
    inSync: boolean;
    appCount: number;
    calCount: number;
    missing: number;
    orphans: number;
  } | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [syncMsg, setSyncMsg] = useState("");

  const calendarId = store.appConfig?.googleCalendarId;
  const { hasAdminClaim } = useAuth();
  const { toast } = useToast();

  // ── Google Calendar configuration (moved from Settings). Same appConfig.googleCalendarId
  // field and the same Super-Admin-only write (firestore.rules appConfig); other admins see
  // the saved calendar and can test the connection. ─────────────────────────────────────
  const canEditConfig = Boolean(hasAdminClaim);
  const [calInput, setCalInput] = useState(calendarId || "");
  useEffect(() => { setCalInput(calendarId || ""); }, [calendarId]);
  const [savingConfig, setSavingConfig] = useState(false);
  const [testing, setTesting] = useState(false);
  const [connection, setConnection] = useState<{ ok: boolean; email?: string; calendarId?: string; error?: string } | null>(null);

  /** A pasted embed/share URL becomes its `src` calendar ID; a raw ID is kept as typed. */
  const extractCalendarId = (raw: string) => {
    const v = raw.trim();
    try {
      const src = new URL(v).searchParams.get("src");
      if (src) return src;
    } catch {}
    return v;
  };
  const pendingId = extractCalendarId(calInput);
  const configDirty = pendingId !== (calendarId || "");

  const saveCalendarConfig = async () => {
    if (!pendingId) {
      toast("Enter the Google Calendar link or ID. An empty value is not saved, so the current calendar is kept.", "error");
      return;
    }
    setSavingConfig(true);
    try {
      await store.updateAppConfig({ googleCalendarId: pendingId });
      setConnection(null);
      toast("Calendar configuration saved.", "success");
    } catch (err: any) {
      toast(`Could not save the calendar configuration: ${err?.message || String(err)}`, "error");
    } finally {
      setSavingConfig(false);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    try {
      const res = await authedFetch("/api/calendar/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "status" }),
      });
      const text = await res.text();
      const json = text ? JSON.parse(text) : {};
      setConnection({
        ok: !!json.ok,
        email: json.serviceAccountEmail,
        calendarId: json.calendarId,
        error: json.error || (!text ? "Empty response from server" : undefined),
      });
    } catch (err: any) {
      setConnection({ ok: false, error: err?.message || String(err) });
    } finally {
      setTesting(false);
    }
  };
  const calendarUrl = calendarId
    ? `https://calendar.google.com/calendar/embed?src=${encodeURIComponent(calendarId)}`
    : "";

  const calPost = async (body: any) => {
    const res = await authedFetch("/api/calendar/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (!text) throw new Error("Empty response (timeout)");
    return JSON.parse(text);
  };

  const activeMatches = store.matches.filter(
    (m) => !m.isArchived && m.result !== "Abandoned",
  );

  const handleCheckSync = async () => {
    setStatusLoading(true);
    setSyncMsg("");
    try {
      const json = await calPost({ action: "list-events" });
      const calEvents: Array<{ eventId: string; kavachMatchId?: string; summary: string }> =
        json.events || [];
      const calMatchIds = new Set(
        calEvents.filter((e) => e.kavachMatchId).map((e) => e.kavachMatchId!),
      );
      const appMatchIds = new Set(activeMatches.map((m) => m.id));

      const missing = activeMatches.filter((m) => !calMatchIds.has(m.id)).length;
      const orphans = calEvents.filter(
        (e) => e.kavachMatchId && !appMatchIds.has(e.kavachMatchId),
      ).length;

      setSyncStatus({
        checked: true,
        inSync: missing === 0 && orphans === 0,
        appCount: activeMatches.length,
        calCount: calEvents.length,
        missing,
        orphans,
      });
    } catch (err: any) {
      setSyncMsg(`Check failed: ${err?.message || String(err)}`);
    } finally {
      setStatusLoading(false);
    }
  };

  const handleResync = async () => {
    setSyncMsg("");
    setSyncStatus(null);

    const prog: SyncProgress = {
      phase: "checking",
      current: 0,
      total: 0,
      synced: 0,
      removed: 0,
      errors: 0,
    };
    setProgress({ ...prog });

    try {
      const json = await calPost({ action: "list-events" });
      const calEvents: Array<{ eventId: string; kavachMatchId?: string }> =
        json.events || [];
      const calMatchIds = new Set(
        calEvents.filter((e) => e.kavachMatchId).map((e) => e.kavachMatchId!),
      );
      const appMatchIds = new Set(activeMatches.map((m) => m.id));

      const toUpsert = activeMatches;
      const orphanEventIds = calEvents
        .filter((e) => e.kavachMatchId && !appMatchIds.has(e.kavachMatchId))
        .map((e) => e.eventId);

      prog.total = toUpsert.length + orphanEventIds.length;
      prog.phase = "syncing";
      setProgress({ ...prog });

      for (const match of toUpsert) {
        try {
          await calPost({ action: "upsert", matchId: match.id });
          prog.synced++;
        } catch {
          prog.errors++;
        }
        prog.current++;
        setProgress({ ...prog });
      }

      for (const eventId of orphanEventIds) {
        try {
          await calPost({ action: "delete", googleEventId: eventId });
          prog.removed++;
        } catch {
          prog.errors++;
        }
        prog.current++;
        setProgress({ ...prog });
      }

      prog.phase = "done";
      setProgress({ ...prog });

      const parts: string[] = [];
      if (prog.synced) parts.push(`${prog.synced} synced`);
      if (prog.removed) parts.push(`${prog.removed} removed`);
      if (prog.errors) parts.push(`${prog.errors} failed`);
      setSyncMsg(parts.join(", ") || "Nothing to sync.");
    } catch (err: any) {
      setSyncMsg(`Sync failed: ${err?.message || String(err)}`);
      setProgress(null);
    }
  };

  const handleExport = () => {
    const sorted = [...activeMatches].sort((a, b) => {
      const da = a.date.replace(/\//g, "-");
      const db_ = b.date.replace(/\//g, "-");
      return da.localeCompare(db_);
    });

    const groundMap = new Map(store.grounds.map((g) => [g.id, g.name]));
    const tournamentMap = new Map(store.tournaments.map((t) => [t.id, t.name]));

    const esc = (v: string) => {
      if (!v) return "";
      if (v.includes(",") || v.includes('"') || v.includes("\n"))
        return `"${v.replace(/"/g, '""')}"`;
      return v;
    };

    const header = "Date,Time,Opponent,Type,Format,Jersey,Ground,Tournament,Result";
    const rows = sorted.map((m) => {
      const ground = m.groundId ? groundMap.get(m.groundId) || "" : "";
      const tournament = m.tournamentId ? tournamentMap.get(m.tournamentId) || "" : "";
      let result = m.result || "Pending";
      if (
        (m.result === "KAvach Won" || m.result === "KAvach Lost") &&
        m.resultMarginAmount
      ) {
        result += ` by ${m.resultMarginAmount} ${m.resultMarginType || "runs"}`;
      }
      return [
        formatDate(m.date),
        m.time || "",
        m.opponent || "TBD",
        m.matchType || "",
        m.format || "",
        m.jerseyColor || "",
        ground,
        tournament,
        result,
      ]
        .map(esc)
        .join(",");
    });

    const csv = [header, ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `KAvach_Match_Schedule_${new Date().toISOString().split("T")[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handlePurge = async () => {
    setPurging(true);
    setSyncMsg("");
    setSyncStatus(null);
    try {
      const json = await calPost({ action: "purge" });
      setSyncMsg(
        `Calendar reset: ${json.deleted} event${json.deleted === 1 ? "" : "s"} deleted, ${json.clearedMatches} match link${json.clearedMatches === 1 ? "" : "s"} cleared.${json.errors?.length ? ` ${json.errors.length} failed.` : ""} Now hit "Sync to Calendar" to push fresh.`,
      );
    } catch (err: any) {
      setSyncMsg(`Purge failed: ${err?.message || String(err)}`);
    } finally {
      setPurging(false);
    }
  };

  const requestPurge = async () => {
    const ok = await confirmAction({
      title: "Reset Google Calendar?",
      message:
        "Delete all KAvach match events from the club Google Calendar and clear their match links? Use \"Sync to Calendar\" afterwards to push fresh events.",
      confirmLabel: "Yes, Reset",
      destructive: true,
    });
    if (ok) await handlePurge();
  };

  const busy = !!progress && progress.phase !== "done";

  const btn =
    "inline-flex items-center justify-center gap-1.5 h-11 min-w-0 rounded-xl px-2 sm:px-3 text-xs font-bold whitespace-nowrap transition disabled:opacity-50 cursor-pointer";

  return (
    <details
      data-testid="calendar-tools"
      className="group rounded-2xl border border-border bg-surface shadow-xs"
    >
      {/* Rarely used, so collapsed by default and placed below the match views. */}
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2 text-xs font-bold text-text-secondary [&::-webkit-details-marker]:hidden">
        <span className="inline-flex items-center gap-2">
          <CalendarCheck className="w-4 h-4 text-text-muted" aria-hidden="true" />
          Google Calendar tools
        </span>
        <ChevronDown className="w-4 h-4 text-text-muted transition group-open:rotate-180" aria-hidden="true" />
      </summary>

      <div className="space-y-2 border-t border-border p-3">
      {/* Configuration: which calendar the app writes to (saved once; matches then sync automatically). */}
      <section data-testid="calendar-config" className="space-y-2 rounded-xl border border-border bg-surface-hover/60 p-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-black text-text-primary">Calendar connection</h4>
          <span
            data-testid="calendar-config-state"
            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
              connection ? (connection.ok ? "bg-emerald-50 text-emerald-800 border border-emerald-200" : "bg-red-50 text-red-800 border border-red-200")
              : calendarId ? "bg-surface text-text-secondary border border-border" : "bg-amber-50 text-amber-900 border border-amber-200"
            }`}
          >
            {connection ? (connection.ok ? "Connected" : "Not connected") : calendarId ? "Configured · not tested" : "Not configured"}
          </span>
        </div>
        <p className="text-[11px] leading-relaxed text-text-secondary">
          Matches are added, updated and removed on this Google Calendar automatically. Paste the calendar link or ID,
          save, then share the calendar with the service-account email below (&quot;Make changes to events&quot;).
        </p>
        <label className="block">
          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-text-muted">Google Calendar link / ID</span>
          <input
            type="text"
            data-testid="calendar-config-input"
            value={calInput}
            onChange={(e) => setCalInput(e.target.value)}
            readOnly={!canEditConfig}
            placeholder="https://calendar.google.com/calendar/embed?src=…  or  …@group.calendar.google.com"
            className="w-full min-h-[44px] rounded-lg border border-border bg-surface px-3 py-2 text-xs text-text-primary focus:border-accent focus:outline-none read-only:text-text-secondary"
          />
        </label>
        {configDirty && pendingId && (
          <p className="text-[10px] text-text-muted break-all">Will save calendar ID: <span className="font-mono">{pendingId}</span></p>
        )}
        {!canEditConfig && (
          <p className="text-[10px] text-text-muted">Only a Super Admin can change the calendar. You can test the connection.</p>
        )}
        <div className="grid grid-cols-2 gap-2">
          {canEditConfig && (
            <button
              type="button"
              onClick={saveCalendarConfig}
              disabled={savingConfig || !configDirty || !pendingId}
              data-testid="calendar-config-save"
              className={`${btn} bg-brand hover:opacity-90 text-white shadow-xs`}
            >
              <Save className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{savingConfig ? "Saving…" : "Save Calendar"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={testConnection}
            disabled={testing}
            data-testid="calendar-config-test"
            aria-label="Test the Google Calendar connection"
            className={`${btn} border border-border bg-surface hover:bg-surface-hover text-text-primary ${canEditConfig ? "" : "col-span-2"}`}
          >
            <PlugZap className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{testing ? "Testing…" : <>Test<span className="hidden sm:inline"> Connection</span></>}</span>
          </button>
        </div>
        {connection && (
          <div className="space-y-1.5" data-testid="calendar-config-status">
            {connection.email && (
              <div className="rounded-lg border border-border bg-surface p-2">
                <div className="text-[9px] uppercase tracking-widest text-text-muted mb-0.5">Share the calendar with this email</div>
                <div className="text-[11px] font-mono text-text-primary break-all select-all">{connection.email}</div>
              </div>
            )}
            <div className={`rounded-lg p-2 text-[11px] font-bold ${connection.ok ? "bg-emerald-50 border border-emerald-200 text-emerald-800" : "bg-red-50 border border-red-200 text-red-800"}`}>
              {connection.ok
                ? "✓ Connected — the app can write to the calendar."
                : `✗ Not connected. ${connection.error || "Share the calendar with the email above (edit rights)."}`}
            </div>
          </div>
        )}
      </section>

      {/* The three sync actions share ONE row at every width (3 equal columns on mobile). */}
      <div className="grid grid-cols-3 gap-2 sm:flex sm:items-center" data-testid="calendar-sync-toolbar">
        <button
          onClick={handleResync}
          disabled={busy}
          data-testid="cal-sync"
          aria-label="Sync matches to Google Calendar"
          className={`${btn} bg-brand hover:opacity-90 text-white shadow-xs`}
        >
          <CalendarCheck className={`w-4 h-4 shrink-0 ${busy ? "animate-pulse" : ""}`} aria-hidden="true" />
          <span className="truncate">{busy ? "Syncing…" : <>Sync<span className="hidden sm:inline"> to Calendar</span></>}</span>
        </button>
        <button
          onClick={handleCheckSync}
          disabled={busy || statusLoading}
          data-testid="cal-check"
          aria-label="Check calendar sync status"
          className={`${btn} border border-brand/40 bg-surface hover:bg-brand-surface text-brand`}
        >
          <RefreshCw className={`w-4 h-4 shrink-0 ${statusLoading ? "animate-spin" : ""}`} aria-hidden="true" />
          <span className="truncate">{statusLoading ? "Checking…" : <>Check<span className="hidden sm:inline"> Sync</span></>}</span>
        </button>
        <button
          onClick={requestPurge}
          disabled={busy || purging}
          data-testid="cal-reset"
          aria-label="Reset Google Calendar"
          className={`${btn} border border-red-200 bg-surface hover:bg-red-50 text-red-700`}
        >
          <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{purging ? "Resetting…" : <>Reset<span className="hidden sm:inline"> Calendar</span></>}</span>
        </button>
      </div>

      {/* Secondary links: view the public calendar, export the schedule as CSV. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold">
        {calendarUrl && (
          <a
            href={calendarUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="cal-view"
            className="inline-flex min-h-[44px] items-center gap-1.5 text-text-secondary hover:text-brand"
          >
            <ExternalLink className="w-4 h-4 shrink-0" aria-hidden="true" />
            View Calendar
          </a>
        )}
        <button
          type="button"
          onClick={handleExport}
          data-testid="cal-export"
          className="inline-flex min-h-[44px] items-center gap-1.5 text-text-secondary hover:text-brand cursor-pointer"
        >
          <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
          Export Schedule (CSV)
        </button>
      </div>

      {syncStatus && (
        <div
          className={`text-[11px] font-bold rounded-lg p-2 ${
            syncStatus.inSync
              ? "bg-emerald-50 border border-emerald-200 text-emerald-800"
              : "bg-amber-50 border border-amber-200 text-amber-900"
          }`}
        >
          {syncStatus.inSync
            ? `In Sync — ${syncStatus.appCount} matches in app, ${syncStatus.calCount} events on calendar.`
            : `Out of Sync — ${syncStatus.appCount} in app, ${syncStatus.calCount} on calendar. ${syncStatus.missing ? `${syncStatus.missing} missing from calendar. ` : ""}${syncStatus.orphans ? `${syncStatus.orphans} orphan event${syncStatus.orphans > 1 ? "s" : ""} on calendar.` : ""}`}
        </div>
      )}

      {progress && progress.phase !== "done" && (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-text-secondary">
            <span>
              {progress.phase === "checking"
                ? "Loading calendar events…"
                : `${progress.current} / ${progress.total}`}
            </span>
            <span>
              {progress.synced > 0 && `${progress.synced} synced`}
              {progress.removed > 0 && ` · ${progress.removed} removed`}
              {progress.errors > 0 && ` · ${progress.errors} failed`}
            </span>
          </div>
          {progress.total > 0 && (
            <div className="h-1.5 w-full bg-surface-hover rounded-full overflow-hidden">
              <div
                className="h-full bg-accent transition-all duration-200 rounded-full"
                style={{ width: `${Math.round((progress.current / progress.total) * 100)}%` }}
              />
            </div>
          )}
        </div>
      )}

      {syncMsg && (
        <div className="text-[11px] text-text-secondary bg-surface-hover border border-border rounded-lg p-2">
          {syncMsg}
        </div>
      )}
      </div>
    </details>
  );
}
