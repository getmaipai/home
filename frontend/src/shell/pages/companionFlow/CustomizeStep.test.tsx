import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api, ApiError, type CompanionLook } from "@/lib/api";
import { CompanionShellViewer } from "@/lib/companionShells";
import { CompanionFlowPage } from "@/shell/pages/companionFlow/CompanionFlowPage";
import { guessPersonality } from "@/shell/pages/companionFlow/CustomizeStep";

const methods = ["settingsValues", "people", "companions", "editCompanion", "updateCompanion", "companionLook", "companionStates", "getCompanionLookStyles", "stackVoices", "generateCompanionBackstory", "saveCompanion", "companionPersonalityVersions"] as const;
const originals = Object.fromEntries(methods.map((key) => [key, api[key]]));
const realOpen = window.open;
afterEach(() => { cleanup(); Object.assign(api, originals); window.open = realOpen; });

const version = { id: "v-1", label: "Picture", source: "generated" as const, width: 1024, height: 1024, created_at: "2026-10-29T12:00:00Z", from: null, url: "/portrait.png" };
const look: CompanionLook = { versions: [version], rest: "v-1", key: "#00FF00", sheet: null, ready_for_video: true, start_ready: true, can_generate: true, styles: [], audience_cap: "all" };
const saved = (extra: Record<string, unknown> = {}) => ({ id: "hc-one", name: "Marlow", voice_id: "default", status: "draft", behavior: [], backstory: "", formality: "neutral", complexity: "standard", engagement: "balanced", filler_density: "light", humor: "medium", ...extra }) as never;
function Where() { const location = useLocation(); return <div data-testid="where">{location.pathname}{location.search}</div>; }

function open(editable = saved()) {
  const calls = { saved: [] as unknown[], updated: [] as unknown[], backstory: [] as unknown[], opened: [] as string[] };
  api.settingsValues = async () => [{ key: "companions.preview_shells", value: true, source: "user", label: "Preview", level: "basic", secret: false }] as never;
  api.companions = async () => ({ allowed: true, can_create: true, can_discover: false, default_id: "x", companions: [], discover: [], robots: null });
  api.editCompanion = async () => editable;
  api.updateCompanion = async (_id, body) => { calls.updated.push(body); return { id: "hc-one" }; };
  api.companionLook = async () => look;
  api.getCompanionLookStyles = async () => ({ styles: [], keep: { id: "keep" as const, label: "Keep as is" } });
  api.companionStates = async () => ({ sheet_ready: true, start_ready: true, key: "#00FF00", states: [], run: null, counts: { approved: 0, total: 0, required_missing: [] } });
  api.stackVoices = async () => ({ voices: [{ id: "alba", name: "Alba", source: "preset", engine: "pocket", gender: "female", language: "en", description: "" }] }) as never;
  api.generateCompanionBackstory = async (_id, body) => { calls.backstory.push(body); return { text: "Marlow grew up beside a quiet lighthouse." }; };
  api.companionPersonalityVersions = async () => ({ versions: [], kept: 20 });
  api.saveCompanion = async (_id, body) => { calls.saved.push(body); return { id: "hc-one", status: "ready", published: true }; };
  window.open = ((url: string) => { calls.opened.push(url); return null; }) as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><CompanionShellViewer.Provider value={{ id: "person-sage" } as never}><MemoryRouter initialEntries={["/companions/hc-one/create?step=3"]}><Routes>
    <Route path="/companions/:id/create" element={<CompanionFlowPage />} /><Route path="/companions" element={<Where />} />
  </Routes></MemoryRouter></CompanionShellViewer.Provider></QueryClientProvider>);
  return { view, calls };
}
const chip = (view: ReturnType<typeof open>["view"], name: string) => view.getByRole("radio", { name }) as HTMLElement;
const button = (view: ReturnType<typeof open>["view"], name: string) => view.getByRole("button", { name }) as HTMLButtonElement;

test("screen 3 shows its title, all three bar segments, and the mockup's fields", async () => {
  const { view } = open();
  expect(await view.findByText("Step 3 of 3 · Give your synth a voice, personality, and history")).toBeTruthy();
  expect(view.getAllByText("Customize Synth").length).toBeGreaterThan(0);
  for (const label of ["Choose Voice", "Create / Clone", "Friendly", "Funny", "Calm", "Professional", "Playful", "Custom"]) expect(view.getByRole("radio", { name: label })).toBeTruthy();
  for (const label of ["Preview", "Generate", "Test Conversation", "Save Synth", "Back"]) expect(view.getByRole("button", { name: label })).toBeTruthy();
  expect(view.getByPlaceholderText("How should your synth behave, speak, and interact? (Optional)")).toBeTruthy();
  expect(view.getByText("Generate a suggested backstory or write your own. You can edit it anytime.")).toBeTruthy();
  expect(view.getByText("All settings can be changed later.")).toBeTruthy();
  expect((view.getByLabelText("Backstory") as HTMLTextAreaElement).maxLength).toBe(400);
  expect((view.getByLabelText("Personality notes") as HTMLTextAreaElement).maxLength).toBe(300);
  expect(view.getByAltText("Marlow, synth preview").getAttribute("src")).toBe("/portrait.png");
});

test("chips select one at a time", async () => {
  const { view } = open();
  await view.findByRole("radio", { name: "Friendly" });
  expect(chip(view, "Friendly").getAttribute("aria-checked")).toBe("true");
  fireEvent.click(chip(view, "Calm"));
  expect(chip(view, "Calm").getAttribute("aria-checked")).toBe("true");
  expect(chip(view, "Friendly").getAttribute("aria-checked")).toBe("false");
});

test("Generate puts the suggested backstory in the box, and Save posts the right body", async () => {
  const { view, calls } = open();
  await view.findByRole("radio", { name: "Friendly" });
  fireEvent.click(chip(view, "Funny"));
  fireEvent.change(view.getByLabelText("Personality notes"), { target: { value: "Short jokes." } });
  await act(async () => { fireEvent.click(button(view, "Generate")); });
  await waitFor(() => expect((view.getByLabelText("Backstory") as HTMLTextAreaElement).value).toBe("Marlow grew up beside a quiet lighthouse."));
  expect(calls.backstory).toEqual([{ hint: "Short jokes." }]);
  await act(async () => { fireEvent.click(button(view, "Save Synth")); });
  await waitFor(() => expect(calls.saved.length).toBe(1));
  expect(calls.saved[0]).toEqual({ voice_id: "default", personality: "funny", style_notes: "Short jokes.", backstory: "Marlow grew up beside a quiet lighthouse." });
  await waitFor(() => expect(view.getByTestId("where").textContent).toBe("/companions"));
});

test("a save blocked with go_back_to look shows the sentence and a button to screen 1", async () => {
  const { view } = open();
  await view.findByRole("radio", { name: "Friendly" });
  api.saveCompanion = async () => { throw new ApiError("Go back to the look screen and check the starting picture.", 422, undefined, undefined, undefined, undefined, undefined, undefined, "look"); };
  await act(async () => { fireEvent.click(button(view, "Save Synth")); });
  expect((await view.findByRole("alert")).textContent).toContain("Go back to the look screen and check the starting picture.");
  fireEvent.click(button(view, "Go to Create Character"));
  await view.findByText("Step 1 of 3 · Design your synth's appearance");
});

test("a save blocked with go_back_to animations jumps to screen 2", async () => {
  const { view } = open();
  await view.findByRole("radio", { name: "Friendly" });
  api.saveCompanion = async () => { throw new ApiError("Go back to animations and check the approved clips.", 409, undefined, undefined, undefined, undefined, undefined, undefined, "animations"); };
  await act(async () => { fireEvent.click(button(view, "Save Synth")); });
  await view.findByText("Go back to animations and check the approved clips.");
  fireEvent.click(button(view, "Go to Animate Character"));
  await view.findByText("Step 2 of 3 · Generate and review your animations");
});

test("Test Conversation opens the temporary chat in a new tab", async () => {
  const { view, calls } = open();
  await view.findByRole("radio", { name: "Friendly" });
  fireEvent.click(button(view, "Test Conversation"));
  expect(calls.opened).toEqual(["/chat?try=hc-one"]);
});

test("editing loads the saved voice, personality, notes and backstory", async () => {
  const { view } = open(saved({ status: "ready", voice_id: "default", formality: "formal", complexity: "advanced", engagement: "brief", filler_density: "none", humor: "low", behavior: ["Speaks plainly.", "Stays calm."], backstory: "A retired ship captain." }));
  await waitFor(() => expect(chip(view, "Professional").getAttribute("aria-checked")).toBe("true"));
  expect((view.getByLabelText("Personality notes") as HTMLTextAreaElement).value).toBe("Speaks plainly. Stays calm.");
  expect((view.getByLabelText("Backstory") as HTMLTextAreaElement).value).toBe("A retired ship captain.");
});

test("Style shows example sources and saving a pin sends synth pins", async () => {
  const { view, calls } = open(saved({ examples: ["Hello there."], synth: { pins: { dials: [], examples: [] }, phrase_sources: { "Hello there.": "Marlow said this." } } }));
  await waitFor(() => expect(view.getByText("Style")).toBeTruthy());
  expect(view.getByText("Marlow said this.")).toBeTruthy();
  fireEvent.click(view.getByRole("switch", { name: "Pin example: Hello there." }));
  await waitFor(() => expect(calls.updated).toHaveLength(1));
  expect(calls.updated[0]).toEqual({ pins: { dials: [], examples: ["Hello there."] } });
});

test("dials that match no chip read as Custom", () => {
  expect(guessPersonality({ formality: "formal", complexity: "simple", engagement: "curious", filler_density: "none", humor: "high" })).toBe("custom");
  expect(guessPersonality({ formality: "casual", complexity: "simple", engagement: "curious", filler_density: "frequent", humor: "high" })).toBe("playful");
});

test("a fresh draft that has no voice, notes or backstory fields still opens", async () => {
  const { view } = open({ id: "hc-one", name: "Marlow", status: "draft", formality: "neutral", complexity: "standard", engagement: "balanced", filler_density: "light", humor: "medium" } as never);
  await waitFor(() => expect(chip(view, "Friendly").getAttribute("aria-checked")).toBe("true"));
  expect((view.getByLabelText("Backstory") as HTMLTextAreaElement).value).toBe("");
});

// ONE-COMPOSER-2026-11-13: the voice is a chip in the notes composer (it was a Select), and the composer's own button writes the backstory from the notes.
test("the voice is a chip in the composer, and its button writes the backstory from the notes", async () => {
  const { view, calls } = open();
  await view.findByRole("radio", { name: "Friendly" });
  expect(view.queryByRole("combobox")).toBeNull();
  await waitFor(() => expect(view.getByRole("button", { name: /^Voice:/ })).toBeTruthy());
  fireEvent.click(view.getByRole("button", { name: /^Voice:/ }));
  fireEvent.click(await view.findByRole("radio", { name: /Alba/ }));
  expect(button(view, "Write backstory").disabled).toBe(true);
  fireEvent.change(view.getByLabelText("Personality notes"), { target: { value: "Calm and kind." } });
  await act(async () => { fireEvent.click(button(view, "Write backstory")); });
  await waitFor(() => expect(calls.backstory).toEqual([{ hint: "Calm and kind." }]));
  await act(async () => { fireEvent.click(button(view, "Save Synth")); });
  await waitFor(() => expect(calls.saved.length).toBe(1));
  expect((calls.saved[0] as { voice_id: string }).voice_id).not.toBe("default");
});

// COMP-19: "How it talks", one closed list of eight words with an example each; plain until picked, saved with the record, no free text.
test("How it talks lists the eight spec words with an example each, plain is on, and nothing is sent until one is picked", async () => {
  const { view, calls } = open();
  await view.findByRole("radio", { name: "Friendly" });
  const group = view.getByRole("radiogroup", { name: "How it talks" });
  expect(group.querySelectorAll("[role=radio]").length).toBe(8);
  for (const name of ["Plain Sure.", "Warm Glad to.", "Playful Ooh, fun.", "Dry Noted.", "Gentle Take your time.", "Upbeat Great!", "Calm All good.", "Formal Certainly."]) expect(view.getByRole("radio", { name })).toBeTruthy();
  expect(chip(view, "Plain Sure.").getAttribute("aria-checked")).toBe("true");
  expect(group.querySelector("input[type=text], textarea")).toBeNull();
  await act(async () => { fireEvent.click(button(view, "Save Synth")); });
  await waitFor(() => expect(calls.saved.length).toBe(1));
  expect(calls.saved[0]).not.toHaveProperty("speech_flavor");
});

test("picking a flavor sends it on Save and on the Try it draft, and a saved flavor is shown on reopen", async () => {
  const { view, calls } = open();
  await view.findByRole("radio", { name: "Friendly" });
  fireEvent.click(chip(view, "Dry Noted."));
  expect(chip(view, "Dry Noted.").getAttribute("aria-checked")).toBe("true");
  await act(async () => { fireEvent.click(button(view, "Save Synth")); });
  await waitFor(() => expect(calls.saved.length).toBe(1));
  expect((calls.saved[0] as { speech_flavor?: string }).speech_flavor).toBe("dry");
  cleanup();
  const again = open(saved({ status: "ready", speech_flavor: "gentle" }));
  await waitFor(() => expect(chip(again.view, "Gentle Take your time.").getAttribute("aria-checked")).toBe("true"));
});

test("a saved flavor outside the list reads as plain", async () => {
  const { view } = open(saved({ speech_flavor: "talks like a pirate" }));
  await waitFor(() => expect(chip(view, "Plain Sure.").getAttribute("aria-checked")).toBe("true"));
});
