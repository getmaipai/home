// PREP-51: the Progress tab. It draws one `work-status` record with shipped kit parts and never branches on the kind of work.
// Every count shown comes from the record. A list longer than one page is not drawn: AgentPlan can only count the rows it holds.
import { Fragment, useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type { WorkStatus } from "@maipai/spec/gen/ts/work-status.js";
import { AgentPlan } from "@maipai/ui/src/elements/agent-plan";
import { CodeView } from "@maipai/ui/src/elements/code-view";
import { StatusCard, type StatusCardKind } from "@maipai/ui/src/elements/status-card";
import { Button } from "@maipai/ui/src/ui/button";
import { Stack } from "@/apps/code/layout";
import { useWorkStatus, workStatusApi, type WorkRef } from "./workStatusApi";

const RESULT_KIND: Record<WorkStatus["results"][number]["state"], StatusCardKind> = { ready: "done", pending: "waiting", failed: "problem", stale: "info" };
const HELPER_KIND: Record<WorkStatus["state"], StatusCardKind> = { waiting: "waiting", working: "progress", needs_you: "attention", finished: "done", stopped: "info", problem: "problem", paused: "waiting", quiet: "info" };
const stateName = (state: WorkStatus["state"]): string => ({
  waiting: i18n._({ id: "Waiting its turn", message: "Waiting its turn" }),
  working: i18n._({ id: "Working", message: "Working" }),
  needs_you: i18n._({ id: "Needs you", message: "Needs you" }),
  finished: i18n._({ id: "Finished", message: "Finished" }),
  stopped: i18n._({ id: "Stopped", message: "Stopped" }),
  problem: i18n._({ id: "Something went wrong", message: "Something went wrong" }),
  paused: i18n._({ id: "Paused", message: "Paused" }),
  quiet: i18n._({ id: "Ready", message: "Ready" }),
})[state];

function Output({ workRef, output }: { workRef: WorkRef; output: string }) {
  const [offsets, setOffsets] = useState<number[]>([]);
  return <>
    {offsets.map((offset) => <OutputPage key={offset} workRef={workRef} output={output} offset={offset} onMore={(next) => setOffsets((held) => held.includes(next) ? held : [...held, next])} last={offset === offsets.at(-1)} />)}
    {offsets.length === 0 ? <Button type="button" variant="ghost" size="sm" onClick={() => setOffsets([0])}>{i18n._({ id: "Show full output", message: "Show full output" })}</Button> : null}
  </>;
}

function OutputPage({ workRef, output, offset, onMore, last }: { workRef: WorkRef; output: string; offset: number; onMore: (next: number) => void; last: boolean }) {
  const page = useQuery({ queryKey: ["work-status-output", workRef.kind, workRef.id, output, offset], queryFn: () => workStatusApi.output(workRef, output, offset), retry: false });
  if (page.isError) return <p>{i18n._({ id: "That output is no longer kept.", message: "That output is no longer kept." })}</p>;
  if (!page.data) return null;
  const next = page.data.next_offset;
  return <>
    <CodeView code={page.data.text} language="text" />
    {last && next !== null ? <Button type="button" variant="ghost" size="sm" onClick={() => onMore(next)}>{i18n._({ id: "Show more", message: "Show more" })}</Button> : null}
  </>;
}

/** Read only when the task is opened: AgentPlan draws a row's children then and not before. Each step is the kit's own code block, named by its label. */
function Steps({ workRef, task }: { workRef: WorkRef; task: string }) {
  const read = useQuery({ queryKey: ["work-status-steps", workRef.kind, workRef.id, task], queryFn: () => workStatusApi.steps(workRef, task), retry: false });
  if (read.isError) return <p>{i18n._({ id: "No details to show. Open the work itself to see more.", message: "No details to show. Open the work itself to see more." })}</p>;
  return <>{read.data?.steps.map((step) => {
    const label = step.exit === null || step.exit === 0 ? step.label : i18n._({ id: "{label} (failed, exit {code})", message: "{label} (failed, exit {code})", values: { label: step.label, code: step.exit } });
    return <Fragment key={step.id}>
      {step.tail ? <CodeView code={step.tail} language="text" filename={label} /> : <p>{label}</p>}
      {step.full ? <Output workRef={workRef} output={step.full} /> : null}
    </Fragment>;
  })}</>;
}

export function ProgressTab({ workRef, onShow }: { workRef: WorkRef; onShow?: () => void }) {
  const navigate = useNavigate();
  const [opened, setOpened] = useState<WorkRef[]>([]);
  const current = opened.at(-1) ?? workRef;
  const read = useWorkStatus(current);
  const back = opened.length > 0 ? <Button type="button" variant="ghost" size="sm" onClick={() => setOpened((held) => held.slice(0, -1))}>{i18n._({ id: "Back", message: "Back" })}</Button> : null;
  if (read.isError) return <Stack>{back}<p>{i18n._({ id: "Could not read the progress. Close this and open it again.", message: "Could not read the progress. Close this and open it again." })}</p></Stack>;
  const status = read.data;
  if (!status) return back;
  // Quiet with nothing in it says nothing: there is no button for it either.
  if (status.state === "quiet" && !status.needs_you.length && !status.tasks.length && !status.helpers.length && !status.results.length) return back;
  const counts = status.task_counts;
  const onePage = status.next_task_offset === null || status.next_task_offset === undefined;
  const planned = onePage && status.tasks.length > 0;
  const goal = status.goal?.text ?? i18n._({ id: "Progress", message: "Progress" });
  const asked = new Set(status.needs_you.map((item) => item.line));
  return <Stack data-slot="work-progress">
    {back}
    {planned ? null : <p className="font-medium" title={status.goal?.about ?? undefined}>{goal}</p>}
    {counts && counts.total > 0 ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "{done} done, {left} left", message: "{done} done, {left} left", values: { done: counts.done, left: counts.left } })}</p> : null}
    {status.progress && counts && status.progress.total !== counts.total ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "{done} of {total} with helpers", message: "{done} of {total} with helpers", values: { done: status.progress.done, total: status.progress.total } })}</p> : null}
    {status.progress?.stale ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "The plan may be out of date.", message: "The plan may be out of date." })}</p> : null}
    {status.line && !asked.has(status.line) ? <p className="text-supporting text-muted-foreground">{status.line}</p> : null}
    {status.claim_gap ? <StatusCard textStyle="status" kind="info" title={status.claim_gap} /> : null}
    {status.needs_you.map((item) => <StatusCard key={item.id} kind="attention" textStyle="status" title={item.line} action={item.action === "show"
      ? { label: i18n._({ id: "Show", message: "Show" }), onSelect: () => onShow?.() }
      : { label: i18n._({ id: "Open", message: "Open" }), onSelect: () => setOpened((held) => [...held, item.ref]) }} />)}
    {planned ? <AgentPlan {...(status.goal?.about ? { title: goal, "aria-description": status.goal.about } : { title: goal })} items={status.tasks.map((task) => ({
      id: task.id, text: task.text, state: task.state,
      ...(task.about ? { about: task.about } : {}),
      // A row opens when it has steps or a sentence to show.
      ...(task.steps > 0 ? { children: <Steps workRef={current} task={task.id} /> } : task.about ? { children: null } : {}),
    }))} /> : null}
    {!onePage ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "This list is too long to show here for now.", message: "This list is too long to show here for now." })}</p> : null}
    {status.helpers.map((helper) => <StatusCard key={helper.ref.id} textStyle="status" kind={HELPER_KIND[helper.state]} stateWord={stateName(helper.state)} title={helper.title} line={helper.line ?? undefined}
      action={{ label: i18n._({ id: "Open", message: "Open" }), onSelect: () => setOpened((held) => [...held, helper.ref]), tone: "quiet" }} />)}
    {status.results.map((result) => <StatusCard key={result.id} textStyle="status" kind={RESULT_KIND[result.state]} title={result.label} line={result.line ?? undefined} {...(result.thumb ? { thumb: result.thumb } : {})}
      {...(result.open ? { action: { label: i18n._({ id: "Open", message: "Open" }), onSelect: () => navigate(result.open!), tone: "quiet" as const } } : {})} />)}
  </Stack>;
}
