import { i18n } from "@lingui/core";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Label } from "@maipai/ui/src/ui/label";
import { api, type Errand } from "@/lib/api";
import { useHubMutation } from "@/lib/useHubMutation";
import { notify } from "@/lib/notify";
import { HouseScenePicker, useCanGrantHouse } from "@/apps/reminders/HouseScenePicker";
import { HouseDevicePicker } from "@/apps/reminders/HouseDevicePicker";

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
  const [scenes, setScenes] = useState<string[]>([]);
  const [devices, setDevices] = useState<string[]>([]);
  // HOME-02: an adult can start a task for the family (the other adults see and answer it). Off by default; the route refuses anyone who is not an adult.
  const canShare = useCanGrantHouse();
  const [forFamily, setForFamily] = useState(false);
  const create = useHubMutation({ verb: "start that errand", mutationFn: async () => {
    const made = await api.createErrand(goal.trim(), canShare && forFamily ? "adults" : undefined);
    if (scenes.length > 0 && made?.id) {
      const granted = await api.grantErrandHouse(made.id, scenes).catch(() => null);
      if (granted) notify.success(i18n._({ id: "Can run: {scenes}.", message: "Can run: {scenes}.", values: { scenes: granted.scope.join(", ") } }));
      else notify.warning(i18n._({ id: "The task started, but I could not let it run those scenes. Open the task and try again.", message: "The task started, but I could not let it run those scenes. Open the task and try again." }));
    }
    // One grant per device, so each can be taken back on its own from the task page.
    for (const name of devices) {
      if (!made?.id) break;
      const granted = await api.grantErrandHouse(made.id, [`device: ${name}`]).catch((error: unknown) => (error instanceof Error ? error : null));
      if (granted && !(granted instanceof Error)) notify.success(i18n._({ id: "This can turn on or off: {devices}.", message: "This can turn on or off: {devices}.", values: { devices: name } }));
      else notify.warning(granted instanceof Error && granted.message ? granted.message : i18n._({ id: "The task started, but I could not let it use {device}. Open the task and try again.", message: "The task started, but I could not let it use {device}. Open the task and try again.", values: { device: name } }));
    }
    return made;
  }, onSuccess: () => { setGoal(""); setForFamily(false); setScenes([]); setDevices([]); done(); } });
  const answer = useHubMutation({ verb: "send your choice", mutationFn: (input: { id: string; choice: number }) => api.answerErrand(input.id, input.choice), onSuccess: done });
  const act = useHubMutation({ verb: "change that errand", mutationFn: (input: { id: string; action: "pause" | "resume" | "cancel" }) => api.errandAction(input.id, input.action), onSuccess: done });
  const [outcomes, setOutcomes] = useState<Record<string, string>>({});
  const saveOutcome = useHubMutation({ verb: "save how the call went", mutationFn: (input: { id: string; outcome: string }) => api.errandOutcome(input.id, input.outcome), onSuccess: done });
  const rows = query.data ?? [];
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
    <header className="border-b px-4 py-4">
      <p className="m-0 text-supporting tracking-wider text-muted-foreground">{i18n._({ id: "SMART LIST", message: "SMART LIST" })}</p>
      <h1 className="m-0 text-title">{i18n._({ id: "Errands", message: "Errands" })}</h1>
    </header>
    <form className="flex flex-col gap-4 border-b p-4" onSubmit={(event) => { event.preventDefault(); if (goal.trim().length >= 3) void create.run(undefined); }}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="grid min-w-0 gap-1 sm:flex-1"><span>{i18n._({ id: "What should Home find out?", message: "What should Home find out?" })}</span><Input value={goal} maxLength={500} onChange={(event) => setGoal(event.target.value)} /></label>
        <Button type="submit" disabled={create.busy || goal.trim().length < 3}>{i18n._({ id: "Start errand", message: "Start errand" })}</Button>
      </div>
      {canShare ? <div className="flex items-start gap-2">
        <Checkbox id="errand-for-family" checked={forFamily} onCheckedChange={(value) => setForFamily(value === true)} />
        <div className="grid gap-0.5">
          <Label htmlFor="errand-for-family">{i18n._({ id: "For the family", message: "For the family" })}</Label>
          <span className="text-supporting text-muted-foreground">{i18n._({ id: "The other adults in your household can see this task and answer its questions. Children cannot.", message: "The other adults in your household can see this task and answer its questions. Children cannot." })}</span>
        </div>
      </div> : null}
      <HouseScenePicker selected={scenes} onChange={setScenes} />
      <HouseDevicePicker selected={devices} onChange={setDevices} />
    </form>
    <ul className="m-0 list-none p-4">
      {query.data && rows.length === 0 ? <li className="py-3 text-muted-foreground">{i18n._({ id: "No errands yet. Home looks things up, asks you which, and never buys.", message: "No errands yet. Home looks things up, asks you which, and never buys." })}</li> : null}
      {rows.map((errand) => <li key={errand.id} className="grid gap-3 border-b py-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="m-0 min-w-0 break-words"><Link className="underline" to={`/activity/tasks/${encodeURIComponent(errand.id)}`}>{errand.goal}</Link></p>
          <div className="flex items-center gap-2">
            <Badge variant={errand.status === "waiting" ? "secondary" : "outline"}>{stateLabel(errand)}</Badge>
            {errand.status === "working" || errand.status === "waiting" ? <Button variant="outline" disabled={act.busy} onClick={() => void act.run({ id: errand.id, action: "pause" })}>{i18n._({ id: "Pause", message: "Pause" })}</Button> : null}
            {errand.status === "paused" ? <Button variant="outline" disabled={act.busy} onClick={() => void act.run({ id: errand.id, action: "resume" })}>{i18n._({ id: "Resume", message: "Resume" })}</Button> : null}
            {errand.status === "working" || errand.status === "waiting" || errand.status === "paused" ? <Button variant="outline" disabled={act.busy} onClick={() => void act.run({ id: errand.id, action: "cancel" })}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button> : null}
          </div>
        </div>
        {errand.status === "waiting" ? <div className="grid gap-2">
          <p className="m-0">{errand.question}</p>
          {errand.choices.map((choice, index) => <div key={choice.url} className="flex flex-col gap-1">
            <div><Button variant="outline" disabled={answer.busy} onClick={() => void answer.run({ id: errand.id, choice: index })}>{choice.title}</Button></div>
            {choice.detail ? <p className="m-0 text-supporting text-muted-foreground">{choice.detail}</p> : null}
          </div>)}
          {errand.choices.length === 0 ? <Link className="underline" to={`/activity/tasks/${encodeURIComponent(errand.id)}`}>{i18n._({ id: "Open task to answer", message: "Open task to answer" })}</Link> : null}
        </div> : null}
        {errand.status === "done" && errand.link ? <a className="underline" href={errand.link} target="_blank" rel="noreferrer noopener">{i18n._({ id: "Open the page you picked", message: "Open the page you picked" })}</a> : null}
        {errand.call_sheet ? <div className="grid gap-2 rounded-md border p-3">
          <p className="m-0 font-medium">{i18n._({ id: "Call sheet", message: "Call sheet" })}</p>
          {errand.call_sheet.tel ? <div><Button asChild variant="outline"><a href={errand.call_sheet.tel}>{i18n._({ id: "Call {number}", message: "Call {number}", values: { number: errand.call_sheet.phone ?? "" } })}</a></Button></div> : <p className="m-0 text-muted-foreground">{i18n._({ id: "No phone number was found. Open the page to look for one.", message: "No phone number was found. Open the page to look for one." })}</p>}
          {errand.call_sheet.hours ? <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "Open: {hours}", message: "Open: {hours}", values: { hours: errand.call_sheet.hours } })}</p> : null}
          <p className="m-0 whitespace-pre-wrap break-words">{errand.call_sheet.script}</p>
          <label className="grid gap-1"><span>{i18n._({ id: "How did the call go?", message: "How did the call go?" })}</span>
            <Textarea maxLength={500} value={outcomes[errand.id] ?? errand.call_sheet.outcome ?? ""} onChange={(event) => setOutcomes((current) => ({ ...current, [errand.id]: event.target.value }))} />
          </label>
          <div><Button variant="outline" disabled={saveOutcome.busy || outcomes[errand.id] === undefined} onClick={() => void saveOutcome.run({ id: errand.id, outcome: outcomes[errand.id] ?? "" })}>{i18n._({ id: "Save outcome", message: "Save outcome" })}</Button></div>
        </div> : null}
        {errand.error ? <p className="m-0 text-supporting text-muted-foreground">{errand.error}</p> : null}
      </li>)}
    </ul>
  </section>;
}
