import { MarkdownDocument } from "@/shell/pages/MarkdownDocument";
import { useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { api } from "@/lib/api";
import { useHubMutation } from "@/lib/useHubMutation";

const label = (status: string) => ({ working: "Working", waiting: "Needs your answer", paused: "Paused", done: "Done", stopped: "Stopped", failed: "Did not finish" }[status] ?? status);
export function ErrandTaskPage() {
  const { id = "" } = useParams();
  const client = useQueryClient();
  const queryKey = ["errand", id];
  const query = useQuery({ queryKey, queryFn: () => api.errand(id), refetchInterval: 15_000 });
  const action = useHubMutation({ verb: "change that errand", mutationFn: (kind: "pause" | "resume" | "cancel") => api.errandAction(id, kind), onSuccess: async () => { await Promise.all([client.invalidateQueries({ queryKey }), client.invalidateQueries({ queryKey: ["errands"] })]); } });
  const [answer, setAnswer] = useState("");
  const reply = useHubMutation({ verb: "answer that errand", mutationFn: (body: { answer?: string; choice?: number }) => body.answer !== undefined ? api.answerTask(id, body.answer) : api.answerErrand(id, body.choice ?? 0), onSuccess: async () => { setAnswer(""); await Promise.all([client.invalidateQueries({ queryKey }), client.invalidateQueries({ queryKey: ["errands"] })]); } });
  const task = query.data;
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
    <header className="border-b px-4 py-4"><p className="m-0 text-supporting tracking-wider text-muted-foreground">{i18n._({ id: "SMART LIST", message: "SMART LIST" })}</p><h1 className="m-0 text-title">{i18n._({ id: "Task", message: "Task" })}</h1></header>
    <div className="grid gap-5 p-4">
      <div><div><Button asChild variant="link"><Link to="/reminders">{i18n._({ id: "Back to errands", message: "Back to errands" })}</Link></Button></div>
        {task ? <><h2 className="m-0 break-words text-title">{task.goal}</h2><div className="mt-2 flex flex-wrap items-center gap-2"><Badge variant={task.status === "waiting" ? "secondary" : "outline"}>{i18n._({ id: label(task.status), message: label(task.status) })}</Badge>
          {(task.status === "working" || task.status === "waiting") ? <Button variant="outline" disabled={action.busy} onClick={() => void action.run("pause")}>{i18n._({ id: "Pause", message: "Pause" })}</Button> : null}
          {task.status === "paused" ? <Button variant="outline" disabled={action.busy} onClick={() => void action.run("resume")}>{i18n._({ id: "Resume", message: "Resume" })}</Button> : null}
          {["working", "waiting", "paused"].includes(task.status) ? <Button variant="outline" disabled={action.busy} onClick={() => void action.run("cancel")}>{i18n._({ id: "Stop", message: "Stop" })}</Button> : null}</div></> : query.isLoading ? <p>{i18n._({ id: "Loading task…", message: "Loading task…" })}</p> : <p>{i18n._({ id: "Task not found", message: "Task not found" })}</p>}
      </div>
      {task?.plan ? <section><h2 className="m-0 text-title">{i18n._({ id: "Plan", message: "Plan" })}</h2><ol className="grid gap-2 pl-6">{task.plan.map((step, index) => <li key={`${index}-${step}`} className={index === task.plan_progress ? "font-medium" : ""}>{index === task.plan_progress ? `${i18n._({ id: "Current step", message: "Current step" })}: ` : ""}{step}</li>)}</ol></section> : null}
      {task && (task.choices.length || task.sources.length) && !(task.result?.includes("## Sources") && !task.choices.length) ? <section><h2 className="m-0 text-title">{i18n._({ id: "Sources", message: "Sources" })}</h2><ul className="grid gap-2 pl-6">{task.choices.map((source) => <li key={`choice-${source.url}`}><a className="underline" href={source.url} target="_blank" rel="noreferrer noopener">{source.title}</a>{source.detail ? <p className="m-0 text-supporting text-muted-foreground">{source.detail}</p> : null}</li>)}{task.sources.map((source) => <li key={`source-${source.url}`}><a className="underline" href={source.url} target="_blank" rel="noreferrer noopener">{source.title}</a></li>)}</ul></section> : null}
      {task?.question ? <section><h2 className="m-0 text-title">{i18n._({ id: "Waiting for you", message: "Waiting for you" })}</h2><p className="m-0">{task.question}</p>
        {task.status === "waiting" && task.choices.length ? <div className="mt-2 flex flex-wrap gap-2">{task.choices.map((choice, index) => <Button key={`reply-${index}`} variant="outline" disabled={reply.busy} onClick={() => void reply.run({ choice: index })}>{choice.title}</Button>)}</div> : null}
        {task.status === "waiting" && !task.choices.length ? <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); const text = answer.trim(); if (text) void reply.run({ answer: text }); }}>
          <Input aria-label={i18n._({ id: "Your answer", message: "Your answer" })} value={answer} onChange={(event) => setAnswer(event.target.value)} placeholder={i18n._({ id: "Type your answer", message: "Type your answer" })} autoComplete="off" />
          <Button type="submit" disabled={reply.busy}>{i18n._({ id: "Send", message: "Send" })}</Button>
        </form> : null}
      </section> : null}
      {task?.result ? <><h2 className="m-0 text-title">{i18n._({ id: "Result", message: "Result" })}</h2><MarkdownDocument text={task.result} /></> : null}
      {task?.link ? <p className="m-0"><a className="underline" href={task.link} target="_blank" rel="noreferrer noopener">{i18n._({ id: "Open selected source", message: "Open selected source" })}</a></p> : null}
      {task?.plan && task.status === "working" ? <p className="m-0 text-muted-foreground">{task.plan_progress === null ? i18n._({ id: "Planning", message: "Planning" }) : task.plan_progress >= task.plan.length ? i18n._({ id: "Writing the result", message: "Writing the result" }) : i18n._({ id: "Step {current} of {total}: {step}", message: "Step {current} of {total}: {step}", values: { current: task.plan_progress + 1, total: task.plan.length, step: task.plan[task.plan_progress] ?? "" } })}</p> : null}
      {task?.error ? <p className="m-0 text-muted-foreground">{task.error}</p> : null}
    </div>
  </section>;
}
