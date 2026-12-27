import { useEffect, useState, useSyncExternalStore } from "react";

import { ReadAloud } from "@maipai/ui/src/elements/read-aloud";
import { readAloudQueue } from "@/lib/readAloudPlayer";

/** The floating sentence player over a thread. Renders nothing while no reading runs. */
export function ReadAloudBar({ queue = readAloudQueue }: { queue?: typeof readAloudQueue }) {
  const snap = useSyncExternalStore(queue.subscribe, queue.getSnapshot);
  // The word highlight follows the audio itself: looked at a few times a second while it plays.
  const [wordProgress, setWordProgress] = useState<number | undefined>(undefined);
  const playing = snap?.phase === "playing";
  const index = snap?.index;
  useEffect(() => {
    setWordProgress(undefined);
    if (!playing) return;
    const timer = setInterval(() => setWordProgress(queue.progress?.()), 100);
    return () => clearInterval(timer);
  }, [queue, playing, index]);
  if (!snap) return null;
  const bar = (
    <ReadAloud
      variant="sentences"
      placement="floating"
      sentences={snap.sentences}
      index={snap.index}
      {...(wordProgress === undefined ? {} : { wordProgress })}
      phase={snap.phase}
      onPrevious={queue.previous}
      onNext={queue.next}
      onStop={queue.stop}
      onToggle={snap.phase === "paused" ? queue.resume : queue.pause}
    />
  );
  return bar;
}