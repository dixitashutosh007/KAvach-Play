import { useState, useMemo, useRef } from "react";
import { isLateFeeExemption, isRecordedLateFee } from "@/lib/payment-decision";
import { authedFetch } from "@/lib/authed-fetch";
import { ChevronDown, ChevronRight, Trash2, ArrowUpDown, Check, X, ShieldAlert } from "lucide-react";
import { formatDate, computeLateFees } from "@/lib/utils";
import { isMatchBillable } from "@/lib/matchBillable";
import { classifyMatchPayment } from "@/lib/match-finance";
import type { ManualPaymentMethod } from "@/lib/types";
import { useToast } from "@/components/ui/Toast";
import { useConfirm } from "@/components/ui/ConfirmDialog";

export function DuesAndRemindersTab({
  store,
  isFinanceAdmin,
  isSuperAdmin,
}: {
  store: any;
  isFinanceAdmin: boolean;
  isSuperAdmin?: boolean;
}) {
  const { toast } = useToast();
  const { confirm: confirmAction } = useConfirm();
  const [subTab, setSubTab] = useState<"dues_report" | "dues_table">("dues_report");

  // Dues Report State
  const [dueType, setDueType] = useState<"all" | "matches" | "others" | "latefees">("all");
  const [searchPlayer, setSearchPlayer] = useState("");
  const [filterMatchId, setFilterMatchId] = useState("");
  const [selectedDues, setSelectedDues] = useState<Set<string>>(new Set());
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [isSendingBulk, setIsSendingBulk] = useState(false);
  const bulkRemindLockRef = useRef(false);


  // Template for the per-player "Email" reminder button (Settings → Email Templates → Due Reminder).
  const defaultTemplate = {
    subject: "Pending Fee Reminder - {{clubName}}",
    body: "Hi {{playerName}},\n\nThis is a friendly reminder that you have an outstanding fee of {{amount}} for: {{duesText}}.\n\nPlease log in to clear your dues at your earliest convenience using this link: {{link}}\n\nBest regards,\n{{clubName}} Admin Team",
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3 bg-surface-hover p-1 rounded-xl border border-border overflow-x-auto hide-scrollbar">
        <div className="flex items-center gap-2">
          {[
            { key: "dues_report", label: "Report" },
            { key: "dues_table", label: "Table View" },
          ].map((tab) => {
            const active = subTab === tab.key;
            return (
              <button
                key={tab.key}
                onClick={() => setSubTab(tab.key as any)}
                className={`px-4 py-2 rounded-lg text-xs font-bold uppercase tracking-widest whitespace-nowrap transition-all cursor-pointer ${
                  active ? "bg-accent text-text-accent shadow-lg shadow-accent/20" : "text-text-muted hover:bg-surface-hover hover:text-text-primary"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>


      {subTab === "dues_table" && (
        <DuesTableView store={store} isSuperAdmin={isSuperAdmin} />
      )}

      {subTab === "dues_report" && (() => {
         const allDues: any[] = [];
         store.players.forEach((p: any) => {
            if (p.disabled || p.mergedInto) return;
            store.payments.filter((pay: any) => pay.playerId === p.id && pay.status === "Unpaid").forEach((pay: any) => {
              const m = store.matches.find((mx: any) => mx.id === pay.matchId);
              if(m && isMatchBillable(m)) {
                const cls = classifyMatchPayment(pay, m.fee || 0);
                if (cls.outstanding <= 0) return;
                allDues.push({
                   uid: pay.id,
                   type: 'match',
                   amount: cls.outstanding,
                   desc: `vs ${m.opponent} (${formatDate(m.date)})`,
                   groupKey: `match_${m.id}`,
                   groupTitle: `Match Fee: vs ${m.opponent} (${formatDate(m.date)})`,
                   player: p
                });
              }
            });

            store.otherFees.filter((f: any) => f.playerId === p.id && f.status === "Unpaid").forEach((f: any) => {
                allDues.push({
                   uid: f.id,
                   type: 'other',
                   amount: f.amount,
                   desc: f.title,
                   groupKey: `other_${f.templateId || f.title}`,
                   groupTitle: `Other Fee: ${f.title}`,
                   player: p,
                   isLateFee: !!(f.templateId && f.templateId.startsWith("latefee_")),
                });
            });

            store.payments
              .filter((pay: any) => pay.playerId === p.id && pay.status === "Unpaid")
              .forEach((pay: any) => {
                const m = store.matches.find((mx: any) => mx.id === pay.matchId);
                if (!m || !isMatchBillable(m)) return;
                if (classifyMatchPayment(pay, m.fee || 0).outstanding <= 0) return;
                const matchLabel = `vs ${m.opponent || "Match"} (${formatDate(m.date)})`;
                const exempted = store.otherFees.some(
                  (f: any) => f.playerId === p.id && isLateFeeExemption(f, m.id),
                );
                if (exempted) return;
                const alreadyRecorded = store.otherFees.some(
                  (f: any) => f.playerId === p.id && isRecordedLateFee(f, m.id, matchLabel),
                );
                if (alreadyRecorded) return;
                const fees = computeLateFees(m.date, m.id, p.id, matchLabel);
                fees.forEach((lf: any, idx: number) => {
                  allDues.push({
                    uid: `latefee_${pay.id}_${idx}`,
                    type: "other",
                    amount: lf.amount,
                    desc: lf.label,
                    groupKey: `latefee_${m.id}`,
                    groupTitle: `Late Fee: ${matchLabel}`,
                    player: p,
                    isLateFee: true,
                    isVirtual: true,
                    matchId: m.id,
                  });
                });
              });
         });

         const filteredDues = allDues.filter(d => {
            if (d.amount <= 0) return false;
            if (dueType === "matches" && d.type !== "match") return false;
            if (dueType === "others" && d.type !== "other") return false;
            if (dueType === "latefees" && !d.isLateFee) return false;
            if (filterMatchId && d.groupKey !== `match_${filterMatchId}`) return false;
            if (searchPlayer && !d.player.name.toLowerCase().includes(searchPlayer.toLowerCase())) return false;
            return true;
         });

         const groupedDuesMap: Record<string, any[]> = filteredDues.reduce((acc: any, curr: any) => {
            const k = curr.groupKey;
            if(!acc[k]) acc[k] = [];
            acc[k].push(curr);
            return acc;
         }, {});

         const groupedDues = Object.keys(groupedDuesMap).map(key => {
            const items = groupedDuesMap[key];
            return {
              key,
              title: items[0].groupTitle,
              items
            };
         });

         const grandDue = filteredDues.reduce((sum, d) => sum + d.amount, 0);
         const hasSelection = selectedDues.size > 0;

         const toggleItem = (uid: string) => {
            const next = new Set(selectedDues);
            if(next.has(uid)) next.delete(uid);
            else next.add(uid);
            setSelectedDues(next);
         };

         const toggleGroup = (key: string, items: any[]) => {
            const next = new Set(selectedDues);
            const allInGroupSelected = items.every(i => next.has(i.uid));
            if(allInGroupSelected) {
               items.forEach(i => next.delete(i.uid));
            } else {
               items.forEach(i => next.add(i.uid));
            }
            setSelectedDues(next);
         };

         const toggleCollapse = (key: string) => {
            const next = new Set(collapsedGroups);
            if(next.has(key)) next.delete(key);
            else next.add(key);
            setCollapsedGroups(next);
         };

        return (
        <div className="space-y-4">
          <div className="flex flex-col gap-4">
             <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <h2 className="text-xl font-bold tracking-tight text-text-primary flex items-center gap-2">
                  Dues Report
                </h2>
                {/* One line at every width: total, selection and the WhatsApp actions (email reminders are per player only). */}
                <div data-testid="dues-action-bar" className="flex items-center flex-nowrap gap-1.5 sm:gap-3 bg-surface-hover py-1.5 px-2 sm:px-3 rounded-xl border border-border overflow-x-auto no-scrollbar whitespace-nowrap">
                   <div className="shrink-0 text-[10px] font-bold uppercase tracking-wider sm:tracking-widest text-red-700"><span className="sm:hidden">Due</span><span className="hidden sm:inline">Total Due:</span> ₹{grandDue}</div>
                   <div className="shrink-0 w-px h-4 bg-border"></div>
                   <button
                     type="button"
                     onClick={() => {
                       if (filteredDues.length === 0) return;
                       const allSel = filteredDues.every((d: any) => selectedDues.has(d.uid));
                       setSelectedDues(allSel ? new Set() : new Set(filteredDues.map((d: any) => d.uid)));
                     }}
                     className="shrink-0 text-[9px] font-bold uppercase tracking-widest text-brand hover:underline cursor-pointer"
                   >
                     {filteredDues.length > 0 && filteredDues.every((d: any) => selectedDues.has(d.uid))
                       ? <>Deselect<span className="hidden sm:inline"> All</span></>
                       : <><span className="hidden sm:inline">Select </span>All ({filteredDues.length})</>}
                   </button>
                   {hasSelection && (
                     <button
                       type="button"
                       onClick={() => setSelectedDues(new Set())}
                       className="shrink-0 text-[9px] font-bold uppercase tracking-widest text-text-secondary hover:underline cursor-pointer"
                     >
                       Clear ({selectedDues.size})
                     </button>
                   )}

                   <button
                     disabled={isSendingBulk}
                     onClick={async () => {
                       if (bulkRemindLockRef.current || isSendingBulk) return;
                       const targetDues = hasSelection ? filteredDues.filter((d: any) => selectedDues.has(d.uid)) : filteredDues;
                       if (targetDues.length === 0) {
                         toast("No dues found to remind."); return;
                       }

                       const byMobile: Record<string, any> = {};
                       targetDues.forEach((d: any) => {
                          if (!d.player.mobile) return;
                          const key = d.player.id || d.player.mobile;
                          if (!byMobile[key]) byMobile[key] = { player: d.player, dues: [], total: 0 };
                          byMobile[key].dues.push(d);
                          byMobile[key].total += d.amount;
                       });

                       const playersWithMobile = Object.values(byMobile);
                       if (playersWithMobile.length === 0) {
                         toast("None of the included players have a mobile number stored.");
                         return;
                       }

                       bulkRemindLockRef.current = true;
                       let sentCount = 0;
                       let failCount = 0;
                       const failReasons: string[] = [];

                       try {
                         if (!await confirmAction({ message: `Send WhatsApp API reminders to ${playersWithMobile.length} recipient(s) (${hasSelection ? 'selected dues' : 'all visible dues'})?` })) return;
                         setIsSendingBulk(true);
                         for (const data of playersWithMobile) {
                            const link = `${window.location.origin}/pay/${data.player.id}`;
                            try {
                              const res = await authedFetch("/api/whatsapp/send", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  action: "due_reminder",
                                  playerId: data.player.id,
                                  to: data.player.mobile,
                                  name: data.player.name,
                                  amount: data.total,
                                  link: link,
                                })
                              });

                              if (res.ok) {
                                sentCount++;
                              } else {
                                failCount++;
                                let reason = `HTTP ${res.status}`;
                                try {
                                  const body = await res.json();
                                  if (body?.error) reason = body.error;
                                  if (body?.details?.message) reason += ` — ${body.details.message}`;
                                } catch {
                                  try { reason = (await res.text()).slice(0, 200); } catch {}
                                }
                                failReasons.push(`${data.player.name}: ${reason}`);
                              }
                            } catch (e: any) {
                              failCount++;
                              failReasons.push(`${data.player.name}: ${e?.message || "network/client error"}`);
                            }
                         }
                         const detail = failReasons.length
                           ? "\n\nFirst failures:\n" + failReasons.slice(0, 3).join("\n")
                           : "";
                         toast(
                           `WhatsApp reminders finished. Sent: ${sentCount}, Failed: ${failCount}${detail}`,
                           failCount === 0 ? "success" : "error",
                         );
                       } finally {
                         setIsSendingBulk(false);
                         bulkRemindLockRef.current = false;
                       }
                     }}
                     className="shrink-0 bg-emerald-500/20 text-emerald-800 hover:bg-emerald-500/30 disabled:opacity-50 transition text-[9px] font-bold uppercase tracking-widest px-2 py-1 rounded whitespace-nowrap cursor-pointer"
                   >
                     {isSendingBulk ? "Sending..." : hasSelection ? `WhatsApp (${selectedDues.size})` : <>WhatsApp<span className="hidden sm:inline"> All</span></>}
                   </button>
                   <button
                     onClick={() => {
                        const targetDues = hasSelection ? filteredDues.filter((d: any) => selectedDues.has(d.uid)) : filteredDues;
                        
                        const byGroup: Record<string, any[]> = {};
                        targetDues.forEach((d: any) => {
                           const k = d.groupTitle;
                           if(!byGroup[k]) byGroup[k] = [];
                           byGroup[k].push(d);
                        });

                        let text = `*Payment Due Report*` + (hasSelection ? ' (Selected)\n----\n' : '\n----\n');
                        
                        Object.keys(byGroup).forEach((groupTitle) => {
                          const cleanTitle = groupTitle.replace(/^(Match Fee: |Other Fee: )/, '');
                          text += `*${cleanTitle}*\n\n`;
                          byGroup[groupTitle].forEach((d: any, index: number) => {
                            let phone = d.player.mobile || '';
                            let digits = phone.replace(/\D/g, '');
                            if (digits.startsWith('0') && digits.length === 11) {
                               digits = '91' + digits.substring(1);
                            } else if (digits.length === 10) {
                               digits = '91' + digits;
                            }
                            const tag = digits ? `@+${digits}` : '';
                            text += `${index + 1}. ${d.player.name} ${tag}\n`;
                          });
                          text += `\n`;
                        });
                        navigator.clipboard.writeText(text.trim());
                        toast("WhatsApp Report Copied to Clipboard!", "success");
                     }}
                     className="shrink-0 bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 transition text-[9px] font-bold uppercase tracking-widest px-2 py-1 rounded whitespace-nowrap cursor-pointer"
                   >
                     Copy<span className="hidden sm:inline"> WhatsApp Report</span>
                   </button>
                </div>
             </div>

             <div className="bg-surface rounded-xl p-4 flex flex-col gap-3">
               <div className="flex flex-col sm:flex-row gap-3">
                 <select
                    value={dueType}
                    onChange={(e) => setDueType(e.target.value as any)}
                    className="bg-surface-hover border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent text-text-primary  flex-1"
                 >
                    <option value="all">All Types of Dues</option>
                    <option value="matches">Match Fees Only</option>
                    <option value="others">Other Fees Only</option>
                    <option value="latefees">Late Fees Only</option>
                 </select>
                 <input
                   type="text"
                   placeholder="Filter by Player Name"
                   value={searchPlayer}
                   onChange={(e) => setSearchPlayer(e.target.value)}
                   className="flex-1 bg-surface-hover border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent text-text-primary"
                 />
                 {dueType === "matches" && (
                   <select
                     value={filterMatchId}
                     onChange={(e) => setFilterMatchId(e.target.value)}
                     className="bg-surface-hover border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent text-text-primary  flex-1"
                   >
                     <option value="">All Matches</option>
                     {[...store.matches].sort((a: any, b: any) => b.date.localeCompare(a.date)).map((m: any) => (
                       <option key={m.id} value={m.id}>{m.opponent} ({formatDate(m.date)})</option>
                     ))}
                   </select>
                 )}
               </div>
             </div>
          </div>
          
          <div className="space-y-4">
            {groupedDues.length === 0 ? (
               <div className="text-center py-10 text-text-muted italic text-sm bg-surface rounded-xl border-dashed">
                 No dues found for the current filters.
               </div>
            ) : (
                groupedDues.map((group) => {
                  const allInGroupSelected = group.items.every((i: any) => selectedDues.has(i.uid));
                  const someInGroupSelected = group.items.some((i: any) => selectedDues.has(i.uid));
                  const groupTotal = group.items.reduce((s: number, i: any) => s + i.amount, 0);
                  const isCollapsed = collapsedGroups.has(group.key);

                  return (
                    <div key={group.key} className="bg-surface rounded-xl overflow-hidden border border-border">
                      <div 
                        className="bg-surface-hover p-3 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 border-b border-border cursor-pointer hover:bg-surface-hover transition-colors"
                        onClick={() => toggleCollapse(group.key)}
                      >
                        <div className="flex items-center gap-3 min-w-0 w-full sm:w-auto">
                          <div className="text-text-muted hover:text-text-primary transition-colors">
                            {isCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                          </div>
                          <input 
                            type="checkbox"
                            checked={allInGroupSelected}
                            ref={(input) => { if (input) { input.indeterminate = !allInGroupSelected && someInGroupSelected; } }}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                               toggleGroup(group.key, group.items);
                            }}
                            className="w-4 h-4 shrink-0 rounded border-border bg-surface-hover text-accent focus:ring-accent focus:ring-offset-0"
                          />
                          <h3 className="font-bold text-text-primary text-sm truncate">{group.title}</h3>
                          {group.key.startsWith("latefee_") && (
                            <span className="bg-orange-500/20 text-orange-400 border border-orange-500/30 px-1.5 py-0.5 rounded text-[8px] uppercase font-black tracking-widest shrink-0">
                              Late Fee
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-bold uppercase tracking-widest text-text-muted shrink-0 pl-7 sm:pl-0">
                           {group.items.length} Pending (₹{groupTotal})
                        </div>
                      </div>
                      {!isCollapsed && (
                        <div className="flex flex-col">
                           {group.items.map((item: any, idx: number) => {
                            const isSelected = selectedDues.has(item.uid);
                            return (
                              <div key={item.uid} className={`p-3 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 transition ${idx !== group.items.length-1 ? 'border-b border-border' : ''} ${isSelected ? 'bg-accent/10' : 'hover:bg-surface-hover'}`}>
                                <div className="flex items-center gap-3 min-w-0 w-full sm:w-auto">
                                  <input 
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={() => toggleItem(item.uid)}
                                    className="w-4 h-4 shrink-0 rounded border-border bg-surface-hover text-accent focus:ring-accent focus:ring-offset-0"
                                  />
                                  <span className="font-semibold text-text-primary text-sm truncate">{item.player.name}</span>
                                  {item.isLateFee && (
                                    <span className="bg-orange-500/20 text-orange-400 border border-orange-500/30 px-1 py-0.5 rounded text-[8px] uppercase font-black tracking-widest shrink-0">
                                      Penalty
                                    </span>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-2 sm:shrink-0 pl-7 sm:pl-0">
                                  <span className={`font-mono text-sm mr-2 ${item.isLateFee ? "text-orange-400" : "text-red-400"}`}>₹{item.amount}</span>
                                  {isSuperAdmin && (
                                    <button
                                      onClick={() => {
                                        if (!item.player.mobile) {
                                          toast("Player does not have a mobile number saved.", "success");
                                          return;
                                        }
                                        const link = `${window.location.origin}/pay/${item.player.id}`;
                                        const text = `Hi ${item.player.name}, this is a gentle reminder regarding your pending due of ₹${item.amount} for ${item.desc}.\n\nPlease clear it at your earliest convenience using this link: ${link}`;
                                        const encodedText = encodeURIComponent(text);
                                        window.open(`https://wa.me/${item.player.mobile.replace("+", "")}?text=${encodedText}`, "_blank");
                                      }}
                                      className="bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-400 font-bold text-[9px] uppercase tracking-widest px-2 py-1 rounded transition whitespace-nowrap"
                                    >
                                      WA (Manual)
                                    </button>
                                  )}
                                  <button
                                    onClick={async () => {
                                      if (!item.player.mobile) {
                                        toast("Player does not have a mobile number saved.", "success");
                                        return;
                                      }
                                      const link = `${window.location.origin}/pay/${item.player.id}`;
                                      try {
                                        const res = await authedFetch("/api/whatsapp/send", {
                                          method: "POST",
                                          headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify({
                                            action: "due_reminder",
                                            playerId: item.player.id,
                                            to: item.player.mobile,
                                            name: item.player.name,
                                            amount: item.amount,
                                            link: link,
                                          })
                                        });
                                        if (res.ok) {
                                          toast("WhatsApp API reminder sent successfully!", "success");
                                        } else {
                                          const err = await res.json();
                                          let detailsStr = "";
                                          if (err.details) {
                                            detailsStr = `\nDetails: ${err.details.message || JSON.stringify(err.details)}`;
                                          }
                                          toast(`Failed: ${err.error || "Network error"}${detailsStr}`, "error");
                                        }
                                      } catch(e: any) {
                                        toast(`Failed: ${e.message || "Failed to send WhatsApp API reminder."}`, "error");
                                      }
                                    }}
                                    className="bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-400 font-bold text-[9px] uppercase tracking-widest px-2 py-1 rounded transition whitespace-nowrap"
                                  >
                                    WA API
                                  </button>

                                  {item.player.email && (
                                     <button
                                       onClick={async () => {
                                         const link = `${window.location.origin}/pay/${item.player.id}`;
                                         try {
                                           const reminderTemplate = store.appConfig?.emailTemplates?.due_reminder || defaultTemplate;
                                           const renderTpl = (txt: string) => {
                                             return txt
                                               .replace(/{{clubName}}/g, store.appConfig?.clubName || "Kavach Play")
                                               .replace(/{{playerName}}/g, item.player.name || "Player")
                                               .replace(/{{amount}}/g, `₹${item.amount}`)
                                               .replace(/{{duesText}}/g, item.desc)
                                               .replace(/{{link}}/g, link);
                                           };
                                           const res = await authedFetch("/api/email/send", {
                                             method: "POST",
                                             headers: { "Content-Type": "application/json" },
                                             body: JSON.stringify({
                                               action: "due_reminder",
                                               playerId: item.player.id,
                                               to: [item.player.email],
                                               subject: renderTpl(reminderTemplate.subject),
                                               text: renderTpl(reminderTemplate.body),
                                               config: store.appConfig,
                                             })
                                           });

                                           if (!res.ok) {
                                             const errData = await res.json().catch(() => ({}));
                                             throw new Error(errData.error || "Network error");
                                           }

                                           toast("Email reminder sent successfully!", "success");
                                         } catch (e: any) {
                                           toast(`Failed: ${e.message || "Failed to send email reminder."}`, "error");
                                         }
                                       }}
                                       className="bg-accent/20 hover:bg-accent/30 text-accent font-bold text-[9px] uppercase tracking-widest px-2 py-1 rounded transition whitespace-nowrap"
                                     >
                                       Email
                                     </button>
                                  )}
                                  <button
                                    onClick={() => {
                                      const link = `${window.location.origin}/pay/${item.player.id}`;
                                      navigator.clipboard.writeText(link);
                                      toast("Payment link copied to clipboard!\n" + link, "success");
                                    }}
                                    className="bg-accent/20 hover:bg-accent/30 text-accent font-bold text-[9px] uppercase tracking-widest px-2 py-1 rounded transition whitespace-nowrap"
                                  >
                                    Copy Link
                                  </button>
                                </div>
                              </div>
                            );
                         })}
                      </div>
                      )}
                    </div>
                  );
                })
            )}
          </div>
        </div>
        );
      })()}
    </div>
  );
}

const MANUAL_METHODS: { key: ManualPaymentMethod; label: string; desc: string }[] = [
  { key: "cash_collected", label: "Cash Collected", desc: "Counted as fee collected" },
  { key: "deposited_directly", label: "Deposited Directly", desc: "Counted as fee collected" },
  { key: "club_sponsored", label: "Club Sponsored", desc: "Full amount as offset (₹0 collected)" },
  { key: "part_of_plan", label: "Part of Other Plan", desc: "Enter split: collected + offset" },
];

/** Header and rows are separate grids, so every track is fixed (no `auto`) to keep columns aligned. */
const DUES_TABLE_COLS = "grid grid-cols-[minmax(0,1fr)_64px_minmax(0,1.2fr)_84px] sm:grid-cols-[minmax(0,1fr)_96px_minmax(0,1.6fr)_176px] gap-2 sm:gap-3";

function DuesTableView({ store, isSuperAdmin }: { store: any; isSuperAdmin?: boolean }) {
  type SortKey = "player" | "amount" | "type";
  type SortDir = "asc" | "desc";
  const [sortKey, setSortKey] = useState<SortKey>("player");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [searchPlayer, setSearchPlayer] = useState("");
  const [payModal, setPayModal] = useState<{
    uid: string;
    type: "match" | "other";
    playerId: string;
    matchId?: string;
    playerName: string;
    amount: number;
    desc: string;
    isLateFee?: boolean;
    isVirtual?: boolean;
  } | null>(null);
  const [exemptModal, setExemptModal] = useState<{
    playerId: string;
    playerName: string;
    matchId: string;
    matchLabel: string;
  } | null>(null);

  const allDues = useMemo(() => {
    const dues: {
      uid: string;
      type: "match" | "other";
      playerName: string;
      playerId: string;
      matchId?: string;
      amount: number;
      desc: string;
      isLateFee?: boolean;
      isVirtual?: boolean;
    }[] = [];
    store.players.forEach((p: any) => {
      if (p.disabled || p.mergedInto) return;
      store.payments
        .filter((pay: any) => pay.playerId === p.id && pay.status === "Unpaid")
        .forEach((pay: any) => {
          const m = store.matches.find((mx: any) => mx.id === pay.matchId);
          if (m && isMatchBillable(m)) {
            const cls = classifyMatchPayment(pay, m.fee || 0);
            if (cls.outstanding <= 0) return;
            dues.push({
              uid: pay.id,
              type: "match",
              playerName: p.name,
              playerId: p.id,
              matchId: m.id,
              amount: cls.outstanding,
              desc: `vs ${m.opponent || m.title || "Match"} (${formatDate(m.date)})`,
            });
          }
        });
      store.otherFees
        .filter((f: any) => f.playerId === p.id && f.status === "Unpaid")
        .forEach((f: any) => {
          dues.push({
            uid: f.id,
            type: "other",
            playerName: p.name,
            playerId: p.id,
            amount: f.amount,
            desc: f.title,
            isLateFee: !!(f.templateId && f.templateId.startsWith("latefee_")),
          });
        });

      store.payments
        .filter((pay: any) => pay.playerId === p.id && pay.status === "Unpaid" && (pay.feeOverride === undefined || pay.feeOverride > 0))
        .forEach((pay: any) => {
          const m = store.matches.find((mx: any) => mx.id === pay.matchId);
          if (!m || !isMatchBillable(m)) return;
          const matchLabel = `vs ${m.opponent || "Match"} (${formatDate(m.date)})`;
          const exempted = store.otherFees.some(
            (f: any) => f.playerId === p.id && isLateFeeExemption(f, m.id),
          );
          if (exempted) return;
          const alreadyRecorded = store.otherFees.some(
            (f: any) => f.playerId === p.id && isRecordedLateFee(f, m.id, matchLabel),
          );
          if (alreadyRecorded) return;
          const fees = computeLateFees(m.date, m.id, p.id, matchLabel);
          fees.forEach((lf: any, idx: number) => {
            dues.push({
              uid: `latefee_${pay.id}_${idx}`,
              type: "other",
              playerName: p.name,
              playerId: p.id,
              matchId: m.id,
              amount: lf.amount,
              desc: lf.label,
              isLateFee: true,
              isVirtual: true,
            });
          });
        });
    });
    return dues;
  }, [store.players, store.payments, store.otherFees, store.matches]);

  const filtered = useMemo(() => {
    let list = allDues.filter((d) => d.amount > 0);
    if (searchPlayer) {
      list = list.filter((d) =>
        d.playerName.toLowerCase().includes(searchPlayer.toLowerCase()),
      );
    }
    list.sort((a, b) => {
      let cmp = 0;
      if (sortKey === "player") cmp = a.playerName.localeCompare(b.playerName);
      else if (sortKey === "amount") cmp = a.amount - b.amount;
      else cmp = a.type.localeCompare(b.type);
      return sortDir === "asc" ? cmp : -cmp;
    });
    return list;
  }, [allDues, searchPlayer, sortKey, sortDir]);

  const grandTotal = filtered.reduce((s, d) => s + d.amount, 0);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const SortHeader = ({ label, sKey }: { label: string; sKey: SortKey }) => (
    <button
      onClick={() => toggleSort(sKey)}
      className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-text-secondary hover:text-text-primary transition"
    >
      {label}
      <ArrowUpDown className={`w-3 h-3 ${sortKey === sKey ? "text-accent" : "text-text-primary/30"}`} />
    </button>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h2 className="text-xl font-bold tracking-tight text-text-primary">
          All Dues
          <span className="ml-2 text-sm text-rose-400 font-mono">₹{grandTotal}</span>
        </h2>
        <input
          type="text"
          placeholder="Filter by player name..."
          value={searchPlayer}
          onChange={(e) => setSearchPlayer(e.target.value)}
          className="bg-surface-hover border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent text-text-primary sm:max-w-xs w-full"
        />
      </div>

      <div className="bg-surface rounded-xl border border-border overflow-hidden">
        <div data-testid="dues-table-header" className={`${DUES_TABLE_COLS} px-3 sm:px-4 py-3 bg-surface-hover border-b border-border items-center`}>
          <SortHeader label="Player" sKey="player" />
          <div className="flex justify-end"><SortHeader label="Amount" sKey="amount" /></div>
          <SortHeader label="Description" sKey="type" />
          <span className="text-right text-[10px] font-bold uppercase tracking-widest text-text-secondary">Action</span>
        </div>

        {filtered.length === 0 ? (
          <div className="text-center py-10 text-text-muted italic text-sm">
            No dues found.
          </div>
        ) : (
          <div className="divide-y divide-white/5 max-h-[60vh] overflow-y-auto">
            {filtered.map((d) => (
              <div
                key={d.uid}
                data-testid="dues-table-row"
                className={`${DUES_TABLE_COLS} px-3 sm:px-4 py-3 items-center hover:bg-surface-hover transition`}
              >
                <span className="min-w-0 text-sm font-semibold text-text-primary truncate" title={d.playerName}>{d.playerName}</span>
                <span className="text-right text-sm font-mono tabular-nums text-rose-700">₹{d.amount}</span>
                <div className="min-w-0">
                  <span className="text-xs sm:text-sm text-text-secondary truncate block" title={d.desc}>{d.desc}</span>
                  <span className={`text-[9px] font-bold uppercase tracking-widest ${d.isLateFee ? "text-orange-700" : d.type === "match" ? "text-blue-700" : "text-amber-700"}`}>
                    {d.isLateFee ? "Late Fee" : d.type === "match" ? "Match Fee" : "Other Fee"}
                  </span>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-1.5">
                  {d.isLateFee && d.isVirtual && isSuperAdmin && d.matchId && (
                    <button
                      onClick={() => setExemptModal({ playerId: d.playerId, playerName: d.playerName, matchId: d.matchId!, matchLabel: d.desc })}
                      className="min-h-[32px] bg-amber-50 border border-amber-200 hover:bg-amber-100 text-amber-800 font-bold text-[9px] uppercase tracking-widest px-2 py-1.5 rounded-lg transition whitespace-nowrap cursor-pointer"
                      title="Exempt this player from late fees for this match"
                    >
                      Exempt
                    </button>
                  )}
                  <button
                    onClick={() => setPayModal(d)}
                    className="min-h-[32px] bg-accent/20 hover:bg-accent/30 text-accent font-bold text-[10px] uppercase tracking-widest px-2 sm:px-3 py-1.5 rounded-lg transition whitespace-nowrap cursor-pointer"
                  >
                    Mark Paid
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {payModal && (
        <MarkPaidModal
          due={payModal}
          store={store}
          onClose={() => setPayModal(null)}
        />
      )}

      {exemptModal && (
        <ExemptLateFeeModal
          playerId={exemptModal.playerId}
          playerName={exemptModal.playerName}
          matchId={exemptModal.matchId}
          matchLabel={exemptModal.matchLabel}
          store={store}
          onClose={() => setExemptModal(null)}
        />
      )}
    </div>
  );
}

function ExemptLateFeeModal({
  playerId,
  playerName,
  matchId,
  matchLabel,
  store,
  onClose,
}: {
  playerId: string;
  playerName: string;
  matchId: string;
  matchLabel: string;
  store: any;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);

  const handleExempt = async () => {
    // One exemption per (player, match): never create a second record for the same pair.
    if ((store.otherFees || []).some((f: any) => f.playerId === playerId && isLateFeeExemption(f, matchId))) {
      toast(`${playerName} is already exempt from late fees for this match.`, "success");
      onClose();
      return;
    }
    setSaving(true);
    try {
      await store.addOtherFee(playerId, {
        title: `Late Fee Exemption:${matchId}`,
        amount: 0,
        comment: `Exempted from late fees for ${matchLabel}`,
        templateId: `latefee_exempt_${matchId}`,
      });
      onClose();
    } catch {
      toast("Failed to create exemption.", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm" onClick={onClose}>
      <div
        className="bg-surface rounded-xl p-5 max-w-sm w-full border border-border space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-text-primary text-sm flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-400" />
            Exempt Late Fee
          </h3>
          <button onClick={onClose} className="text-text-muted hover:text-text-primary p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="bg-amber-500/10 border border-amber-500/20 rounded-lg p-3 space-y-1">
          <p className="text-sm font-semibold text-text-primary">{playerName}</p>
          <p className="text-xs text-text-secondary">{matchLabel}</p>
        </div>

        <p className="text-xs text-text-muted">
          This exempts only {playerName} from late fee penalties for this one match. Other matches and other players are not affected.
        </p>

        <div className="flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 bg-surface-hover hover:bg-surface-hover text-text-secondary font-bold text-xs uppercase tracking-widest px-4 py-2.5 rounded-lg transition border border-border"
          >
            Cancel
          </button>
          <button
            onClick={handleExempt}
            disabled={saving}
            className="flex-1 bg-amber-500/20 hover:bg-amber-500/30 text-amber-400 font-bold text-xs uppercase tracking-widest px-4 py-2.5 rounded-lg transition border border-amber-500/30 disabled:opacity-50"
          >
            {saving ? "Saving..." : "Confirm Exemption"}
          </button>
        </div>
      </div>
    </div>
  );
}

function MarkPaidModal({
  due,
  store,
  onClose,
}: {
  due: {
    uid: string;
    type: "match" | "other";
    playerId: string;
    matchId?: string;
    playerName: string;
    amount: number;
    desc: string;
    isLateFee?: boolean;
    isVirtual?: boolean;
  };
  store: any;
  onClose: () => void;
}) {
  const [selectedMethod, setSelectedMethod] = useState<ManualPaymentMethod | null>(null);
  const { toast } = useToast();
  const [collectedAmount, setCollectedAmount] = useState(String(Math.min(350, due.amount)));
  const [saving, setSaving] = useState(false);

  const handleConfirm = async () => {
    if (!selectedMethod) return;
    setSaving(true);
    try {
      let feeCollectedAmt: number | undefined;
      let feeOffsetAmt: number | undefined;

      if (selectedMethod === "cash_collected" || selectedMethod === "deposited_directly") {
        feeCollectedAmt = due.amount;
        feeOffsetAmt = 0;
      } else if (selectedMethod === "club_sponsored") {
        feeCollectedAmt = 0;
        feeOffsetAmt = due.amount;
      } else if (selectedMethod === "part_of_plan") {
        const collected = Math.max(0, Math.min(due.amount, Number(collectedAmount) || 0));
        feeCollectedAmt = collected;
        feeOffsetAmt = due.amount - collected;
      }

      const methodLabel = MANUAL_METHODS.find((m) => m.key === selectedMethod)?.label || selectedMethod;

      if (due.isVirtual && due.isLateFee) {
        const existingLateFee = store.otherFees.some(
          (f: any) =>
            f.playerId === due.playerId &&
            f.templateId === `latefee_${due.matchId}` &&
            f.status !== "Cancelled",
        );
        if (!existingLateFee) {
          const feeId = await store.addOtherFee(due.playerId, {
            title: due.desc,
            amount: due.amount,
            comment: "Auto-levied late fee penalty (admin marked paid)",
            templateId: `latefee_${due.matchId}`,
          });
          if (feeId) await store.updateOtherFeeStatus(due.playerId, feeId, "Paid", "manual");
        }
      } else if (due.type === "match" && due.matchId) {
        await store.updatePaymentStatus(
          due.uid,
          "Paid",
          due.matchId,
          undefined,
          "manual",
          methodLabel,
          selectedMethod,
          feeCollectedAmt,
          feeOffsetAmt,
        );
      } else {
        await store.updateOtherFeeStatus(due.playerId, due.uid, "Paid", "manual");
      }
      onClose();
    } catch {
      toast("Failed to update payment status.", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm" onClick={onClose}>
      <div
        className="bg-surface rounded-xl p-5 max-w-sm w-full border border-border space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-text-primary text-sm">Mark as Paid</h3>
          <button onClick={onClose} className="text-text-muted hover:text-text-primary p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="bg-surface-hover rounded-lg p-3 space-y-1">
          <p className="text-sm font-semibold text-text-primary">{due.playerName}</p>
          <p className="text-xs text-text-muted">{due.desc}</p>
          <p className="text-lg font-black text-rose-400">₹{due.amount}</p>
        </div>

        <div className="space-y-2">
          <p className="text-[10px] font-bold uppercase tracking-widest text-text-secondary">Payment Method</p>
          {MANUAL_METHODS.map((m) => (
            <button
              key={m.key}
              onClick={() => setSelectedMethod(m.key)}
              className={`w-full text-left p-3 rounded-lg border transition ${
                selectedMethod === m.key
                  ? "border-accent bg-accent/10 text-text-primary"
                  : "border-border text-text-secondary hover:bg-surface-hover"
              }`}
            >
              <span className="text-sm font-bold">{m.label}</span>
              <span className="block text-[10px] text-text-muted mt-0.5">{m.desc}</span>
            </button>
          ))}
        </div>

        {selectedMethod === "part_of_plan" && (
          <div className="space-y-2 bg-surface-hover rounded-lg p-3">
            <label className="text-[10px] font-bold uppercase tracking-widest text-text-secondary block">
              Amount to count as Fee Collected
            </label>
            <input
              type="number"
              value={collectedAmount}
              onChange={(e) => setCollectedAmount(e.target.value)}
              min={0}
              max={due.amount}
              className="w-full bg-surface-hover border border-border rounded-lg px-3 py-2 text-sm text-text-primary focus:border-accent focus:outline-none"
            />
            <div className="flex justify-between text-xs text-text-muted">
              <span>Collected: ₹{Math.max(0, Math.min(due.amount, Number(collectedAmount) || 0))}</span>
              <span>Offset: ₹{Math.max(0, due.amount - Math.min(due.amount, Number(collectedAmount) || 0))}</span>
            </div>
          </div>
        )}

        <button
          onClick={handleConfirm}
          disabled={!selectedMethod || saving}
          className="w-full bg-accent text-text-accent font-bold uppercase tracking-widest text-xs py-3 rounded-xl hover:bg-accent/90 transition disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          <Check className="w-4 h-4" />
          {saving ? "Saving..." : "Confirm Payment"}
        </button>
      </div>
    </div>
  );
}
