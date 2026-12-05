import type { FilmPlan } from "./plan";
import type { FilmRun, FilmRunState, FilmRunStage } from "./store";

export type ProductionEvent = Partial<Omit<FilmRun, "id" | "person_id" | "created_at" | "updated_at" | "plan">> & { plan?: FilmPlan | null };

/** Pure state transition for a saved film production run. Applying the same event twice has the same result. */
export function reduceProduction(state: FilmRun, event: ProductionEvent): FilmRun {
  return {
    ...state,
    ...event,
    id: state.id,
    person_id: state.person_id,
    created_at: state.created_at,
    updated_at: state.updated_at,
    state: (event.state ?? state.state) as FilmRunState,
    stage: (event.stage === undefined ? state.stage : event.stage) as FilmRunStage,
    plan: event.plan === undefined ? state.plan : event.plan,
  };
}
