import { useEffect } from "react";

/** Keeps the screen on while `active` (a live voice call). The browser drops the lock when the page is hidden, so it is taken again on return. */
export function useScreenWakeLock(active: boolean): void {
  useEffect(() => {
    const wakeLock = (navigator as { wakeLock?: WakeLock }).wakeLock;
    if (!active || !wakeLock) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const take = () => {
      if (done || document.visibilityState === "hidden") return;
      void wakeLock.request("screen").then((next) => {
        if (done) void next.release().catch(() => {});
        else lock = next;
      }).catch(() => { /* low battery or a policy refused it: the call goes on */ });
    };
    take();
    document.addEventListener("visibilitychange", take);
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", take);
      void lock?.release().catch(() => {});
    };
  }, [active]);
}
