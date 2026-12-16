import { useSyncExternalStore } from "react";

import { ReadAloud } from "@maipai/ui/src/elements/read-aloud";
import { readAloudQueue } from "@/lib/readAloudPlayer";

/** The floating sentence player over a thread. Renders nothing while no reading runs. */
export function ReadAloudBar({ queue = readAloudQueue }: { queue?: typeof readAloudQueue }) {
  const snap = useSyncExternalStore(queue.subscribe, queue.getSnapshot);
  if (!snap) return null;
  const bar = (
    <ReadAloud
      variant="sentences"
      placement="floating"
      sentences={snap.sentences}
      index={snap.index}
      phase={snap.phase}
      onPrevious={queue.previous}
      onNext={queue.next}
      onStop={queue.stop}
      onToggle={snap.phase === "paused" ? queue.resume : queue.pause}
    />
  );
  return bar;
}