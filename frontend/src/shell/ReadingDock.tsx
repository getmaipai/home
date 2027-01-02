// A reply being read aloud keeps its controls after the person leaves the chat: the same kit player as in the thread, placed at the
// foot of the shell with the media mini player, with a way back to the chat. Nothing is drawn while a chat player is on screen.
import { useSyncExternalStore } from "react";
import { useNavigate } from "react-router-dom";
import { ReadAloud } from "@maipai/ui/src/elements/read-aloud";
import { readAloudQueue } from "@/lib/readAloudPlayer";
import { readingSession } from "@/lib/readingSession";
import { useSpokenProgress } from "@/lib/useSpokenProgress";

/** `standalone`: no media mini player is up, so this places itself where that bar would be (the phone bar and the install strip already
 * make room for that slot). */
export function ReadingDock({ queue = readAloudQueue, standalone = false }: { queue?: typeof readAloudQueue; standalone?: boolean }) {
  const snap = useSyncExternalStore(queue.subscribe, queue.getSnapshot);
  const { bars, path } = useSyncExternalStore(readingSession.subscribe, readingSession.getSnapshot);
  const progress = useSpokenProgress(queue, snap);
  const navigate = useNavigate();
  if (!snap || bars > 0) return null;
  const player = (
    <div data-slot="reading-dock" className="pointer-events-auto mx-auto w-full max-w-sm print:hidden">
      <ReadAloud
        variant="sentences"
        placement="docked"
        sentences={snap.sentences}
        index={snap.index}
        wordProgress={progress}
        phase={snap.phase}
        onPrevious={queue.previous}
        onNext={queue.next}
        onToggle={snap.phase === "paused" ? queue.resume : queue.pause}
        onStop={() => { readingSession.set({ keepReading: false }); queue.stop(); }}
        {...(path ? { onOpenSource: () => { void navigate(path); } } : {})}
      />
    </div>
  );
  return standalone ? <div data-slot="global-mini-player" className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-2 pb-2 md:start-14 md:ps-4 md:pe-4 md:pb-4 print:hidden">{player}</div> : player;
}
