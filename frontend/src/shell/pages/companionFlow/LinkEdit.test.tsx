import { afterEach, beforeEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api, ApiError, type CompanionLook, type CompanionStates } from "@/lib/api";
import { CompanionShellViewer } from "@/lib/companionShells";
import { CompanionFlowPage } from "@/shell/pages/companionFlow/CompanionFlowPage";
import { flowErrorText } from "@/shell/pages/companionFlow/errors";

const methods = ["settingsValues", "companions", "editCompanion", "companionLook", "companionStates", "companionStateRun", "companionLookJob", "companionPackJob"] as const;
const originals = Object.fromEntries(methods.map((key) => [key, api[key]]));
const realMatchMedia = window.matchMedia;
afterEach(() => { cleanup(); Object.assign(api, originals); window.matchMedia = realMatchMedia; });
beforeEach(() => { window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as never; });

const states: CompanionStates = { sheet_ready: true, start_ready: true, key: "#00FF00", states: [], run: null, counts: { approved: 0, total: 0, required_missing: [] } };
const look: CompanionLook = { versions: [], rest: null, key: "#00FF00", sheet: null, ready_for_video: false, start_ready: false, can_generate: true, styles: [], audience_cap: "all" };
function Where() { return <div data-testid="where">{useLocation().pathname}{useLocation().search}</div>; }

function open(path: string, edit: Record<string, unknown>) {
  const asked = { states: [] as string[], look: [] as string[] };
  api.settingsValues = async () => [{ key: "companions.preview_shells", value: true, source: "user", label: "Preview", level: "basic", secret: false }] as never;
  api.companions = async () => ({ allowed: true, can_create: true, can_discover: false, default_id: "x", companions: [], discover: [], robots: null });
  api.editCompanion = async (id) => ({ id, name: "Marlow", ...edit }) as never;
  api.companionLook = async (id) => { asked.look.push(id); return look; };
  api.companionStates = async (id) => { asked.states.push(id); return states; };
  api.companionStateRun = async () => ({ state: "running", label: "Making", percent: 40, current: null, takes_made: 0, error: null });
  api.companionLookJob = async () => ({ state: "running", percent: 10, label: "Working", versions: [], error: null });
  api.companionPackJob = (async () => { throw new ApiError("none", 404); }) as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><CompanionShellViewer.Provider value={{ id: "person-sage" } as never}><MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/companions/:id/create" element={<><CompanionFlowPage /><Where /></>} />
  </Routes></MemoryRouter></CompanionShellViewer.Provider></QueryClientProvider>);
  return { view, asked };
}

test("a link opened by someone who may edit the synth runs Animate against the synth, never the link", async () => {
  const { view, asked } = open("/companions/hc-link-one/create?step=2", { link: { synth_id: "hc-synth", can_edit_synth: true } });
  await view.findByText("Step 2 of 3 · Generate and review your animations");
  await waitFor(() => expect(asked.states.length).toBeGreaterThan(0));
  expect(new Set(asked.states)).toEqual(new Set(["hc-synth"]));
  expect(asked.look.every((id) => id === "hc-synth")).toBe(true);
  expect(view.queryByText(/animation belongs to the synth/i)).toBeNull();
});

test("a link opened by someone who may not edit the synth shows the plain card and calls nothing about the synth", async () => {
  const { view, asked } = open("/companions/hc-link-one/create?step=2", { link: { synth_id: "hc-synth", can_edit_synth: false } });
  await view.findByText("Animation belongs to the synth");
  expect(view.getByText(/the synth's maker or an admin can change/i)).toBeTruthy();
  expect(asked.states).toEqual([]);
  expect(asked.look).toEqual([]);
  expect(view.queryByText("That did not work")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Continue" }));
  await view.findByText(/Step 3 of 3/);
});

test("a synth opened directly keeps calling its own id", async () => {
  const { view, asked } = open("/companions/hc-synth/create?step=2", {});
  await view.findByText("Step 2 of 3 · Generate and review your animations");
  await waitFor(() => expect(asked.states.length).toBeGreaterThan(0));
  expect(new Set(asked.states)).toEqual(new Set(["hc-synth"]));
});

test("the synth-only refusal never shows as 'That did not work' text", () => {
  const raw = "That is part of the synth, so it is not changed from your companion. Change your companion's name, voice, look or personality instead.";
  const shown = flowErrorText(new ApiError(raw, 403));
  expect(shown).not.toContain("That is part of the synth");
  expect(shown).toContain("synth's maker or an admin");
});

test("a photo refused for a synth that is for everyone reads as the audience reason, in the person's language", () => {
  const raw = "This synth is for everyone, so it can't use a photo. Make it for adults only first, or pick a drawn character.";
  expect(flowErrorText(new ApiError(raw, 422))).toBe(raw);
  expect(flowErrorText(new ApiError(raw, 422))).not.toContain("friendly dragon");
});
