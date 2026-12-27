import { describe, expect, test, afterEach, spyOn } from "bun:test";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { useAppBadge, unreadCount } from "@/shell/useAppBadge";
import { api, type NotificationDeliveryView } from "@/lib/api";

afterEach(() => { cleanup(); delete (navigator as unknown as { setAppBadge?: unknown; clearAppBadge?: unknown }).setAppBadge; delete (navigator as unknown as { clearAppBadge?: unknown }).clearAppBadge; });

const note = (id: string, readAt: string | null, dismissedAt: string | null = null) => ({ id, readAt, dismissedAt }) as unknown as NotificationDeliveryView;

describe("app icon badge", () => {
  test("counts only unread notices that were not dismissed", () => {
    expect(unreadCount([note("a", null), note("b", "2026-01-01"), note("c", null, "2026-01-01"), note("d", null)])).toBe(2);
  });
  test("sets the count, and clears it on sign-out", async () => {
    const calls: string[] = [];
    Object.assign(navigator, { setAppBadge: async (n: number) => { calls.push(`set ${n}`); }, clearAppBadge: async () => { calls.push("clear"); } });
    const history = spyOn(api, "notificationHistory").mockResolvedValue([note("a", null)]);
    const client = new QueryClient();
    const view = renderHook(() => useAppBadge(true), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children) });
    await waitFor(() => expect(calls).toContain("set 1"));
    view.unmount();
    expect(calls.at(-1)).toBe("clear");
    history.mockRestore();
  });
});
