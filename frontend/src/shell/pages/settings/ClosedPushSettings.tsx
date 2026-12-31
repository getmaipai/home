import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Item, ItemContent, ItemDescription, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { Switch } from "@maipai/ui/src/ui/switch";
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

/** True when this browser can take a closed-app push. A browser that cannot (an iPhone before MaiPai is on the Home Screen) is told what to do first. */
function browserCanTakePush(): boolean {
  return typeof navigator !== "undefined" && "serviceWorker" in navigator && typeof window !== "undefined" && "PushManager" in window;
}

const CODING_SWITCHES = [
  { key: "coding.person.closed_push", fallback: true, label: () => i18n._({ id: "Coding sessions", message: "Coding sessions" }), help: () => i18n._({ id: "Tells you on a closed phone when a coding session needs you, finishes or stops.", message: "Tells you on a closed phone when a coding session needs you, finishes or stops." }) },
  { key: "coding.person.closed_push_names", fallback: false, label: () => i18n._({ id: "Show session names", message: "Show session names" }), help: () => i18n._({ id: "Shows a session's name on your lock screen. Off, the alert says \"A coding session\".", message: "Shows a session's name on your lock screen. Off, the alert says \"A coding session\"." }) },
] as const;

/** CODE-NOTIFY-02: the Home Screen line, and under the closed-app switch the two coding switches, drawn only for a person Code admits. */
export function ClosedPushCodingSwitches({ personId }: { personId: string }) {
  const queryClient = useQueryClient();
  const access = useQuery({ queryKey: ["coding-access", personId], queryFn: api.codingAccess, retry: false, staleTime: 60_000 });
  const admitted = access.data?.allowed === true;
  const scope = `person:${personId}`;
  const values = useQuery({ queryKey: ["settings-values", scope], queryFn: () => api.settingsValues(scope), enabled: admitted });
  const save = useMutation({
    mutationFn: ({ key, value }: { key: string; value: boolean }) => api.setSetting(scope, key, value),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["settings-values", scope] }),
  });
  const valueOf = (key: string, fallback: boolean) => { const row = values.data?.find((entry) => entry.key === key); return typeof row?.value === "boolean" ? row.value : fallback; };
  return (
    <>
      {browserCanTakePush() ? null : <Item size="setting"><ItemContent><ItemDescription clamp={false}>{i18n._({ id: "Add MaiPai to your Home Screen first, then turn this on.", message: "Add MaiPai to your Home Screen first, then turn this on." })}</ItemDescription></ItemContent></Item>}
      {admitted ? CODING_SWITCHES.map((row) => (
        <Item size="setting" key={row.key}>
          <ItemContent><ItemTitle>{row.label()}</ItemTitle><ItemDescription clamp={false}>{row.help()}</ItemDescription></ItemContent>
          <Switch aria-label={row.label()} checked={valueOf(row.key, row.fallback)} disabled={save.isPending} onCheckedChange={(next) => save.mutate({ key: row.key, value: next })} />
        </Item>
      )) : null}
    </>
  );
}
