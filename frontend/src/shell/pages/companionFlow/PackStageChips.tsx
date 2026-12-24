import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { Chip } from "@maipai/ui/src/primitives/Chip";
import { Progress } from "@maipai/ui/src/primitives/Progress";
import type { CompanionPackChip, CompanionPackJob } from "@/lib/api";

export type PackView = "idle" | "talking" | "improving";

/** The chip's short label: what is ready, what is in progress, what failed. */
export function chipLabel(chip: CompanionPackChip): string {
  switch (chip.id) {
    case "idle":
      return chip.state === "ready" ? i18n._({ id: "Idle ready", message: "Idle ready" })
        : chip.state === "working" ? i18n._({ id: "Making the idle loop...", message: "Making the idle loop..." })
        : chip.state === "failed" ? i18n._({ id: "Idle failed", message: "Idle failed" })
        : i18n._({ id: "Idle: waiting", message: "Idle: waiting" });
    case "talking":
      return chip.state === "ready" ? i18n._({ id: "Talking ready", message: "Talking ready" })
        : chip.state === "working" ? i18n._({ id: "Making it talk...", message: "Making it talk..." })
        : chip.state === "failed" ? i18n._({ id: "Talking failed", message: "Talking failed" })
        : chip.state === "unavailable" ? i18n._({ id: "Making it talk: not available yet", message: "Making it talk: not available yet" })
        : i18n._({ id: "Talking: waiting", message: "Talking: waiting" });
    default:
      return chip.state === "ready" ? i18n._({ id: "Higher quality ready", message: "Higher quality ready" })
        : chip.state === "working" ? i18n._({ id: "Improving...", message: "Improving..." })
        : chip.state === "failed" ? i18n._({ id: "Improving failed", message: "Improving failed" })
        : i18n._({ id: "Improving: not started", message: "Improving: not started" });
  }
}

/** One plain line under the chips for a stage that needs explaining (null when the label says it all). */
export function chipLine(chip: CompanionPackChip): string | null {
  if (chip.state === "failed") {
    const kept = chip.id === "idle" ? "" : " " + (chip.id === "talking"
      ? i18n._({ id: "The idle loop is still installed. Choose Try again to continue from here.", message: "The idle loop is still installed. Choose Try again to continue from here." })
      : i18n._({ id: "Your earlier version is still installed. Choose Try again to continue from here.", message: "Your earlier version is still installed. Choose Try again to continue from here." }));
    return `${chip.detail ?? i18n._({ id: "This step did not work. Try again.", message: "This step did not work. Try again." })}${kept}`;
  }
  if (chip.why === "no_lip_sync") return i18n._({ id: "Real lip sync for a photo of a person is not available yet. It nods gently while it speaks.", message: "Real lip sync for a photo of a person is not available yet. It nods gently while it speaks." });
  if (chip.why === "no_mouth_pulse") return i18n._({ id: "No mouth was found on this character, so it speaks with a gentle pulse instead. Choose a picture where the mouth is clear to get a moving mouth.", message: "No mouth was found on this character, so it speaks with a gentle pulse instead. Choose a picture where the mouth is clear to get a moving mouth." });
  if (chip.why === "waiting_for_you") return i18n._({ id: "Improving is waiting for your answer below.", message: "Improving is waiting for your answer below." });
  if (chip.why === "stack_waiting") return i18n._({ id: "Waiting for the engine to have room. This continues on its own.", message: "Waiting for the engine to have room. This continues on its own." });
  if (chip.id === "improving" && chip.state === "pending") return i18n._({ id: "Choose Make higher quality to start this step. The idle loop and talking keep working meanwhile.", message: "Choose Make higher quality to start this step. The idle loop and talking keep working meanwhile." });
  return null;
}

/** What the picture was taken for, in a plain sentence, and the one correction a person can make. */
function treatmentLine(job: CompanionPackJob): string | null {
  if (!job.character) return null;
  return job.character.treatment === "photo_human"
    ? i18n._({ id: "Treated as a photo of a person: it breathes, blinks and nods while it speaks.", message: "Treated as a photo of a person: it breathes, blinks and nods while it speaks." })
    : i18n._({ id: "Treated as a drawn character: it speaks with drawn mouth shapes.", message: "Treated as a drawn character: it speaks with drawn mouth shapes." });
}

/**
 * COMP-23: the build chips in order (Idle ready, Talking ready, Improving). A chip that is ready can be selected to look at that stage; the one working
 * shows how far it is. Kit chips and progress only.
 */
export function PackStageChips({ job, view, onView, onTreat, busy }: { job: CompanionPackJob; view: PackView; onView: (next: PackView) => void; onTreat: (next: "photo_human" | "stylised") => void; busy: boolean }) {
  const chips = job.progress ?? [];
  if (chips.length === 0) return null;
  const treated = job.character?.treatment ?? null, canCorrect = treated !== null && job.status !== "running";
  return (
    <div className="flex flex-col gap-2" data-testid="pack-stage-chips">
      <div role="group" aria-label={i18n._({ id: "Build stages", message: "Build stages" })} className="flex flex-wrap gap-2">
        {chips.map((chip) => (
          <Chip key={chip.id} tone="outline" selected={chip.viewable ? view === chip.id : undefined} {...(chip.viewable ? { onClick: () => onView(chip.id) } : {})}>{chipLabel(chip)}</Chip>
        ))}
      </div>
      {chips.map((chip) => {
        const line = chipLine(chip);
        return line || (chip.state === "working" && chip.progress !== null) ? (
          <div key={chip.id} className="flex flex-col gap-1">
            {chip.state === "working" && chip.progress !== null ? <Progress mode="determinate" value={chip.progress} label={chipLabel(chip)} /> : null}
            {line ? <p role="status" className="text-body text-muted-foreground">{line}</p> : null}
          </div>
        ) : null;
      })}
      {treatmentLine(job) ? <p className="text-body text-muted-foreground">{treatmentLine(job)}</p> : null}
      {canCorrect ? (
        <div>
          <Button variant="outline" shape="pill" disabled={busy} onClick={() => onTreat(treated === "photo_human" ? "stylised" : "photo_human")}>
            {treated === "photo_human" ? i18n._({ id: "Treat as a drawn character", message: "Treat as a drawn character" }) : i18n._({ id: "Treat as a photo of a person", message: "Treat as a photo of a person" })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
