// SMOOTH-01: the Stack reports a scan in a few jumps (download, then one long listening step, then one finding step), so a bar that shows only what it was told
// moves in lumps. This eases the shown number forward between reports at a pace each step really runs at, never past the end of the current step, and never back.
import { useEffect, useRef, useState } from "react";

/** The scan as one number from 0 to 100: downloading 0 to 25, transcribing 25 to 85, finding ads 85 to 100 (the same split the server uses). */
const STEPS = [{ to: 25, perSecond: 1 }, { to: 85, perSecond: 0.17 }, { to: 100, perSecond: 0.5 }] as const;

export function stepCeiling(progress: number): { ceiling: number; perSecond: number } {
  const step = STEPS.find((entry) => progress < entry.to) ?? STEPS[STEPS.length - 1]!;
  return { ceiling: Math.max(0, step.to - 1), perSecond: step.perSecond };
}

export function useSmoothProgress(reported: number | null | undefined, running: boolean): number | null {
  const [shown, setShown] = useState<number | null>(typeof reported === "number" ? reported : null);
  const latest = useRef(shown);
  latest.current = shown;
  useEffect(() => {
    if (typeof reported === "number" && (latest.current === null || reported > latest.current || !running)) setShown(reported);
  }, [reported, running]);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      setShown((current) => {
        if (current === null) return current;
        const { ceiling, perSecond } = stepCeiling(current);
        return current >= ceiling ? current : Math.min(ceiling, current + perSecond / 4);
      });
    }, 250);
    return () => clearInterval(timer);
  }, [running]);
  return shown === null ? null : Math.round(shown * 10) / 10;
}
