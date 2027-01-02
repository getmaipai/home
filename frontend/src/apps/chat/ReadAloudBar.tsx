import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAui, useAuiState } from "@assistant-ui/react";

import { ReadAloud } from "@maipai/ui/src/elements/read-aloud";
import { readAloudQueue } from "@/lib/readAloudPlayer";
import type { ReadAloudSnapshot } from "@/lib/readAloudQueue";
import { useAudioSession } from "@/shell/audioSessionContext";

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
/** The next speed up, wrapping round to the slowest. */
const speedAfter = (rate: number): number => SPEEDS.find((speed) => speed > rate) ?? SPEEDS[0]!;

/** The replies of this thread that can be read: finished ones with words in them, oldest first. */
function useReadableReplies(): string[] {
  const joined = useAuiState((s) =>
    s.thread.messages
      .filter((message) => message.role === "assistant" && message.status?.type !== "running" && message.content.some((part) => part.type === "text" && part.text.trim() !== ""))
      .map((message) => message.id)
      .join("\n"),
  );
  return joined ? joined.split("\n") : [];
}

/** The player over a thread: play and pause, skip by sentence or reply, speed, and keep reading later replies. It draws
 * nothing while nothing is read, except a finished player left waiting when keep reading is on. `autoSpoken`: this thread
 * already speaks replies as they arrive, so the player does not read them a second time. */
export function ReadAloudBar({ queue = readAloudQueue, autoSpoken = false }: { queue?: typeof readAloudQueue; autoSpoken?: boolean }) {
  const snap = useSyncExternalStore(queue.subscribe, queue.getSnapshot);
  const aui = useAui();
  const session = useAudioSession();
  const replies = useReadableReplies();
  const speaking = useAuiState((s) => s.thread.speech?.messageId);
  const [keepReading, setKeepReading] = useState(false);
  const [, setSpeedShown] = useState(0);
  const last = useRef<{ id: string | undefined; snap: ReadAloudSnapshot }>({ id: undefined, snap: null });
  if (snap) last.current = { id: speaking ?? last.current.id, snap };

  const current = speaking ?? last.current.id;
  const at = current === undefined ? -1 : replies.indexOf(current);
  const before = at > 0 ? replies[at - 1] : undefined;
  const after = at >= 0 ? replies[at + 1] : undefined;
  const speak = (id: string) => aui.thread().message({ id }).speak();

  const finished = !snap && queue.lastEnd() === "finished";
  const waiting = keepReading && finished && !autoSpoken && last.current.snap !== null;

  useEffect(() => {
    if (!waiting || !after) return;
    // A spoken turn's own voice is not talked over; Play on the player reads on when it is done.
    const playing = session.getSnapshot().current;
    if (playing?.playing && playing.kind === "spoken_reply") return;
    aui.thread().message({ id: after }).speak();
  }, [waiting, after, aui, session]);

  // Stopped (here or from the reply's own button): keep reading ends with it.
  useEffect(() => {
    if (!snap && queue.lastEnd() === "cancelled") setKeepReading(false);
  }, [snap, queue]);

  const view = snap ?? (waiting ? last.current.snap : null);
  if (!view) return null;
  const rate = session.speedFor("spoken_reply");
  const idle = !snap;
  const player = (
    <ReadAloud
      variant="sentences"
      placement="floating"
      sentences={view.sentences}
      index={view.index}
      phase={idle ? "paused" : view.phase}
      onPrevious={idle ? undefined : queue.previous}
      onNext={idle ? undefined : queue.next}
      onStop={idle ? () => setKeepReading(false) : queue.stop}
      onToggle={idle ? () => { if (current) speak(current); } : view.phase === "paused" ? queue.resume : queue.pause}
      onPreviousReply={before ? () => speak(before) : undefined}
      onNextReply={after ? () => speak(after) : undefined}
      rate={rate}
      onRateChange={() => {
        const next = speedAfter(rate);
        session.setKindSpeed("spoken_reply", next);
        setSpeedShown(next);
      }}
      keepReading={keepReading}
      onKeepReadingChange={autoSpoken ? undefined : setKeepReading}
    />
  );
  return player;
}
