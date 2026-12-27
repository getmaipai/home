import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type NotificationDeliveryView } from "@/lib/api";
import { NOTIFICATIONS_HISTORY_QUERY_KEY } from "@/shell/NotificationBell";

type BadgeNavigator = Navigator & { setAppBadge?: (count?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

export const unreadCount = (notices: readonly NotificationDeliveryView[]): number => notices.filter((n) => !n.readAt && !n.dismissedAt).length;

/** The number on the installed app's icon: the signed-in person's unread notifications. Cleared when they sign out. Only a number leaves the app. */
export function useAppBadge(enabled: boolean): void {
  const badge = typeof navigator !== "undefined" ? (navigator as BadgeNavigator) : undefined;
  const supported = Boolean(badge?.setAppBadge);
  // The bell's own read and cache entry (activityFeed.ts), so the icon and the bell never disagree.
  const notices = useQuery<NotificationDeliveryView[]>({
    queryKey: NOTIFICATIONS_HISTORY_QUERY_KEY,
    queryFn: async () => {
      const next = await api.notificationHistory();
      return Array.isArray(next) ? next : [];
    },
    enabled: enabled && supported,
    retry: false,
    staleTime: 10_000,
    refetchInterval: 60_000,
  });
  const count = notices.data ? unreadCount(notices.data) : null;

  useEffect(() => {
    const target = navigator as BadgeNavigator;
    if (!supported || count === null) return;
    void (count > 0 ? target.setAppBadge!(count) : target.clearAppBadge?.())?.catch(() => {});
  }, [supported, count]);

  useEffect(() => () => { void (navigator as BadgeNavigator).clearAppBadge?.().catch(() => {}); }, []);
}
