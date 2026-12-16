// MODEL-BG-SPEC-01: whether an unattended turn may run is a property of the model's own record, never of its id or of Home's
// configuration. The flag lives on the chat record's turn budget (`background_turns`, absent means false), so every proactive
// feature asks this one function: the morning note (morningNote.ts) and the scheduled turn task (executor.ts).
import { chatCatalogEntry, MEASURED_UNATTENDED } from "@/lib/modelCatalog";
import { cachedRoleHealth } from "@/lib/roleHealth";
import { getHouseholdSettingValue } from "@/lib/settings";

/** The record's own word about unattended turns. No model, no record, no turn budget: false (rule 8, fail safe). */
function recordAllows(engineModelId: string | undefined): boolean {
  const entry = chatCatalogEntry(engineModelId);
  if (entry) return entry.turn_budget?.background_turns === true;
  return engineModelId !== undefined && Object.hasOwn(MEASURED_UNATTENDED, engineModelId);
}

/** The model the engine runs right now: what the last health read reported, or the household's own pick until it reports one.
 * An empty setting counts as unnamed, so a fresh install reads the same as no pick at all. */
function runningChatModel(): string | undefined {
  const reported = cachedRoleHealth("chat")?.modelId;
  if (reported) return reported;
  const picked = getHouseholdSettingValue("chat.model_id");
  return typeof picked === "string" && picked ? picked : undefined;
}

/** True only when the model the engine actually runs carries a record whose turn budget says `background_turns` is true.
 * A model named nowhere, a model with no record, or a read that throws all read false (rule 8, fail safe). The answer arrives
 * at once whenever the running model is already known, and as a promise only when the engine still has to be asked. */
export function modelAllowsBackgroundTurns(): boolean | Promise<boolean> {
  try {
    const running = runningChatModel();
    if (running) return recordAllows(running);
    // Nothing named yet: ask the engine, which names the model it runs, and read that model's record.
    // Imported late: a static import of the turn budget closes a module cycle through the project tool table.
    return import("@/lib/turnMachine/budget").then(({ resolveTurnBudgetAndEngineModel }) => resolveTurnBudgetAndEngineModel()).then(({ engineModelId }) => recordAllows(engineModelId ?? runningChatModel()));
  } catch {
    return false;
  }
}

/** The same question from the last health read alone, for a caller that has to decide without waiting: building the morning
 * note's checks is synchronous, so it reads what the engine already reported instead of asking the engine again. */
export function knownModelAllowsBackgroundTurns(): boolean {
  try {
    return recordAllows(runningChatModel());
  } catch {
    return false;
  }
}