import { useEffect, useRef, type ReactNode } from "react";
import { CUE_MOTION, onCompanionCue, prefersReducedMotion } from "@/lib/companionCue";

/** FEEL-9: wraps a companion's face and shows the hub's silent cues on it. Nothing happens under reduced motion. */
export function CueMotion({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => onCompanionCue((cue) => {
    const spec = CUE_MOTION[cue];
    if (!spec || !ref.current || prefersReducedMotion() || typeof ref.current.animate !== "function") return;
    ref.current.animate(spec.keyframes, spec.options);
  }), []);
  return <div ref={ref} className="h-full w-full" data-testid="cue-motion">{children}</div>;
}
