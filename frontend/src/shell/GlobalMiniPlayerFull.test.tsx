// MINI-FULL-01: the mini bar never shows while a full player is on the page.
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { GlobalMiniPlayer } from "@/shell/GlobalMiniPlayer";
import { MediaDockContext } from "@/shell/mediaHost";
import type { HoistedMedia } from "@/shell/mediaHost";

afterEach(() => { cleanup(); document.body.querySelectorAll("[data-test-full]").forEach((n) => n.remove()); });

test("the bar steps aside while a full player is mounted and returns when it leaves", async () => {
  const current = { appId: "podcasts", id: "m1", src: "/s", kind: "audio", title: "T", el: document.createElement("audio"), started: true } as HoistedMedia;
  const view = render(<QueryClientProvider client={createQueryClient()}><TooltipProvider><ToastProvider><MemoryRouter initialEntries={["/apps/podcasts/episode"]}><MediaDockContext.Provider value={{ current, clear: () => {}, next: async () => {} }}><GlobalMiniPlayer /></MediaDockContext.Provider></MemoryRouter></ToastProvider></TooltipProvider></QueryClientProvider>);
  expect(view.container.querySelector('[data-slot="global-mini-player"]')).not.toBeNull();
  const full = document.createElement("div");
  full.setAttribute("data-slot", "player");
  full.setAttribute("data-layout", "audio");
  full.setAttribute("data-test-full", "");
  await act(async () => { document.body.appendChild(full); await new Promise((r) => setTimeout(r, 0)); });
  expect(view.container.querySelector('[data-slot="global-mini-player"]')).toBeNull();
  await act(async () => { full.remove(); await new Promise((r) => setTimeout(r, 0)); });
  expect(view.container.querySelector('[data-slot="global-mini-player"]')).not.toBeNull();
});
