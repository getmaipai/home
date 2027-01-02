// YTUI-22: a held video is a floating card with previous and next, not the bottom bar.
import { expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { GlobalMiniPlayer } from "@/shell/GlobalMiniPlayer";
import { MediaDockContext, type HoistedMedia } from "@/shell/mediaHost";

test("a held YouTube video floats, and previous and next move through videos", () => {
  let nexts = 0, previouses = 0;
  const current = { appId: "video", id: "aaaaaaaaaaa", src: "/s", kind: "video", title: "T", el: document.createElement("video"), started: true } as HoistedMedia;
  const view = render(<QueryClientProvider client={createQueryClient()}><TooltipProvider><ToastProvider><MemoryRouter><MediaDockContext.Provider value={{ current, clear: () => {}, next: async () => { nexts++; }, previous: async () => { previouses++; } }}><GlobalMiniPlayer /></MediaDockContext.Provider></MemoryRouter></ToastProvider></TooltipProvider></QueryClientProvider>);
  expect(view.container.querySelector('[data-slot="player"][data-placement="float"]')).not.toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Next" }));
  fireEvent.click(view.getByRole("button", { name: "Previous" }));
  expect([nexts, previouses]).toEqual([1, 1]);
  cleanup();
});
