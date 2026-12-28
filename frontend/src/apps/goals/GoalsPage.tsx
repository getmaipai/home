import { useContext, useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Button } from "@maipai/ui/src/ui/button";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { api, type GoalBody, type GoalStatus } from "@/lib/api";
import { isChildOrGuestRole } from "@/lib/audience";
import { notify } from "@/lib/notify";
import { useHubMutation } from "@/lib/useHubMutation";
import { GoalItem } from "./GoalItem";
import { GoalForm } from "./GoalForm";

/** HOME-09: the person's own goals. A review opens a guided chat; Done today marks the daily practice. Adults and teens only. */
export function GoalsPage() {
  const person = useContext(WakeWordPersonContext);
  const client = useQueryClient();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const allowed = !!person && !isChildOrGuestRole(person.role);
  const query = useQuery({ queryKey: ["goals"], queryFn: api.goals, enabled: allowed });
  // A reply that is not a list (an empty {}) reads as no goals, never a crash.
  const goals = Array.isArray(query.data) ? query.data : [];
  const refresh = () => { void client.invalidateQueries({ queryKey: ["goals"] }); };
  const add = useHubMutation({ verb: "save the goal", mutationFn: (body: GoalBody) => api.createGoal(body), onSuccess: () => { setAdding(false); refresh(); } });
  const change = useHubMutation({ verb: "change the goal", mutationFn: (v: { id: string; body: Partial<GoalBody> & { status?: GoalStatus } }) => api.updateGoal(v.id, v.body), onSuccess: refresh });
  const bringBack = useHubMutation({ verb: "bring the goal back", mutationFn: (id: string) => api.restoreGoal(id), onSuccess: refresh });
  const remove = useHubMutation({
    verb: "delete the goal", mutationFn: (id: string) => api.deleteGoal(id),
    onSuccess: (_done, id) => { refresh(); notify.info(i18n._({ id: "Goal deleted.", message: "Goal deleted." }), { action: { label: i18n._({ id: "Undo", message: "Undo" }), onClick: () => void bringBack.run(id) } }); },
  });
  const done = useHubMutation({ verb: "mark today done", mutationFn: (id: string) => api.goalPracticeDone(id), onSuccess: refresh });
  const takeBack = useHubMutation({ verb: "take back today's mark", mutationFn: (id: string) => api.goalPracticeUndo(id), onSuccess: refresh });
  const review = useHubMutation({
    verb: "start the review", mutationFn: (id: string) => api.startGoalReview(id),
    onSuccess: (started) => { if (started?.conversation_id) navigate(`/chat?conversation=${encodeURIComponent(started.conversation_id)}&ask=${encodeURIComponent(started.ask ?? "")}`); },
  });
  const busy = add.busy || change.busy || remove.busy || done.busy || takeBack.busy || review.busy;
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-4">
      <h1 className="m-0 text-title">{i18n._({ id: "Goals", message: "Goals" })}</h1>
      {allowed && !adding ? <Button onClick={() => setAdding(true)}>{i18n._({ id: "Add a goal", message: "Add a goal" })}</Button> : null}
    </header>
    {!allowed ? <p className="m-0 p-4 text-muted-foreground">{i18n._({ id: "Goals are for adults and teens.", message: "Goals are for adults and teens." })}</p> : null}
    {adding ? <GoalForm busy={add.busy} onCancel={() => setAdding(false)} onSave={(body) => void add.run(body)} /> : null}
    {allowed ? <ul className="m-0 p-4">
      {goals.map((goal) => <GoalItem key={goal.id} goal={goal} actions={{
        busy,
        save: (id, body) => change.run({ id, body }),
        setStatus: (id, status) => void change.run({ id, body: { status } }),
        remove: (id) => void remove.run(id), review: (id) => void review.run(id), markDone: (id) => void done.run(id), takeBack: (id) => void takeBack.run(id),
      }} />)}
      {query.data && goals.length === 0 && !adding ? <li className="list-none py-3 text-muted-foreground">{i18n._({ id: "No goals yet. Add one, or ask in chat: \"I want to learn guitar\".", message: "No goals yet. Add one, or ask in chat: \"I want to learn guitar\"." })}</li> : null}
    </ul> : null}
    {query.isError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={i18n._({ id: "Could not load your goals. Check your connection and try again.", message: "Could not load your goals. Check your connection and try again." })} action={{ label: i18n._({ id: "Retry", message: "Retry" }), onSelect: () => void query.refetch() }} /> : null}
  </section>;
}
