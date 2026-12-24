import { afterEach, beforeEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api, ApiError, type CompanionLook, type CompanionStates } from "@/lib/api";
import { CompanionShellViewer } from "@/lib/companionShells";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { CompanionFlowPage } from "@/shell/pages/companionFlow/CompanionFlowPage";

const methods = ["settingsValues", "companions", "editCompanion", "companionLook", "companionStates", "companionStateRun", "companionLookJob", "companionPackJob", "companionAvatar", "getCompanionLookStyles", "people", "uploadCompanionLook", "setCompanionLookRest"] as const;
const originals = Object.fromEntries(methods.map((key) => [key, api[key]]));
const realMatchMedia = window.matchMedia;
const realReplaceState = window.history.replaceState.bind(window.history);
let urls: string[] = [];
afterEach(() => { cleanup(); Object.assign(api, originals); window.matchMedia = realMatchMedia; window.history.replaceState = realReplaceState; });
beforeEach(() => { urls = []; window.history.replaceState = ((state: unknown, title: string, url?: string | URL | null) => { if (url) urls.push(String(url)); return realReplaceState(state, title, url); }) as never; window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as never; });

const states: CompanionStates = { sheet_ready: true, start_ready: true, key: "#00FF00", states: [], run: null, counts: { approved: 0, total: 0, required_missing: [] } };
const withPicture: CompanionLook = { versions: [{ id: "v-1", label: "Picture v-1", source: "generated", width: 1024, height: 1024, created_at: "2026-10-29T12:00:00Z", from: null, url: "/api/companions/hc-synth/look/v-1/image" }], rest: "v-1", key: "#00FF00", sheet: null, ready_for_video: false, start_ready: true, can_generate: true, styles: [], audience_cap: "all" };
function Where() { return <div data-testid="where">{useLocation().pathname}{useLocation().search}</div>; }

function open(path: string, edit: Record<string, unknown> = {}, look: CompanionLook = withPicture) {
  api.settingsValues = async () => [{ key: "companions.preview_shells", value: true, source: "user", label: "Preview", level: "basic", secret: false }] as never;
  api.companions = async () => ({ allowed: true, can_create: true, can_discover: false, default_id: "x", companions: [], discover: [], robots: null });
  api.editCompanion = async (id) => ({ id, name: "Marlow", ...edit }) as never;
  api.companionLook = async () => look;
  api.companionStates = async () => states;
  api.companionStateRun = async () => ({ state: "running", label: "Making", percent: 40, current: null, takes_made: 0, error: null });
  api.companionLookJob = async () => ({ state: "running", percent: 10, label: "Working", versions: [], error: null });
  api.companionPackJob = (async () => { throw new ApiError("none", 404); }) as never;
  api.companionAvatar = (async () => ({ avatar: { id: "hc-synth", name: "Marlow", key: "#00FF00", version: 1, portrait: "/api/companions/hc-synth/look/v-1/image", states: {} } })) as never;
  api.getCompanionLookStyles = async () => ({ styles: [], keep: { id: "keep" as const, label: "Keep as is" } });
  api.people = async () => [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><WakeWordPersonContext.Provider value={{ id: "person-sage", role: "adult", age_band: "adult" } as never}><CompanionShellViewer.Provider value={{ id: "person-sage" } as never}><MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/companions/create" element={<><CompanionFlowPage /><Where /></>} />
    <Route path="/companions/:id/create" element={<><CompanionFlowPage /><Where /></>} />
  </Routes></MemoryRouter></CompanionShellViewer.Provider></WakeWordPersonContext.Provider></QueryClientProvider>);
  return view;
}

test("editing an existing synth opens on the choice with its picture, not on a step", async () => {
  const view = open("/companions/hc-synth/create");
  await view.findByText("Edit Marlow");
  expect(view.getByRole("button", { name: "Change look" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Animate" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Personality" })).toBeTruthy();
  expect(view.queryByText(/Step \d of 3/)).toBeNull();
  await waitFor(() => expect((view.getByAltText("Marlow's current picture") as HTMLImageElement).src).toContain("/look/v-1/image"));
});

test("each choice goes to its screen and the address names it", async () => {
  const look = open("/companions/hc-synth/create");
  await look.findByText("Edit Marlow");
  fireEvent.click(look.getByRole("button", { name: "Change look" }));
  await look.findByText("Step 1 of 3 · Design your synth's appearance");
  await waitFor(() => expect(urls.at(-1)).toBe("/companions/hc-synth/create?step=1"));
  cleanup();
  const animate = open("/companions/hc-synth/create");
  await animate.findByText("Edit Marlow");
  fireEvent.click(animate.getByRole("button", { name: "Animate" }));
  await animate.findByText("Step 2 of 3 · Generate and review your animations");
  await waitFor(() => expect(urls.at(-1)).toBe("/companions/hc-synth/create?step=2"));
  cleanup();
  const personality = open("/companions/hc-synth/create");
  await personality.findByText("Edit Marlow");
  fireEvent.click(personality.getByRole("button", { name: "Personality" }));
  await personality.findByText(/Step 3 of 3/);
});

test("an address that names a step skips the choice, and a new synth starts on step 1", async () => {
  const named = open("/companions/hc-synth/create?step=2");
  await named.findByText("Step 2 of 3 · Generate and review your animations");
  expect(named.queryByText("Edit Marlow")).toBeNull();
  cleanup();
  const fresh = open("/companions/create");
  await fresh.findByText("Step 1 of 3 · Design your synth's appearance");
  expect(fresh.queryByRole("button", { name: "Personality" })).toBeNull();
});

test("a link that may not edit its synth still gets the plain card after the choice", async () => {
  const view = open("/companions/hc-link/create", { link: { synth_id: "hc-synth", can_edit_synth: false } });
  await view.findByText("Edit Marlow");
  fireEvent.click(view.getByRole("button", { name: "Animate" }));
  await view.findByText("Animation belongs to the synth");
});

test("step 1 of an existing synth with no look pictures shows the picture it already has, not the empty prompt", async () => {
  const view = open("/companions/hc-synth/create?step=1", {}, { ...withPicture, versions: [], rest: null, start_ready: false });
  await view.findByText("Step 1 of 3 · Design your synth's appearance");
  await waitFor(() => expect((view.getByAltText("Marlow, current picture") as HTMLImageElement).src).toContain("/look/v-1/image"));
  expect(view.queryByText("Your character will appear here")).toBeNull();
});

test("a new synth still shows the empty prompt on step 1", async () => {
  const view = open("/companions/create");
  await view.findByText("Your character will appear here");
});

test("step 2 of an existing synth previews from its own starting picture with nothing approved in this visit", async () => {
  const view = open("/companions/hc-synth/create?step=2");
  const preview = await view.findByRole("button", { name: "Preview" });
  await waitFor(() => expect((preview as HTMLButtonElement).disabled).toBe(false));
  expect(view.queryByText(/Approve a picture on the first screen/)).toBeNull();
});

test("step 2 of a synth with a picture but no saved starting picture keeps it in one press, and Preview then works from it", async () => {
  let saved = false; const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }), { status: 200 })) as never;
  try {
    const view = open("/companions/hc-synth/create?step=2");
    api.companionLook = async () => (saved ? withPicture : { ...withPicture, versions: [], rest: null, start_ready: false });
    api.uploadCompanionLook = async (_id, form) => { calls.push(`upload:${(form.get("image") as File).name}`); return { id: "v-1" }; };
    api.setCompanionLookRest = async (_id, version) => { calls.push(`rest:${version}`); saved = true; return { rest: version, sheet_reset: false }; };
    const preview = await view.findByRole("button", { name: "Preview" });
    await waitFor(() => expect((preview as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(await view.findByRole("button", { name: "Use this picture" }));
    await waitFor(() => expect(calls).toEqual(["upload:current-picture.png", "rest:v-1"]));
    await waitFor(() => expect((view.getByRole("button", { name: "Preview" }) as HTMLButtonElement).disabled).toBe(false));
    expect(view.queryByRole("button", { name: "Use this picture" })).toBeNull();
  } finally { globalThis.fetch = realFetch; }
});

test("the 'approve a picture on the first screen' hint is gone when the synth has a picture to keep, and after keeping it", async () => {
  let saved = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(new Blob([new Uint8Array([1])], { type: "image/png" }), { status: 200 })) as never;
  try {
    const view = open("/companions/hc-synth/create?step=2");
    api.companionLook = async () => (saved ? withPicture : { ...withPicture, versions: [], rest: null, start_ready: false });
    api.uploadCompanionLook = async () => ({ id: "v-1" });
    api.setCompanionLookRest = async (_id, version) => { saved = true; return { rest: version, sheet_reset: false }; };
    await view.findByRole("button", { name: "Use this picture" });
    expect(view.queryByText(/Approve a picture on the first screen/)).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Use this picture" }));
    await waitFor(() => expect((view.getByRole("button", { name: "Preview" }) as HTMLButtonElement).disabled).toBe(false));
    expect(view.queryByText(/Approve a picture on the first screen/)).toBeNull();
  } finally { globalThis.fetch = realFetch; }
});

test("the Starting picture card shows the synth's own picture as its thumbnail, not an empty circle", async () => {
  const view = open("/companions/hc-synth/create?step=2", {}, { ...withPicture, versions: [], rest: null, start_ready: false });
  await view.findByRole("button", { name: "Use this picture" });
  const thumb = await view.findByTestId("starting-picture-thumb") as HTMLImageElement;
  expect(thumb.getAttribute("src")).toContain("/look/v-1/image");
});
