import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { api, type Errand } from "@/lib/api";
import { useHubMutation } from "@/lib/useHubMutation";

export const ERRANDS_QUERY_KEY = ["errands"];

const stateLabel = (errand: Errand) => ({
  working: i18n._({ id: "Working on it", message: "Working on it" }),
  waiting: i18n._({ id: "Needs your answer", message: "Needs your answer" }),
  paused: i18n._({ id: "Paused", message: "Paused" }),
  done: i18n._({ id: "Done", message: "Done" }),
  stopped: i18n._({ id: "Stopped", message: "Stopped" }),
  failed: i18n._({ id: "Did not finish", message: "Did not finish" }),
})[errand.status];

/** ERRAND-01: a goal, worked a step at a time. The one question is answered with a button; nothing is ever bought. */
export function ErrandsView() {
  const query = useQuery({ queryKey: ERRANDS_QUERY_KEY, queryFn: api.errands, refetchInterval: 30_000 });
  const [goal, setGoal] = useState("");
  const done = () => void query.refetch();
  const create = useHubMutation({ verb: "start that errand", mutationFn: () => api.createErrand(goal.trim()), onSuccess: () => { setGoal(""); done(); } });
  const answer = useHubMutation({ verb: "send your choice", mutationFn: (input: { id: string; choice: number }) => api.answerErrand(input.id, input.choice), onSuccess: done });
  const act = useHubMutation({ verb: "change that errand", mutationFn: (input: { id: string; action: "pause" | "resume" | "cancel" }) => api.errandAction(input.id, input.action), onSuccess: done });
  const rows = query.data ?? [];
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
    <header className="border-b px-4 py-4">
      <p className="m-0 text-supporting tracking-wider text-muted-foreground">{i18n._({ id: "SMART LIST", message: "SMART LIST" })}</p>
      <h1 className="m-0 text-title">{i18n._({ id: "Errands", message: "Errands" })}</h1>
    </header>
    <form className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-end" onSubmit={(event) => { event.preventDefault(); if (goal.trim().length >= 3) void create.run(undefined); }}>
      <label className="grid min-w-0 gap-1 sm:flex-1"><span>{i18n._({ id: "What should Home find out?", message: "What should Home find out?" })}</span><Input value={goal} maxLength={500} onChange={(event) => setGoal(event.target.value)} /></label>
      <Button type="submit" disabled={create.busy || goal.trim().length < 3}>{i18n._({ id: "Start errand", message: "Start errand" })}</Button>
    </form>
    <ul className="m-0 list-none p-4">
      {query.data && rows.length === 0 ? <li className="py-3 text-muted-foreground">{i18n._({ id: "No errands yet. Home looks things up, asks you which, and never buys.", message: "No errands yet. Home looks things up, asks you which, and never buys." })}</li> : null}
      {rows.map((errand) => <li key={errand.id} className="grid gap-3 border-b py-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="m-0 min-w-0 break-words">{errand.goal}</p>
          <div className="flex items-center gap-2">
            <Badge variant={errand.status === "waiting" ? "secondary" : "outline"}>{stateLabel(errand)}</Badge>
            {errand.status === "working" || errand.status === "waiting" ? <Button variant="outline" disabled={act.busy} onClick={() => void act.run({ id: errand.id, action: "pause" })}>{i18n._({ id: "Pause", message: "Pause" })}</Button> : null}
            {errand.status === "paused" ? <Button variant="outline" disabled={act.busy} onClick={() => void act.run({ id: errand.id, action: "resume" })}>{i18n._({ id: "Resume", message: "Resume" })}</Button> : null}
            {errand.status === "working" || errand.status === "waiting" || errand.status === "paused" ? <Button variant="outline" disabled={act.busy} onClick={() => void act.run({ id: errand.id, action: "cancel" })}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button> : null}
          </div>
        </div>
        {errand.status === "waiting" ? <div className="grid gap-2">
          <p className="m-0">{i18n._({ id: "Which one should I open?", message: "Which one should I open?" })}</p>
          {errand.choices.map((choice, index) => <div key={choice.url} className="flex flex-col gap-1">
            <div><Button variant="outline" disabled={answer.busy} onClick={() => void answer.run({ id: errand.id, choice: index })}>{choice.title}</Button></div>
            {choice.detail ? <p className="m-0 text-supporting text-muted-foreground">{choice.detail}</p> : null}
          </div>)}
        </div> : null}
        {errand.status === "done" && errand.link ? <a className="underline" href={errand.link} target="_blank" rel="noreferrer noopener">{i18n._({ id: "Open the page you picked", message: "Open the page you picked" })}</a> : null}
        {errand.error ? <p className="m-0 text-supporting text-muted-foreground">{errand.error}</p> : null}
      </li>)}
    </ul>
  </section>;
}
