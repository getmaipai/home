import { MarkdownDocument } from "@/shell/pages/MarkdownDocument";
import { useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { api, type Errand } from "@/lib/api";
import { formatRelative } from "@/lib/time";
import { useHubMutation } from "@/lib/useHubMutation";
import { notify } from "@/lib/notify";
import { HouseDevicePicker } from "@/apps/reminders/HouseDevicePicker";
import { useCanGrantHouse } from "@/apps/reminders/HouseScenePicker";

// TASK-07: one page per task at /activity/tasks/:id. It reads the one errand record (plan, step times, pages read, questions, result);
// there is no second store. The runtime has no way to add an instruction to a running task, so there is no Steer control.
const label = (status: string): string => { switch (status) { case "working": return i18n._({ id: "Running", message: "Running" }); case "waiting": return i18n._({ id: "Waiting for you", message: "Waiting for you" }); case "paused": return i18n._({ id: "Paused", message: "Paused" }); case "done": return i18n._({ id: "Done", message: "Done" }); case "stopped": return i18n._({ id: "Stopped", message: "Stopped" }); case "failed": return i18n._({ id: "Failed", message: "Failed" }); default: return status; } };
const host = (url: string): string => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
const isOpen = (status: string) => status === "working" || status === "waiting" || status === "paused";

/** One plan step's state word: finished, the one in hand (worded by the task's own state), or not reached. */
function stepState(task: Errand, index: number): string {
  if (task.status === "done" || (task.plan_progress ?? 0) > index) return i18n._({ id: "Done", message: "Done" });
  if (index > (task.plan_progress ?? 0)) return isOpen(task.status) ? i18n._({ id: "Up next", message: "Up next" }) : i18n._({ id: "Not started", message: "Not started" });
  return label(task.status);
}

export function ErrandTaskPage() {
  const { id = "" } = useParams();
  const client = useQueryClient();
  const queryKey = ["errand", id];
  const query = useQuery({ queryKey, queryFn: () => api.errand(id), refetchInterval: 15_000 });
  const refresh = async () => { await Promise.all([client.invalidateQueries({ queryKey }), client.invalidateQueries({ queryKey: ["errands"] }), client.invalidateQueries({ queryKey: ["activity-errands"] })]); };
  const action = useHubMutation({ verb: "change that errand", mutationFn: (kind: "pause" | "resume" | "cancel") => api.errandAction(id, kind), onSuccess: refresh });
  const revoke = useHubMutation({ verb: "stop allowing that", mutationFn: (grantId: string) => api.revokeErrandHouseGrant(grantId), onSuccess: async () => { notify.success(i18n._({ id: "Stopped. This task will ask you before it acts on the house.", message: "Stopped. This task will ask you before it acts on the house." })); await refresh(); } });
  const canGrant = useCanGrantHouse();
  const [addDevices, setAddDevices] = useState<string[]>([]);
  const [notAllowed, setNotAllowed] = useState<string[]>([]);
  // Each device is its own grant. One that fails never stops the others; only the failed ones stay ticked, so a retry cannot make duplicates.
  const allow = useHubMutation({ verb: "let that task use those devices", mutationFn: async (names: string[]) => {
    const failed: string[] = [];
    for (const name of names) { try { await api.grantErrandHouse(id, [`device: ${name}`]); } catch { failed.push(name); } }
    return failed;
  }, onSuccess: async (failed) => { setAddDevices(failed); setNotAllowed(failed); await refresh(); } });
  const [answer, setAnswer] = useState("");
  const [confirmStop, setConfirmStop] = useState(false);
  const reply = useHubMutation({ verb: "answer that errand", mutationFn: (body: { answer?: string; choice?: number }) => body.answer !== undefined ? api.answerTask(id, body.answer) : api.answerErrand(id, body.choice ?? 0), onSuccess: async () => { setAnswer(""); await refresh(); } });
  const task = query.data?.id ? query.data : undefined;
  const plan = Array.isArray(task?.plan) ? task.plan : null;
  const questions = Array.isArray(task?.questions) ? task.questions : [];
  const sources = task ? [...(task.choices ?? []).map((choice) => ({ title: choice.title, url: choice.url, detail: choice.detail })), ...(task.sources ?? []).map((source) => ({ ...source, detail: undefined }))] : [];
  const waitingNow = task?.status === "waiting" && !!task.question;
  // An older record may carry only the current question; show it as one open question so it can still be answered.
  const shownQuestions = waitingNow && !questions.some((entry) => entry.answer === null) ? [...questions, { question: task.question ?? "", asked_at: "", answer: null, answered_at: null }] : questions;
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
    <div className="grid gap-5 p-4">
      <div><Button asChild variant="link"><Link to="/activity">{i18n._({ id: "Back to Activity", message: "Back to Activity" })}</Link></Button>
        {task ? <><h1 className="m-0 break-words text-title">{task.goal}</h1><div className="mt-2 flex flex-wrap items-center gap-2"><Badge variant={task.status === "waiting" ? "secondary" : task.status === "failed" ? "destructive" : "outline"}>{label(task.status)}</Badge>
          {task.household && task.household !== "private" ? <Badge variant="secondary">{i18n._({ id: "Family", message: "Family" })}</Badge> : null}
          <span className="text-supporting text-muted-foreground">{i18n._({ id: "Started {when}", message: "Started {when}", values: { when: formatRelative(task.created_at) } })}</span>
          {task.can_control !== false && task.status === "paused" ? <Button variant="outline" disabled={action.busy} onClick={() => void action.run("resume")}>{i18n._({ id: "Resume", message: "Resume" })}</Button> : null}
          {task.can_control !== false && (task.status === "working" || task.status === "waiting") ? <Button variant="outline" disabled={action.busy} onClick={() => void action.run("pause")}>{i18n._({ id: "Pause", message: "Pause" })}</Button> : null}
          {task.can_control !== false && isOpen(task.status) ? <Button variant="outline" disabled={action.busy} onClick={() => setConfirmStop(true)}>{i18n._({ id: "Stop", message: "Stop" })}</Button> : null}</div></> : query.isLoading ? <p>{i18n._({ id: "Loading task…", message: "Loading task…" })}</p> : <p>{i18n._({ id: "Task not found", message: "Task not found" })}</p>}
      </div>
      {task && task.mine !== false ? (Array.isArray(task.house_grants) ? task.house_grants : []).filter((grant) => grant.state === "live").map((grant) => {
        const named = grant.scope.flatMap((entry) => { const match = /^\s*device\s*:\s*(.+)$/i.exec(entry); return match ? [match[1]!.trim()] : []; });
        const scenes = grant.scope.filter((entry) => !/^\s*device\s*:/i.test(entry));
        return <p key={grant.id} className="m-0 flex flex-wrap items-center gap-2">
          {scenes.length > 0 ? <span>{i18n._({ id: "Can run: {scenes}.", message: "Can run: {scenes}.", values: { scenes: scenes.join(", ") } })}</span> : null}
          {named.length > 0 ? <span>{i18n._({ id: "This can turn on or off: {devices}.", message: "This can turn on or off: {devices}.", values: { devices: named.join(", ") } })}</span> : null}
          <Button variant="outline" disabled={revoke.busy} aria-label={named.length > 0 && scenes.length === 0 ? i18n._({ id: "Stop allowing {devices}", message: "Stop allowing {devices}", values: { devices: named.join(", ") } }) : undefined} onClick={() => void revoke.run(grant.id)}>{i18n._({ id: "Stop allowing", message: "Stop allowing" })}</Button></p>;
      }) : null}
      {task && task.mine !== false && canGrant && isOpen(task.status) ? <div className="grid gap-2">
        <HouseDevicePicker selected={addDevices} onChange={setAddDevices} hide={(Array.isArray(task.house_grants) ? task.house_grants : []).filter((grant) => grant.state === "live").flatMap((grant) => grant.scope.flatMap((entry) => { const match = /^\s*device\s*:\s*(.+)$/i.exec(entry); return match ? [match[1]!.trim()] : []; }))} />
        {notAllowed.length > 0 ? <p role="alert" className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "{devices}: could not be allowed. Try again.", message: "{devices}: could not be allowed. Try again.", values: { devices: notAllowed.join(", ") } })}</p> : null}
        {addDevices.length > 0 ? <div><Button disabled={allow.busy} onClick={() => void allow.run(addDevices)}>{i18n._({ id: "Allow these", message: "Allow these" })}</Button></div> : null}
      </div> : null}
      {task && plan?.length ? <section><h2 className="m-0 text-section font-semibold">{i18n._({ id: "Plan", message: "Plan" })}</h2><ol className="mt-2 grid gap-2 pl-6">{plan.map((step, index) => {
        const doneAt = task.step_times?.[index];
        return <li key={`${index}-${step}`} className={(task.status === "done" || (task.plan_progress ?? 0) > index) || index !== task.plan_progress ? "" : "font-medium"}>{step}<span className="block text-supporting text-muted-foreground">{stepState(task, index)}{doneAt ? ` · ${formatRelative(doneAt)}` : ""}</span>{(task.step_actions ?? []).filter((entry) => entry.step === index).map((entry, at) => <span key={`acted-${at}`} className="block text-supporting text-muted-foreground">{entry.line}</span>)}{(task.page_reads ?? []).filter((entry) => entry.step === index).map((entry, at) => <span key={`read-${at}`} className="block text-supporting text-muted-foreground">{entry.refused ? i18n._({ id: "Did not read {where}", message: "Did not read {where}", values: { where: entry.where } }) : i18n._({ id: "Read {where}", message: "Read {where}", values: { where: entry.where } })}</span>)}</li>;
      })}</ol></section> : null}
      {task && sources.length && !(task.result?.includes("## Sources") && !task.choices?.length) ? <section><h2 className="m-0 text-section font-semibold">{i18n._({ id: "Sources", message: "Sources" })}</h2><ul className="mt-2 grid gap-2 pl-6">{sources.map((source) => <li key={source.url}><a className="underline" href={source.url} target="_blank" rel="noreferrer noopener">{source.title}</a>{host(source.url) ? <span className="block text-supporting text-muted-foreground">{host(source.url)}</span> : null}{source.detail ? <p className="m-0 text-supporting text-muted-foreground">{source.detail}</p> : null}</li>)}</ul></section> : null}
      {task && shownQuestions.length ? <section><h2 className="m-0 text-section font-semibold">{i18n._({ id: "Questions", message: "Questions" })}</h2><ul className="mt-2 grid gap-3 pl-0">{shownQuestions.map((entry, index) => <li key={`${index}-${entry.question}`} className="list-none">
        <p className="m-0">{entry.question}</p>
        {entry.answer !== null ? <p className="m-0 text-muted-foreground">{entry.answer}</p> : null}
        {entry.answer === null && waitingNow && index === shownQuestions.length - 1 ? <>
          {task.choices?.length ? <div className="mt-2 flex flex-wrap gap-2">{task.choices.map((choice, choiceIndex) => <Button key={`reply-${choiceIndex}`} variant="outline" disabled={reply.busy} onClick={() => void reply.run({ choice: choiceIndex })}>{choice.title}</Button>)}</div>
            : <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); const text = answer.trim(); if (text) void reply.run({ answer: text }); }}>
              <Input aria-label={i18n._({ id: "Your answer", message: "Your answer" })} value={answer} onChange={(event) => setAnswer(event.target.value)} placeholder={i18n._({ id: "Type your answer", message: "Type your answer" })} autoComplete="off" />
              <Button type="submit" disabled={reply.busy}>{i18n._({ id: "Send", message: "Send" })}</Button>
            </form>}</> : null}
      </li>)}</ul></section> : null}
      {task?.result && task.status === "done" ? <section><h2 className="m-0 text-section font-semibold">{i18n._({ id: "Result", message: "Result" })}</h2><MarkdownDocument text={task.result} /></section> : null}
      {task?.link ? <p className="m-0"><a className="underline" href={task.link} target="_blank" rel="noreferrer noopener">{i18n._({ id: "Open selected source", message: "Open selected source" })}</a></p> : null}
      {task?.error ? <p className="m-0 text-muted-foreground">{task.error}</p> : null}
    </div>
    <AlertDialog open={confirmStop} onOpenChange={(open) => { if (!open && !action.busy) setConfirmStop(false); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{i18n._({ id: "Stop this task?", message: "Stop this task?" })}</AlertDialogTitle>
          <AlertDialogDescription>{i18n._({ id: "It stops where it is. The pages it read are not kept.", message: "It stops where it is. The pages it read are not kept." })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={action.busy}>{i18n._({ id: "Keep going", message: "Keep going" })}</AlertDialogCancel>
          <AlertDialogAction disabled={action.busy} onClick={(event) => { event.preventDefault(); void action.run("cancel").then(() => setConfirmStop(false)); }}>{i18n._({ id: "Stop task", message: "Stop task" })}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>;
}
