// FEEL-9: the silent cues the hub names (backend lib/companionCue.ts), as the web avatar shows them. A robot performs the same names with its head.
export type CompanionCue = "notice" | "thinking" | "offer" | "relax";
export const CUE_GAP_MS = 3_000;

const bus = new EventTarget();
let lastAt = Number.NEGATIVE_INFINITY;

/** Tell every avatar on the page about a cue. A second cue inside the gap is dropped, the same gap the robot keeps. */
export function emitCompanionCue(cue: CompanionCue, now: number = Date.now()): void {
  if (now - lastAt < CUE_GAP_MS) return;
  lastAt = now;
  bus.dispatchEvent(new CustomEvent<CompanionCue>("cue", { detail: cue }));
}

export function onCompanionCue(listener: (cue: CompanionCue) => void): () => void {
  const handler = (event: Event) => listener((event as CustomEvent<CompanionCue>).detail);
  bus.addEventListener("cue", handler);
  return () => bus.removeEventListener("cue", handler);
}

export function __resetCompanionCueForTests(): void { lastAt = Number.NEGATIVE_INFINITY; }

export interface CueMotionSpec { keyframes: Keyframe[]; options: KeyframeAnimationOptions }

/** Subtle by design: nothing here moves more than a few pixels, and none of it makes a sound. */
export const CUE_MOTION: Record<CompanionCue, CueMotionSpec | null> = {
  // a quick glance toward the new thing and back, under a second
  notice: { keyframes: [{ transform: "translateX(0)" }, { transform: "translateX(8px)", offset: 0.4 }, { transform: "translateX(0)" }], options: { duration: 900, easing: "ease-in-out" } },
  // a slow soft pulse
  thinking: { keyframes: [{ opacity: 1 }, { opacity: 0.82 }, { opacity: 1 }], options: { duration: 2400, easing: "ease-in-out" } },
  // a gentle lean-in with a soft glow, held three seconds
  offer: {
    keyframes: [
      { transform: "translateY(0) scale(1)", filter: "drop-shadow(0 0 0 color-mix(in srgb, var(--foreground) 0%, transparent))" },
      { transform: "translateY(-6px) scale(1.03)", filter: "drop-shadow(0 0 12px color-mix(in srgb, var(--foreground) 45%, transparent))", offset: 0.15 },
      { transform: "translateY(-6px) scale(1.03)", filter: "drop-shadow(0 0 12px color-mix(in srgb, var(--foreground) 45%, transparent))", offset: 0.85 },
      { transform: "translateY(0) scale(1)", filter: "drop-shadow(0 0 0 color-mix(in srgb, var(--foreground) 0%, transparent))" },
    ],
    options: { duration: 3000, easing: "ease-in-out" },
  },
  relax: null,
};

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
