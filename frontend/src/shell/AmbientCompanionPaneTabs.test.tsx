import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, renderHook } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Roster } from "@/lib/api";
import { useAmbientCompanionPane, type AmbientPaneState } from "@/shell/AmbientCompanionPane";
import type { useSideChat } from "@/shell/useSideChat";
import { SheetCoordinator } from "@/shell/sheetCoordinator";

const person = { id: "person-1", display_name: "Sage", role: "adult", age_band: "adult" } as Roster;
const noop = () => {};
function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}><MemoryRouter><SheetCoordinator>{children}</SheetCoordinator></MemoryRouter></QueryClientProvider>;
}
function usePane(side: ReturnType<typeof useSideChat>, onContinue: (id: string) => void, wake?: { listening: string; onTurnOff: () => void }, bot?: { id: string; name: string; online?: boolean }) {
  const [state, setState] = useState<AmbientPaneState>({ open: false, pinned: false });
  return useAmbientCompanionPane({ person, companionName: bot?.name ?? "Companion", companionId: "companion-1", avatar: null, bot: bot as never, incognito: false, state, onStateChange: setState, onContinue, onRing: noop, side, wake });
}

afterEach(() => { cleanup(); mock.restore(); });

test("pane tabs list Activity, Files and Customize alongside a separate Talk tab", () => {
  const side = { newSideChat: noop, openConversation: mock(async () => true), handOff: mock(async () => undefined) } as never;
  const { result } = renderHook(() => usePane(side, noop), { wrapper });
  const labels = result.current.tabs.map((tab) => tab.label);
  expect(labels).toContain("Activity");
  expect(labels).toContain("Files");
  expect(labels).toContain("Customize");
  expect(result.current.companionTab.id).toBe("companion");
  expect(result.current.companionTab.label).toBe("Talk");
});