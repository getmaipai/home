import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api, ApiError, type CompanionLook } from "@/lib/api";
import { CompanionShellViewer } from "@/lib/companionShells";
import { CompanionFlowPage } from "@/shell/pages/companionFlow/CompanionFlowPage";

// COMP-10: in the companion editor, Try it chats with the draft as it is on screen (unsaved), and History lists earlier personalities with a read-only preview and Restore.
const methods = ["settingsValues", "people", "companions", "editCompanion", "updateCompanion", "companionLook", "companionStates", "getCompanionLookStyles", "stackVoices", "saveCompanion", "tryCompanionDraft", "companionPersonalityVersions", "companionPersonalityVersion", "restoreCompanionPersonalityVersion"] as const;
const originals = Object.fromEntries(methods.map((key) => [key, api[key]]));
afterEach(() => { cleanup(); Object.assign(api, originals); });

const picture = { id: "v-1", label: "Picture", source: "generated" as const, width: 1024, height: 1024, created_at: "2026-10-29T12:00:00Z", from: null, url: "/portrait.png" };
const look: CompanionLook = { versions: [picture], rest: "v-1", key: "#00FF00", sheet: null, ready_for_video: true, start_ready: true, can_generate: true, styles: [], audience_cap: "all" };
const editable = { id: "hc-one", name: "Marlow", voice_id: "default", status: "ready", behavior: ["Warm."], backstory: "Lives by a lighthouse.", tagline: "Current line", formality: "neutral", complexity: "standard", engagement: "balanced", filler_density: "light", humor: "medium" } as never;

function open(versions = [{ id: "pv-aaaa1111", saved_at: "2026-12-01T10:00:00Z", by_name: "Jesse", tagline: "Old line" }]) {
  const calls = { tried: [] as Array<{ text: string; draft: unknown; conversationId?: string }>, saved: [] as unknown[], restored: [] as string[] };
  let list = versions;
  api.settingsValues = async () => [] as never;
  api.people = async () => [] as never;
  api.companions = async () => ({ allowed: true, can_create: true, can_discover: false, default_id: "x", companions: [], discover: [], robots: null });
  api.editCompanion = async () => editable;
  api.updateCompanion = async () => ({ id: "hc-one" });
  api.companionLook = async () => look;
  api.getCompanionLookStyles = async () => ({ styles: [], keep: { id: "keep" as const, label: "Keep as is" } });
  api.companionStates = async () => ({ sheet_ready: true, start_ready: true, key: "#00FF00", states: [], run: null, counts: { approved: 0, total: 0, required_missing: [] } });
  api.stackVoices = async () => ({ voices: [{ id: "alba", name: "Alba", source: "preset", engine: "pocket", gender: "female", language: "en", description: "" }] }) as never;
  api.saveCompanion = async (_id, body) => { calls.saved.push(body); return { id: "hc-one", status: "ready", published: true }; };
  api.tryCompanionDraft = async (_id, text, draft, conversationId) => { calls.tried.push({ text, draft, conversationId }); return { reply: { text: `Reply to ${text}` }, conversation_id: "temp-1" }; };
  api.companionPersonalityVersions = async () => ({ versions: list, kept: 20 });
  api.companionPersonalityVersion = async (_id, versionId) => ({ ...list.find((row) => row.id === versionId)!, fields: { tagline: "Old line", backstory: "Old story.", behavior: ["Dry."] } });
  api.restoreCompanionPersonalityVersion = async (_id, versionId) => { calls.restored.push(versionId); list = [{ id: "pv-bbbb2222", saved_at: "2026-12-23T10:00:00Z", by_name: "Jesse", tagline: "Current line" }, ...list]; return { id: "hc-one", restored: versionId }; };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><CompanionShellViewer.Provider value={{ id: "person-sage" } as never}><MemoryRouter initialEntries={["/companions/hc-one/create?step=3"]}><Routes>
    <Route path="/companions/:id/create" element={<CompanionFlowPage />} />
  </Routes></MemoryRouter></CompanionShellViewer.Provider></QueryClientProvider>);
  return { view, calls };
}
const say = (view: ReturnType<typeof open>["view"], text: string) => { fireEvent.change(view.getByLabelText("Message to try"), { target: { value: text } }); fireEvent.click(view.getByRole("button", { name: "Send" })); };

test("Try it sends typed messages with the unsaved edits, shows the replies, saves nothing and counts down", async () => {
  const { view, calls } = open();
  await view.findByText("Try it");
  fireEvent.change(await view.findByLabelText("Backstory"), { target: { value: "Edited, not saved." } });
  expect(view.getByText("20 of 20 practice messages left")).toBeTruthy();
  say(view, "hello there");
  expect(await view.findByText("Reply to hello there")).toBeTruthy();
  say(view, "and again");
  await view.findByText("Reply to and again");
  expect(calls.tried.map((call) => call.text)).toEqual(["hello there", "and again"]);
  expect(calls.tried[0]!.draft).toMatchObject({ backstory: "Edited, not saved.", personality: expect.any(String) });
  expect(calls.tried[1]!.conversationId).toBe("temp-1");
  expect(calls.saved).toEqual([]);
  expect(view.getByText("18 of 20 practice messages left")).toBeTruthy();
});

test("when the hub says the practice messages are used up, the person is told what to do", async () => {
  const { view } = open();
  await view.findByText("Try it");
  api.tryCompanionDraft = async () => { throw new ApiError("You have used all 20 practice messages for this draft. Save the companion, then chat with it for real.", 429); };
  say(view, "one more");
  expect(await view.findByText(/used all 20 practice messages/)).toBeTruthy();
});

test("History lists earlier versions with date and who, previews one read-only, and Restore uses the hub's restore path", async () => {
  const { view, calls } = open();
  expect(await view.findByText(/Jesse/)).toBeTruthy();
  expect(view.getByText("Old line")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Preview version" }));
  const preview = await view.findByTestId("version-preview");
  await waitFor(() => expect(preview.textContent).toContain("Old story."));
  expect(preview.querySelector("input, textarea")).toBeNull();
  expect((view.getByLabelText("Backstory") as HTMLTextAreaElement).value).toBe("Lives by a lighthouse.");
  fireEvent.click(view.getByRole("button", { name: "Restore this version" }));
  await waitFor(() => expect(calls.restored).toEqual(["pv-aaaa1111"]));
  await waitFor(() => expect(view.getAllByText("Current line").length).toBeGreaterThan(0));
  expect(calls.saved).toEqual([]);
});

test("with no earlier versions, History says what it is for", async () => {
  const { view } = open([]);
  expect(await view.findByText("No earlier versions yet. Each time you save, the one before it is kept here.")).toBeTruthy();
});
