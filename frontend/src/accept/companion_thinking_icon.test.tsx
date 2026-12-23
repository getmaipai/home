import { afterEach, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from "@assistant-ui/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Roster } from "@/lib/api";
import { SideChat } from "@/shell/AmbientCompanionPane";
import type { useSideChat } from "@/shell/useSideChat";
import { AdminContext, ChatAgeBandContext, TemporaryChatContext } from "@/apps/chat/chatThreadContexts";

afterEach(() => cleanup());

const person = { id: "person-1", display_name: "Sage", role: "adult", age_band: "adult" } as Roster;
function Fixture({ prompt, band = "adult", text = "" }: { prompt: string; band?: "adult" | "child"; text?: string }) {
  const content: ThreadMessageLike["content"] = text ? [{ type: "text", text }] : [];
  const runtime = useLocalRuntime({ run: async function* () {} } as ChatModelAdapter, { initialMessages: [
    { role: "user", content: [{ type: "text", text: prompt }] },
    { role: "assistant", content, status: { type: "running" } },
  ] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const side = {
    runtime, registerThreadActions: () => {}, isSpeaking: false, speakingEndedAt: null,
    speechFailed: false, turnSchedulerRef: { current: null }, liveVoiceActiveRef: { current: false },
    pendingSpeechRef: { current: null }, activeTurnRef: { current: null }, ttsAvailable: false, readAloud: false,
    sttInstalled: false, setCallActive: () => {}, prepareCall: async () => {},
  } as unknown as ReturnType<typeof useSideChat>;
  const viewPerson = { ...person, age_band: band } as Roster;
  return <QueryClientProvider client={client}><MemoryRouter><AssistantRuntimeProvider runtime={runtime}><ChatAgeBandContext.Provider value={band}><AdminContext.Provider value={false}><TemporaryChatContext.Provider value={{ on: false }}><SideChat person={viewPerson} companionId="companion-1" companionName="Sage" still="/still.png" incognito={false} onRing={() => {}} register={() => {}} registerCall={() => {}} side={side} ask={() => {}} finding={false} findMe={() => {}} onClose={() => {}} /></TemporaryChatContext.Provider></AdminContext.Provider></ChatAgeBandContext.Provider></AssistantRuntimeProvider></MemoryRouter></QueryClientProvider>;
}

function pane(prompt: string, band: "adult" | "child" = "adult", text = "") {
  const view = render(<Fixture prompt={prompt} band={band} text={text} />);
  return view;
}

test("ordinary adult sees payment icon for card topic", async () => {
  const view = pane("my card was declined");
  await waitFor(() => expect(view.container.querySelector('[data-slot="typing-indicator-icon"][data-icon="payment"]')).not.toBeNull());
});

test("plain topic shows dots without an icon", async () => {
  const plain = pane("hello");
  await waitFor(() => expect(plain.container.querySelector('[data-slot="typing-indicator"]')).not.toBeNull());
  expect(plain.container.querySelector('[data-slot="typing-indicator-icon"]')).toBeNull();
});

test("streaming text removes the bubble", async () => {
  const streaming = pane("hello", "adult", "A streamed answer");
  await waitFor(() => expect(streaming.container.textContent).toContain("A streamed answer"));
  expect(streaming.container.querySelector('[data-slot="typing-indicator"]')).toBeNull();
});

test("child band never gets health or person icon", async () => {
  const view = pane("I need a doctor", "child");
  await waitFor(() => expect(view.container.querySelector('[data-slot="typing-indicator"]')).not.toBeNull());
  expect(view.container.querySelector('[data-icon="health"]')).toBeNull();
  expect(view.container.querySelector('[data-icon="person-standing"]')).toBeNull();
});
