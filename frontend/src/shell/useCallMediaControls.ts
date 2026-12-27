import { useEffect, useRef } from "react";

type CallAction = "hangup" | "togglemicrophone";
type CallSession = MediaSession & { setMicrophoneActive?: (active: boolean) => void };

/**
 * Hang up and mute on the lock screen (or headset) during a live call, where the browser has those media actions. Play, pause and
 * the title for spoken replies are the audio session's (audioSession.ts); it never touches these two actions.
 */
export function useCallMediaControls(active: boolean, muted: boolean, onToggleMute: () => void, onEnd: () => void): void {
  const latest = useRef({ onToggleMute, onEnd });
  latest.current = { onToggleMute, onEnd };

  useEffect(() => {
    const session = typeof navigator !== "undefined" ? (navigator.mediaSession as CallSession | undefined) : undefined;
    if (!active || !session) return;
    const set = (action: CallAction, handler: (() => void) | null) => {
      try { session.setActionHandler(action as MediaSessionAction, handler); } catch { /* an action this browser lacks */ }
    };
    set("hangup", () => latest.current.onEnd());
    set("togglemicrophone", () => latest.current.onToggleMute());
    return () => {
      set("hangup", null);
      set("togglemicrophone", null);
    };
  }, [active]);

  useEffect(() => {
    if (!active) return;
    try { (navigator.mediaSession as CallSession | undefined)?.setMicrophoneActive?.(!muted); } catch { /* not offered */ }
  }, [active, muted]);
}
