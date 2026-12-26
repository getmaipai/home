import { afterEach, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";

const originalActivity = api.companionActivity;
const originalAvatar = api.companionAvatar; // restored too: a leaked stub made later files in the same shard process (Routes COMP-05, ActivityPageMerged) wait on the wrong avatar
afterEach(() => { cleanup(); api.companionActivity = originalActivity; api.companionAvatar = originalAvatar; });
function Bridge() {
  const data: ChatHeaderData = { title: "A chat", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {}, pinnable: false, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: "sprout", companions: [{ id: "sprout", name: "Sprout" }], onCompanionChange: async () => {}, conversationExists: true, companionRing: "needs-you" };
  useSetChatHeaderData(data);
  return null;
}

test("real chat header avatar shows the ring the chat page computed for this chat", async () => {
  api.companionActivity = async () => ({ activity: [
    { id: "w", kind: "errand", title: "Library", state: "running", created_at: "", updated_at: "" },
    { id: "n", kind: "errand", title: "Choose a book", state: "waiting", needs_you: true, created_at: "", updated_at: "" },
    { id: "d", kind: "errand", title: "Groceries", state: "done", created_at: "", updated_at: "" },
  ] });
  api.companionAvatar = async () => ({ avatar: { name: "Sprout", states: { idle: { loop: true, urls: { still: "/idle.png" } } } } as never });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><WakeWordPersonContext.Provider value={{ id: "viewer" } as never}><TooltipProvider><MemoryRouter><ChatHeaderDataProvider><Bridge /><ChatHeaderBar /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></WakeWordPersonContext.Provider></QueryClientProvider>);
  await waitFor(() => expect(view.container.querySelector('[role="img"][data-ring="needs-you"]')).toBeTruthy());
  const avatar = view.container.querySelector('[role="img"][data-ring]');
  expect(avatar?.getAttribute("data-ring")).toBe("needs-you");
  // The header band is about 48 px tall: the kit's xs size (size-7) leaves room for the state ring inside the 40 px pill, the 64 px "sm" size spilled over the top edge.
  expect(avatar?.className).toContain("size-7");
  expect(avatar?.className).not.toContain("size-16");
});
