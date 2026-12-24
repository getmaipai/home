import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { Chip } from "@maipai/ui/src/primitives/Chip";
import { Progress } from "@maipai/ui/src/primitives/Progress";
import type { CompanionPackChip, CompanionPackJob } from "@/lib/api";

/** How long the talking stage takes when no measured time is known: about 40 seconds. */
export const TALKING_ESTIMATE_SECONDS = 40;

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
        : chip.state === "unavailable" && chip.why === "needs_yes" ? i18n._({ id: "Making it talk: needs your yes", message: "Making it talk: needs your yes" })
        : chip.state === "unavailable" ? i18n._({ id: "Making it talk: not available yet", message: "Making it talk: not available yet" })
        : i18n._({ id: "Talking: waiting", message: "Talking: waiting" });
    default:
      return chip.state === "ready" ? i18n._({ id: "Higher quality ready", message: "Higher quality ready" })
        : chip.state === "working" ? i18n._({ id: "Improving...", message: "Improving..." })
        : chip.state === "failed" ? i18n._({ id: "Improving failed", message: "Improving failed" })
        : i18n._({ id: "Improving: not started", message: "Improving: not started" });
  }
}

/** The sentence for a failed "Making it talk" run, by the Stack's typed reason. Each says what went wrong, and that the picture still idles and nods. */
function talkFailureLine(code: string | null | undefined): string | null {
  const kept = i18n._({ id: "The picture still idles and nods.", message: "The picture still idles and nods." });
  switch (code) {
    case "no_face": return `${i18n._({ id: "Couldn't make it talk: no face was found.", message: "Couldn't make it talk: no face was found." })} ${kept}`;
    case "busy": return `${i18n._({ id: "Couldn't make it talk: the engine is busy with something else.", message: "Couldn't make it talk: the engine is busy with something else." })} ${kept} ${i18n._({ id: "Choose Try again in a few minutes.", message: "Choose Try again in a few minutes." })}`;
    case "memory": return `${i18n._({ id: "Couldn't make it talk: the engine does not have enough free memory right now.", message: "Couldn't make it talk: the engine does not have enough free memory right now." })} ${kept} ${i18n._({ id: "Close other big jobs, then choose Try again.", message: "Close other big jobs, then choose Try again." })}`;
    case "gate": return `${i18n._({ id: "Couldn't make it talk: the safety check did not allow the result.", message: "Couldn't make it talk: the safety check did not allow the result." })} ${kept}`;
    case "timeout": return `${i18n._({ id: "Couldn't make it talk: it took too long.", message: "Couldn't make it talk: it took too long." })} ${kept} ${i18n._({ id: "Choose Try again.", message: "Choose Try again." })}`;
    case "consent": return `${i18n._({ id: "Couldn't make it talk: this picture has not been cleared for lip sync.", message: "Couldn't make it talk: this picture has not been cleared for lip sync." })} ${kept} ${i18n._({ id: "Approve it as the starting picture, then choose Try again.", message: "Approve it as the starting picture, then choose Try again." })}`;
    case "bad_picture": return `${i18n._({ id: "Couldn't make it talk: the picture could not be used (it must be at least 128 pixels wide and tall).", message: "Couldn't make it talk: the picture could not be used (it must be at least 128 pixels wide and tall)." })} ${kept} ${i18n._({ id: "Choose a larger picture, then choose Try again.", message: "Choose a larger picture, then choose Try again." })}`;
    case "bad_audio": return `${i18n._({ id: "Couldn't make it talk: the sample line could not be used.", message: "Couldn't make it talk: the sample line could not be used." })} ${kept} ${i18n._({ id: "Choose Try again.", message: "Choose Try again." })}`;
    case "setup_failed": return `${i18n._({ id: "Couldn't make it talk: the first-time setup of the talking tools failed.", message: "Couldn't make it talk: the first-time setup of the talking tools failed." })} ${kept} ${i18n._({ id: "Check that the engine computer is online, then choose Try again.", message: "Check that the engine computer is online, then choose Try again." })}`;
    case "no_voice": return `${i18n._({ id: "Couldn't make it talk: the voice could not say the sample line.", message: "Couldn't make it talk: the voice could not say the sample line." })} ${kept} ${i18n._({ id: "Check the voice in Settings, then choose Try again.", message: "Check the voice in Settings, then choose Try again." })}`;
    case "failed": return `${i18n._({ id: "Couldn't make it talk: the lip sync stopped.", message: "Couldn't make it talk: the lip sync stopped." })} ${kept} ${i18n._({ id: "Choose Try again.", message: "Choose Try again." })}`;
    default: return null;
  }
}

/** One plain line under the chips for a stage that needs explaining (null when the label says it all). */
export function chipLine(chip: CompanionPackChip, photoSubject: "yes" | "no" | null = null, running = false): string | null {
  if (chip.id === "talking" && chip.state === "working" && !chip.why) return i18n._({ id: "Making it talk, about {seconds} s", message: "Making it talk, about {seconds} s", values: { seconds: TALKING_ESTIMATE_SECONDS } });
  if (chip.state === "failed" && chip.id === "talking") { const line = talkFailureLine(chip.code); if (line) return line; }
  if (chip.state === "failed") {
    const kept = chip.id === "idle" ? "" : " " + (chip.id === "talking"
      ? i18n._({ id: "The idle loop is still installed. Choose Try again to continue from here.", message: "The idle loop is still installed. Choose Try again to continue from here." })
      : i18n._({ id: "Your earlier version is still installed. Choose Try again to continue from here.", message: "Your earlier version is still installed. Choose Try again to continue from here." }));
    return `${chip.detail ?? i18n._({ id: "This step did not work. Try again.", message: "This step did not work. Try again." })}${kept}`;
  }
  if (chip.why === "no_lip_sync") return i18n._({ id: "Real lip sync for a photo of a person is not available yet. It nods gently while it speaks.", message: "Real lip sync for a photo of a person is not available yet. It nods gently while it speaks." });
  if (chip.why === "no_mouth_pulse") return i18n._({ id: "No mouth was found on this character, so it speaks with a gentle pulse instead. Choose a picture where the mouth is clear to get a moving mouth.", message: "No mouth was found on this character, so it speaks with a gentle pulse instead. Choose a picture where the mouth is clear to get a moving mouth." });
  if (chip.why === "setting_up") return i18n._({ id: "Getting the talking tools ready. The first time takes about a minute and only happens once.", message: "Getting the talking tools ready. The first time takes about a minute and only happens once." });
  if (chip.why === "needs_yes") return photoSubject === "no" ? null :  i18n._({ id: "Making it talk needs a yes: is this you, or someone who said yes? The picture still idles and nods.", message: "Making it talk needs a yes: is this you, or someone who said yes? The picture still idles and nods." });
  if (chip.why === "waiting_for_you") return i18n._({ id: "Improving is waiting for your answer below.", message: "Improving is waiting for your answer below." });
  if (chip.why === "stack_waiting") return i18n._({ id: "Waiting for the engine to have room. This continues on its own.", message: "Waiting for the engine to have room. This continues on its own." });
  // Only while Make higher quality can be chosen: a running job offers Stop alone.
  if (chip.id === "improving" && chip.state === "pending" && !running) return i18n._({ id: "Choose Make higher quality to start this step. The idle loop and talking keep working meanwhile.", message: "Choose Make higher quality to start this step. The idle loop and talking keep working meanwhile." });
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
        const line = chipLine(chip, job.photo_subject ?? null, job.status === "running");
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
