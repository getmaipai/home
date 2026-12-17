// DATA-LOCATION-02c (docs/dev.md "DATA-LOCATION" section (c), steps 3 to 9
// and the kill table): the move-mode child. The boot guard starts it, holding
// the machine lock and waiting synchronously, whenever the record holds a
// move with a step that is not `healthy`, so it runs before anything opens a
// database. Like hold mode it never imports @/app or @/db.
//
// What it does, in order:
// - a plan the stopped hub marked `ready`: serve the progress page, run the
//   move (copy, verify, switch, retire per class), exit 75 so the hub starts
//   on the new folders;
// - anything else unfinished (a stop, copy or delete that was killed):
//   recoverMove() abandons what had not switched and finishes what had;
// - switched folders still unproven: two boots without `healthy` roll them
//   back (exit 75), otherwise the boot is counted and the hub starts.
//
// Exit 0: boot on, the class paths did not change. Exit 75: start again, the
// class paths changed. Exit 1: the boot is refused.
import { readDataLocation } from "@maipai/core/src/dataLocation";
import { DATA_CLASSES } from "./dataClasses";
import { markOnlineStepsHealthy, noteBootAttempt, recoverMove, rollbackMove, runMove, unprovenSteps, type MoveFaultPoint } from "./dataMove";
import { resolveLocations, type BootLocations } from "./dataRecord";
import { escapeHtml, holdPage, startHoldServer } from "./holdServer";
import { readMovePlan, updateMovePlan, type MovePlan } from "./movePlan";

export const MOVE_RESTART_CODE = 75;
/** Boots on switched folders without proof before the next one rolls back. */
export const ROLLBACK_AFTER_BOOTS = 2;

function reread(locations: BootLocations): void {
  locations.record = readDataLocation(locations.recordPath, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
}

/** The progress page and health answer while the hub is stopped. */
export function moveResponse(url: URL, locations: BootLocations, plan: MovePlan | null, local: boolean): Response {
  const steps = (locations.record?.move?.steps ?? []).map((step) => {
    const title = DATA_CLASSES.find((cls) => cls.id === step.class)?.title ?? step.class;
    return { class: step.class, title, state: step.state, to: local ? step.to : step.to.split(/[\\/]/).pop() ?? "" };
  });
  if (url.pathname.startsWith("/api/")) {
    return Response.json({ state: "moving_data", moveId: plan?.moveId ?? locations.record?.move?.id ?? null, steps }, { status: url.pathname === "/api/health" ? 200 : 503 });
  }
  const words: Record<string, string> = { planned: "waiting", copying: "copying", verified: "copied and checked", switched: "moved", healthy: "moved", "deleting-old": "deleting the old copy" };
  const list = steps.map((s) => `<li>${escapeHtml(s.title)}: ${escapeHtml(words[s.state] ?? s.state)}${local ? ` (to ${escapeHtml(s.to)})` : ""}</li>`).join("");
  return holdPage(
    "MaiPai is moving your data",
    `<h1>MaiPai is moving your data</h1><p>MaiPai starts again by itself when the move is done. Robots and speakers keep working on their own meanwhile. Do not unplug any drive.</p><ul>${list}</ul>`,
    5,
  );
}

/** A test-only kill: `MAIPAI_MOVE_TEST_KILL=<point>:<class>` ends the process
 * with SIGKILL at that point, the way a power cut would. */
function testKill(): ((point: MoveFaultPoint, classId: string) => void) | undefined {
  const spec = process.env.NODE_ENV === "test" ? process.env.MAIPAI_MOVE_TEST_KILL : undefined;
  if (!spec) return undefined;
  return (point, classId) => {
    if (`${point}:${classId}` === spec) process.kill(process.pid, "SIGKILL");
  };
}

export async function runMoveMode(locations: BootLocations): Promise<number> {
  const move = locations.record?.move;
  if (!move) return 0;
  const recordPath = locations.recordPath;
  const plan = readMovePlan(recordPath);
  const ready = plan?.state === "ready" && plan.moveId === move.id && move.steps.every((step) => step.state === "planned");

  if (ready) {
    const server = startHoldServer((url, local) => moveResponse(url, locations, readMovePlan(recordPath), local));
    console.log(`Home is moving its data (port ${server.port}).`);
    updateMovePlan(recordPath, move.id, { state: "running" });
    try {
      await runMove({ locations, moves: plan.requests, moveId: move.id, fault: testKill() });
      updateMovePlan(recordPath, move.id, { state: "switched" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[move] the move stopped: ${message}`);
      recoverMove({ locations });
      updateMovePlan(recordPath, move.id, { state: "failed", message: `The move did not finish, so nothing changed for the classes that had not moved yet. ${message}` });
    }
    server.stop(true);
    return MOVE_RESTART_CODE;
  }

  if (move.steps.some((step) => step.state !== "switched" && step.state !== "healthy")) {
    // A killed stop, copy, verify or delete. Recovery is quick and creates
    // nothing, so no page is served for it.
    const abandoned = move.steps.filter((step) => step.state === "planned" || step.state === "copying" || step.state === "verified").map((step) => step.class);
    recoverMove({ locations });
    reread(locations);
    if (abandoned.length > 0 && plan?.moveId === move.id) {
      updateMovePlan(recordPath, move.id, {
        state: unprovenSteps(locations.record).length > 0 ? "switched" : "abandoned",
        reported: false,
        message: `The move of ${abandoned.join(", ")} did not finish; nothing changed for ${abandoned.length === 1 ? "it" : "them"}.`,
      });
    }
  }

  // DATA-LOCATION-02d: an online class switched before a kill (or in an
  // offline move) needs no proof: its users start on the new folder now.
  // A kill between its switch and its retire left the old folder unretired:
  // recovery finishes the retire first (it changes nothing else once switched).
  const online = unprovenSteps(locations.record).filter((step) => step.mode !== "offline");
  if (online.length > 0) {
    recoverMove({ locations });
    reread(locations);
    markOnlineStepsHealthy(locations);
  }
  if (unprovenSteps(locations.record).length === 0) {
    const plan = readMovePlan(recordPath);
    // An abandoned class keeps its message for Repairs; otherwise it is done.
    if (plan?.moveId === move.id && (plan.state === "running" || plan.state === "switched")) updateMovePlan(recordPath, move.id, { state: plan.message ? "abandoned" : "proved" });
    return 0;
  }
  if ((locations.record!.move!.bootAttempts ?? 0) >= ROLLBACK_AFTER_BOOTS) {
    const result = rollbackMove({ locations });
    console.error(`[move] two starts on the new folders did not finish; moved back: ${result.rolledBack.join(", ") || "nothing"}.`);
    if (result.moveId) {
      const kept = result.kept.map((k) => `${k.classId} (${k.reason})`).join("; ");
      updateMovePlan(recordPath, result.moveId, {
        state: "rolled-back",
        reported: false,
        message: `MaiPai could not start on the new folders twice, so it went back to the old ones (${result.rolledBack.join(", ")}). Nothing was lost.${kept ? ` Still on the new folder: ${kept}.` : ""}`,
      });
    }
    return result.rolledBack.length > 0 ? MOVE_RESTART_CODE : 0;
  }
  noteBootAttempt(locations);
  return 0;
}

if (import.meta.main) {
  const locations = resolveLocations({ env: process.env, repoRoot: process.env.MAIPAI_HOLD_REPO_ROOT! });
  if (locations.error) {
    console.error(`[fatal] ${locations.error}`);
    process.exit(1);
  }
  try {
    process.exit(await runMoveMode(locations));
  } catch (err) {
    console.error(`[fatal] the data move could not be checked: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
