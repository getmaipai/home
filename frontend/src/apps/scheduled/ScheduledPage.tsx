import { isAdultRole } from "@/lib/audience";
import { i18n } from "@lingui/core";
import { useContext } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Badge } from "@maipai/ui/src/ui/badge";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { api, isOwnerOrAdminRole } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { pausedWhen } from "./pausedWhen";
import { useHubMutation } from "@/lib/useHubMutation";

const adult = (role?: string) => !!role && (isOwnerOrAdminRole(role) || isAdultRole(role));

export function ScheduledPage() {
  const person = useContext(WakeWordPersonContext);
  const client = useQueryClient();
  const enabled = adult(person?.role);
  const tasks = useQuery({ queryKey: ["turn-schedules"], queryFn: api.turnSchedules, enabled });
  const devices = useQuery({ queryKey: ["house-schedules"], queryFn: api.houseSchedules, enabled });
  const prices = useQuery({ queryKey: ["price-watches"], queryFn: api.priceWatches, enabled });
  const reminders = useQuery({ queryKey: ["scheduled-reminders"], queryFn: api.comingUp, enabled });
  const watches = useQuery({ queryKey: ["personal-watches"], queryFn: api.personalWatches, enabled });
  const routines = useQuery({ queryKey: ["scheduled-jobs"], queryFn: api.scheduledJobs, enabled });
  const refresh = () => { void client.invalidateQueries({ queryKey: ["turn-schedules"] }); void client.invalidateQueries({ queryKey: ["house-schedules"] }); void client.invalidateQueries({ queryKey: ["price-watches"] }); void client.invalidateQueries({ queryKey: ["scheduled-reminders"] }); void client.invalidateQueries({ queryKey: ["personal-watches"] }); void client.invalidateQueries({ queryKey: ["scheduled-jobs"] }); };
  const removeTask = useHubMutation({ verb: "delete the schedule", mutationFn: api.cancelTurnSchedule, onSuccess: refresh });
  const removeDevice = useHubMutation({ verb: "delete the schedule", mutationFn: api.cancelHouseSchedule, onSuccess: refresh });
  const removePrice = useHubMutation({ verb: "delete the price watch", mutationFn: api.removePriceWatch, onSuccess: refresh });
  const removeReminder = useHubMutation({ verb: "delete the reminder", mutationFn: api.doneComingUp, onSuccess: refresh });
  const pauseTask = useHubMutation({ verb: "change the schedule", mutationFn: ({ id, paused }: { id: string; paused: boolean }) => api.pauseTurnSchedule(id, paused), onSuccess: refresh });
  const runTask = useHubMutation({ verb: "run the schedule", mutationFn: api.runTurnSchedule, onSuccess: refresh });
  const pauseDevice = useHubMutation({ verb: "change the schedule", mutationFn: ({ id, paused }: { id: string; paused: boolean }) => api.pauseHouseSchedule(id, paused), onSuccess: refresh });
  const pausePrice = useHubMutation({ verb: "change the price watch", mutationFn: ({ id, paused }: { id: string; paused: boolean }) => api.pausePriceWatch(id, paused), onSuccess: refresh });
  const runPrice = useHubMutation({ verb: "check the price watch", mutationFn: api.runPriceWatch, onSuccess: refresh });
  const stopWatch = useHubMutation({ verb: "stop the watch", mutationFn: api.stopPersonalWatch, onSuccess: refresh });
  const deleteRoutine = useHubMutation({ verb: "delete the routine", mutationFn: api.deleteScheduledJob, onSuccess: refresh });
  const failed = [tasks, devices, prices, reminders, watches, routines].find((query) => query.isError);
  const retry = () => { for (const query of [tasks, devices, prices, reminders, watches, routines]) if (query.isError) void query.refetch(); };
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
    <header className="border-b px-4 py-4"><h1 className="m-0 text-title">{i18n._({ id: "Scheduled", message: "Scheduled" })}</h1></header>
    {!enabled ? <p className="m-0 p-4">{i18n._({ id: "There is nothing scheduled here yet.", message: "There is nothing scheduled here yet." })}</p> : <ul className="m-0 list-none p-4">
      {(tasks.data?.tasks ?? []).map((row) => <li key={`task-${row.id}`} className="flex flex-wrap items-center justify-between gap-3 border-b py-4"><div><p className="m-0">{row.text}</p><p className="m-0 text-supporting text-muted-foreground">{row.next_run ? formatDate(row.next_run, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : row.time ? pausedWhen(row.time, row.days) : i18n._({ id: "No next run", message: "No next run" })}</p></div><div className="flex items-center gap-2"><Badge>{row.state}</Badge><Button variant="outline" onClick={() => void pauseTask.run({ id: row.id, paused: row.state !== "paused" })}>{row.state === "paused" ? i18n._({ id: "Resume", message: "Resume" }) : i18n._({ id: "Pause", message: "Pause" })}</Button><Button variant="outline" onClick={() => void runTask.run(row.id)}>{i18n._({ id: "Run now", message: "Run now" })}</Button><Button variant="outline" disabled={removeTask.busy} aria-label={i18n._({ id: "Delete schedule: {what}", message: "Delete schedule: {what}", values: { what: row.text } })} onClick={() => void removeTask.run(row.id)}>{i18n._({ id: "Delete", message: "Delete" })}</Button></div></li>)}
      {(devices.data?.schedules ?? []).map((row) => <li key={`device-${row.id}`} className="flex flex-wrap items-center justify-between gap-3 border-b py-4"><div><p className="m-0">{row.what}</p><p className="m-0 text-supporting text-muted-foreground">{row.when}</p></div><div className="flex items-center gap-2"><Badge>{row.state}</Badge><Button variant="outline" onClick={() => void pauseDevice.run({ id: row.id, paused: row.state !== "paused" })}>{row.state === "paused" ? i18n._({ id: "Resume", message: "Resume" }) : i18n._({ id: "Pause", message: "Pause" })}</Button><Button variant="outline" disabled={removeDevice.busy} onClick={() => void removeDevice.run(row.id)}>{i18n._({ id: "Delete", message: "Delete" })}</Button></div></li>)}
      {(prices.data ?? []).map((row) => <li key={`price-${row.id}`} className="flex flex-wrap items-center justify-between gap-3 border-b py-4"><div><p className="m-0">{row.label ?? new URL(row.url).hostname}</p><p className="m-0 text-supporting text-muted-foreground">{row.checked_at ? formatDate(row.checked_at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : i18n._({ id: "No next check shown", message: "No next check shown" })}</p></div><div className="flex items-center gap-2"><Badge>{row.paused ? i18n._({ id: "Paused", message: "Paused" }) : row.status}</Badge><Button variant="outline" onClick={() => void pausePrice.run({ id: row.id, paused: !row.paused })}>{row.paused ? i18n._({ id: "Resume", message: "Resume" }) : i18n._({ id: "Pause", message: "Pause" })}</Button><Button variant="outline" onClick={() => void runPrice.run(row.id)}>{i18n._({ id: "Run now", message: "Run now" })}</Button><Button variant="outline" disabled={removePrice.busy} onClick={() => void removePrice.run(row.id)}>{i18n._({ id: "Delete", message: "Delete" })}</Button></div></li>)}
      {(reminders.data ?? []).filter((row) => row.kind === "reminder").map((row) => <li key={`reminder-${row.id}`} className="flex flex-wrap items-center justify-between gap-3 border-b py-4"><div><p className="m-0">{row.text}</p><p className="m-0 text-supporting text-muted-foreground">{formatDate(row.at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p></div><Button variant="outline" disabled={removeReminder.busy} onClick={() => void removeReminder.run(row.id)}>{i18n._({ id: "Delete", message: "Delete" })}</Button></li>)}
      {(watches.data ?? []).filter((row) => row.status === "active").map((row) => <li key={`watch-${row.id}`} className="flex flex-wrap items-center justify-between gap-3 border-b py-4"><p className="m-0">{row.about}{row.from ? ` · ${row.from}` : ""} · {row.source}</p><Button variant="outline" disabled={stopWatch.busy} onClick={() => void stopWatch.run(row.id)}>{i18n._({ id: "Stop", message: "Stop" })}</Button></li>)}
      {(routines.data?.jobs ?? []).map((row) => <li key={`routine-${row.id}`} className="flex flex-wrap items-center justify-between gap-3 border-b py-4"><div><p className="m-0">{row.title}</p><p className="m-0 text-supporting text-muted-foreground">{row.paused ? i18n._({ id: "Paused", message: "Paused" }) : row.nextRun ? formatDate(row.nextRun, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : i18n._({ id: "No run planned", message: "No run planned" })}</p></div><Button variant="outline" disabled={deleteRoutine.busy} onClick={() => void deleteRoutine.run(row.id)}>{i18n._({ id: "Delete", message: "Delete" })}</Button></li>)}
      {tasks.data && devices.data && prices.data && reminders.data && watches.data && routines.data && !(tasks.data.tasks.length + devices.data.schedules.length + prices.data.length + reminders.data.filter((row) => row.kind === "reminder").length + watches.data.filter((row) => row.status === "active").length + routines.data.jobs.length) ? <li className="py-3 text-muted-foreground">{i18n._({ id: "Nothing scheduled yet.", message: "Nothing scheduled yet." })}</li> : null}
    </ul>}
    {failed ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={i18n._({ id: "Could not load your scheduled items. Check your connection and try again.", message: "Could not load your scheduled items. Check your connection and try again." })} action={{ label: i18n._({ id: "Retry", message: "Retry" }), onSelect: retry }} /> : null}
  </section>;
}
