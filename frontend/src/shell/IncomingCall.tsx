import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { notify } from "@/lib/notify";
import { i18n } from "@lingui/core";
import { notificationLine, useNotificationsQuery } from "@/shell/NotificationBell";
import { api, type NotificationDeliveryView, type Roster } from "@/lib/api";

const RINGS = new Set(["remind.due", "brief.ready"]);
export const RING_MS = 30_000;

/** The newest notice that should ring: one of the two ringing kinds that was not here before. */
export function callFor(list: readonly NotificationDeliveryView[], seen: ReadonlySet<string>): NotificationDeliveryView | null {
  return list.find((item) => !seen.has(item.id) && RINGS.has(item.typeId)) ?? null;
}

/** The hub "calling": it rings while Home is open, stops by itself, and the notice stays in the bell either way. */
export function IncomingCall({ person }: { person: Roster }) {
  const navigate = useNavigate();
  const query = useNotificationsQuery();
  const settings = useQuery({ queryKey: ["settings-values", `person:${person.id}`], queryFn: () => api.settingsValues(`person:${person.id}`) });
  const enabled = settings.data?.find((value) => value.key === "notifications.call.enabled")?.value === true;
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!Array.isArray(query.data)) return;
    const call = seen.current === null ? null : callFor(query.data, seen.current);
    seen.current = new Set([...(seen.current ?? []), ...query.data.map((item) => item.id)]);
    if (!call || !enabled) return;
    notify.info(i18n._({ id: "MaiPai is calling", message: "MaiPai is calling" }), {
      id: "incoming-call",
      description: notificationLine(call),
      duration: RING_MS,
      action: { label: i18n._({ id: "Answer", message: "Answer" }), onClick: () => void navigate("/chat?wake=1") },
      cancel: { label: i18n._({ id: "Not now", message: "Not now" }), onClick: () => undefined },
    });
  }, [query.data, enabled, navigate]);

  return null;
}
