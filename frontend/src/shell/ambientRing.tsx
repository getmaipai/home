import { createContext, useContext, useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";

export type AmbientRing = "idle" | "listening" | "thinking" | "speaking" | "working" | "needs-you" | "done" | null;
export type AmbientBackgroundState = { needsYou: boolean; working: boolean; done: boolean };
export type AmbientWakeIndicator = { listening: string; onTurnOff: () => void } | null;
export const AMBIENT_DONE_CLEARED_EVENT = "maipai.ambient.done-cleared";
export function ambientRingFromWake(indicator: Pick<NonNullable<AmbientWakeIndicator>, "listening"> | null): AmbientRing {
  return indicator ? "listening" : null;
}
export function effectiveAmbientRing(pane: AmbientRing, chat: AmbientRing, wake: AmbientRing, background: AmbientBackgroundState = { needsYou: false, working: false, done: false }): AmbientRing {
  return isLiveRing(pane) ? pane : isLiveRing(chat) ? chat : isLiveRing(wake) ? wake : backgroundAmbientRing(background);
}
function isLiveRing(ring: AmbientRing): boolean { return ring === "listening" || ring === "thinking" || ring === "speaking"; }
export function backgroundAmbientRing(input: { needsYou: boolean; working: boolean; done: boolean }): AmbientRing {
  return input.needsYou ? "needs-you" : input.working ? "working" : input.done ? "done" : null;
}
/** The ring the chat page asks for. The mic belongs to the person, so listening shows for any companion; thinking and responding show only for the ambient companion
 * itself, so a chat with another companion never lights the avatar of this one. A reply that is streaming text counts as responding, and the strongest ring shows for it. */
export function chatAmbientRing(input: { listening: boolean; speaking: boolean; thinking: boolean; responding: boolean; forAmbientCompanion: boolean }): AmbientRing {
  if (input.listening) return "listening";
  if (!input.forAmbientCompanion) return null;
  if (input.speaking || input.responding) return "speaking";
  return input.thinking ? "thinking" : null;
}
const noopRing: Dispatch<SetStateAction<AmbientRing>> = () => {};
const noopWake: Dispatch<SetStateAction<AmbientWakeIndicator>> = () => {};
const AmbientRingContext = createContext<[AmbientRing, Dispatch<SetStateAction<AmbientRing>>]>([null, noopRing]);
const AmbientWakeContext = createContext<[AmbientWakeIndicator, Dispatch<SetStateAction<AmbientWakeIndicator>>]>([null, noopWake]);

export function AmbientRingProvider({ children, initial = null, value, onChange, wake, onWakeChange }: { children: ReactNode; initial?: AmbientRing; value?: AmbientRing; onChange?: Dispatch<SetStateAction<AmbientRing>>; wake?: AmbientWakeIndicator; onWakeChange?: Dispatch<SetStateAction<AmbientWakeIndicator>> }) {
  const localState = useState<AmbientRing>(initial);
  const state: [AmbientRing, Dispatch<SetStateAction<AmbientRing>>] = [value ?? localState[0], onChange ?? localState[1]];
  const localWake = useState<AmbientWakeIndicator>(null);
  const wakeState: [AmbientWakeIndicator, Dispatch<SetStateAction<AmbientWakeIndicator>>] = [wake ?? localWake[0], onWakeChange ?? localWake[1]];
  return <AmbientRingContext.Provider value={state}><AmbientWakeContext.Provider value={wakeState}>{children}</AmbientWakeContext.Provider></AmbientRingContext.Provider>;
}

export function useAmbientRing(): Dispatch<SetStateAction<AmbientRing>> {
  return useContext(AmbientRingContext)[1];
}

export function useAmbientRingValue(): AmbientRing {
  return useContext(AmbientRingContext)[0];
}

export function useAmbientWake(): AmbientWakeIndicator {
  return useContext(AmbientWakeContext)[0];
}

export function useSetAmbientWake(wake: AmbientWakeIndicator): void {
  const setWake = useContext(AmbientWakeContext)[1];
  const listening = wake?.listening;
  const onTurnOff = wake?.onTurnOff;
  useEffect(() => {
    setWake(listening && onTurnOff ? { listening, onTurnOff } : null);
    return () => setWake(null);
  }, [listening, onTurnOff, setWake]);
}

export function useSetAmbientRing(ring: AmbientRing): void {
  const setRing = useAmbientRing();
  useEffect(() => { setRing(ring); return () => setRing(null); }, [ring, setRing]);
}
