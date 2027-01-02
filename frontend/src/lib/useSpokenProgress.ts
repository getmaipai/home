import { useEffect, useState } from "react";
import type { readAloudQueue } from "@/lib/readAloudPlayer";
import type { ReadAloudSnapshot } from "@/lib/readAloudQueue";

const PROGRESS_MS = 100;

/** How far into the sentence being read the voice is, looked at often while it plays and held while it is paused. */
export function useSpokenProgress(queue: typeof readAloudQueue, snap: ReadAloudSnapshot): number | undefined {
  const [progress, setProgress] = useState<number>();
  useEffect(() => {
    const look = () => setProgress(queue.progress());
    look();
    if (snap?.phase !== "playing") return;
    const timer = setInterval(look, PROGRESS_MS);
    return () => clearInterval(timer);
  }, [queue, snap]);
  return snap ? progress : undefined;
}
