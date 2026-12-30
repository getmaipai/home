import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { api } from "@/lib/api";

afterEach(cleanup);

const data: ChatHeaderData = {
  title: "Dinner", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {},
  pinnable: true, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: "sprout", companions: [{ id: "sprout", name: "Sprout" }], onCompanionChange: async () => {}, conversationExists: true,
};

function Publish() { useSetChatHeaderData(data); return null; }
function AmbientOtherRoute() { return <button aria-label="Sprout ambient avatar" />; }

test("Chat has one companion pill that opens its pane, with a header sized avatar and no ambient duplicate", async () => {
  const originalAvatar = api.companionAvatar;
  api.companionAvatar = async () => ({ avatar: { name: "Sprout", states: { idle: { loop: true, urls: { still: "/sprout.png", h264: "/sprout.mp4" } } } } } as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><WakeWordPersonContext.Provider value={{ id: "viewer" } as never}><TooltipProvider><MemoryRouter initialEntries={["/chat"]}><ChatHeaderDataProvider><Publish /><Routes><Route path="/chat" element={<ChatHeaderBar shells />} /><Route path="/other" element={<AmbientOtherRoute />} /></Routes></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></WakeWordPersonContext.Provider></QueryClientProvider>);
  const header = await view.findByRole("banner");
  const pill = await view.findByRole("button", { name: "Companion settings" });
  expect(header.querySelectorAll("button")).toHaveLength(3); // the title, the companion pill and conversation actions
  expect(view.queryByRole("combobox")).toBeNull();
  expect(view.queryByRole("menu")).toBeNull();
  let opened = 0;
  const onOpen = () => { opened += 1; };
  window.addEventListener("maipai:open-companion-pane", onOpen);
  fireEvent.click(pill);
  window.removeEventListener("maipai:open-companion-pane", onOpen);
  expect(opened).toBe(1);
  const avatar = pill.querySelector(".size-10");
  expect(avatar).not.toBeNull();
  expect(avatar?.classList.contains("size-16")).toBe(false);
  expect(pill.className).toContain("flex-col");
  view.rerender(<QueryClientProvider client={client}><TooltipProvider><MemoryRouter initialEntries={["/other"]}><ChatHeaderDataProvider><AmbientOtherRoute /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></QueryClientProvider>);
  await waitFor(() => expect(view.getByRole("button", { name: "Sprout ambient avatar" })).toBeTruthy());
  api.companionAvatar = originalAvatar;
});
