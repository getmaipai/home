// PREP-26: the companion is shown once, at the top of the chat; a reply is labeled only where the speaker changes.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from "@assistant-ui/react";
import { ChatThread } from "@/apps/chat/ChatThread";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";
import { ChatAgeBandContext } from "@/apps/chat/chatThreadContexts";
import { CompanionPaneOpenProvider } from "@/shell/ambientHeaderContext";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

const NOOP: ChatModelAdapter = { run: async function* () { /* seeded */ } };
const said = (companion_id: string, name: string): ThreadMessageLike => ({ role: "assistant", content: [{ type: "text", text: `From ${name}.` }], status: { type: "complete", reason: "stop" }, metadata: { custom: { answered_by: { companion_id, name, via: "conversation" } } } });

function Thread({ messages }: { messages: ThreadMessageLike[] }) {
  const runtime = useLocalRuntime(NOOP, { initialMessages: messages });
  return <AssistantRuntimeProvider runtime={runtime}><ChatAgeBandContext.Provider value="adult"><ChatThread /></ChatAgeBandContext.Provider></AssistantRuntimeProvider>;
}
const thread = (messages: ThreadMessageLike[]) => renderWithQueryClient(<MemoryRouter><ToastProvider><Thread messages={messages} /></ToastProvider></MemoryRouter>);

const DATA: ChatHeaderData = {
  title: "Trip plans", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {},
  pinnable: true, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: null, defaultCompanionId: "sprout",
  companions: [{ id: "sprout", name: "Sprout" }], onCompanionChange: async () => {}, conversationExists: true,
};
function Publish() { useSetChatHeaderData(DATA); return null; }

describe("companionOnTop", () => {
  test("the header shows the companion centered with its name under it, and the title stays reachable", async () => {
    // companionId is null: the person's default companion stands, as it does on the replies.
    const view = renderWithQueryClient(<MemoryRouter><ChatHeaderDataProvider><Publish /><ChatHeaderBar /></ChatHeaderDataProvider></MemoryRouter>);
    const pill = await view.findByRole("button", { name: "Companion settings" });
    expect(pill).toHaveTextContent("Sprout");
    expect(pill).not.toHaveTextContent("Trip plans");
    expect(pill.className.split(/\s+/)).toContain("flex-col");
    fireEvent.click(view.getByRole("button", { name: "Trip plans" }));
    await waitFor(() => expect(view.getByRole("textbox", { name: "Rename conversation" })).toBeTruthy());
  });

  test("with the companion pane open the header shows the name without a picture", async () => {
    const show = (open: boolean) => renderWithQueryClient(<MemoryRouter><CompanionPaneOpenProvider value={open}><ChatHeaderDataProvider><Publish /><ChatHeaderBar /></ChatHeaderDataProvider></CompanionPaneOpenProvider></MemoryRouter>);
    const closed = await show(false).findByRole("button", { name: "Companion settings" });
    expect(closed.querySelector("img, svg.lucide, [data-slot*=avatar]") ?? closed.querySelector("span.rounded-full")?.firstElementChild).toBeTruthy();
    cleanup();
    const open = await show(true).findByRole("button", { name: "Companion settings" });
    expect(open).toHaveTextContent("Sprout");
    expect(open.querySelector("span.rounded-full")).toBeNull();
  });

  test("an empty chat shows no second large companion picture under the header's", async () => {
    const view = renderWithQueryClient(<MemoryRouter><ToastProvider><ChatHeaderDataProvider><Publish /><Thread messages={[]} /></ChatHeaderDataProvider></ToastProvider></MemoryRouter>);
    await view.findByText("What are we doing?");
    expect(view.queryByRole("region", { name: "Sprout" })).toBeNull();
  });

  test("replies carry no avatar, name or divider of their own", async () => {
    const view = thread([said("sprout", "Sprout"), { role: "user", content: [{ type: "text", text: "More" }] }, said("sprout", "Sprout")]);
    await waitFor(() => expect(view.container.querySelectorAll('[data-slot="aui_assistant-message-root"]').length).toBe(2), { timeout: 3000 });
    for (const slot of ["aui_reply-face-row", "aui_reply-face-divider", "aui_speaker-marker"]) expect(view.container.querySelector(`[data-slot="${slot}"]`), slot).toBeNull();
  });

  test("only the reply where the speaker changes is labeled", async () => {
    const view = thread([said("sprout", "Sprout"), { role: "user", content: [{ type: "text", text: "Ask Rivet" }] }, said("rivet", "Rivet")]);
    await waitFor(() => expect(view.container.querySelectorAll('[data-slot="aui_speaker-marker"]').length).toBe(1), { timeout: 3000 });
    expect(view.container.querySelector('[data-slot="aui_speaker-marker"]')?.textContent).toBe("Rivet");
  });
});
