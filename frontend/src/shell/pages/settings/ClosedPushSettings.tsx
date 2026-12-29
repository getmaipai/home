import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

function closedPushDeviceId() {
  const key = "maipai.closed-push-device";
  let value = localStorage.getItem(key);
  if (!value) { value = crypto.randomUUID(); localStorage.setItem(key, value); }
  return value;
}

function unsupportedReason() {
  if (typeof Notification === "undefined") return i18n._({ id: "This browser does not support system alerts. Try a browser with push notifications enabled.", message: "This browser does not support system alerts. Try a browser with push notifications enabled." });
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return i18n._({ id: "This browser cannot receive push alerts. Try a browser with push notifications enabled.", message: "This browser cannot receive push alerts. Try a browser with push notifications enabled." });
  if (Notification.permission === "denied") return i18n._({ id: "Browser permission was denied. Allow notifications for this site in browser settings, then try again.", message: "Browser permission was denied. Allow notifications for this site in browser settings, then try again." });
  return null;
}

export function useClosedPushSettings(personId: string, allowed: boolean) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    void api.closedPushStatus(closedPushDeviceId()).then((state) => { if (active) setEnabled(state.enabled); }).catch(() => {});
    return () => { active = false; };
  }, [personId, allowed]);

  async function toggle() {
    setMessage(null);
    if (!enabled) {
      const reason = unsupportedReason();
      if (reason) { setMessage(reason); return; }
    }
    setBusy(true);
    try {
      const id = closedPushDeviceId();
      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      if (enabled && existing) {
        await api.saveClosedPushDevice({ deviceId: id, endpoint: null });
        await existing.unsubscribe();
        setEnabled(false);
        return;
      }
      if (await Notification.requestPermission() !== "granted") {
        setMessage(i18n._({ id: "Browser permission was not granted. Allow notifications for this site in browser settings, then try again.", message: "Browser permission was not granted. Allow notifications for this site in browser settings, then try again." }));
        return;
      }
      const { publicKey } = await api.closedPushKey();
      if (!publicKey) {
        setMessage(i18n._({ id: "Push alerts are not available from this Home server. Ask an admin to check its push setup.", message: "Push alerts are not available from this Home server. Ask an admin to check its push setup." }));
        return;
      }
      const sub = existing ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)) });
      await api.saveClosedPushDevice({ deviceId: id, endpoint: sub.endpoint, expiresAt: sub.expirationTime ? new Date(sub.expirationTime).toISOString() : null });
      setEnabled(true);
    } catch {
      setMessage(i18n._({ id: "Could not set up push alerts. Check this browser's notification settings and try again.", message: "Could not set up push alerts. Check this browser's notification settings and try again." }));
    } finally {
      setBusy(false);
    }
  }

  return { enabled, busy, message, toggle };
}
