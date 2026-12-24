import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TALKING_SAMPLE_LINE } from "@maipai/home-backend/src/lib/companionRig/talkingSampleLine";
import { api, ApiError, type CompanionPackFind, type CompanionPackJob } from "@/lib/api";
import { i18n } from "@lingui/core";
import { __setPackSampleSpeakerForTests } from "@/lib/packSample";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";

// The kit player is mocked so the test sees its props; the real player is checked in WebKit.
// The cue builders stay real (packSpeech imports them from the same entry): a mock that kept only the player left every later file in the process without them.
// A copy, not the live module: the mock below replaces the module's exports in place.
const realKit = { ...await import("@maipai/ui/src/elements/companion-pack") };
mock.module("@maipai/ui/src/elements/companion-pack", () => ({
  ...realKit,
  CompanionPackPlayer: (props: { baseUrl: string; state: string; speech?: unknown }) => <div data-testid="pack-player" data-base={props.baseUrl} data-state={props.state} data-speech={props.speech ? "yes" : "no"} />,
}));
// Module mocks outlive the file in Bun: one process runs every file of a shard, so the real player goes back when this file ends.
afterAll(() => { mock.module("@maipai/ui/src/elements/companion-pack", () => realKit); });
const { PackSection, packPollMs, previewPercent } = await import("@/shell/pages/companionFlow/PackSection");

const methods = ["companion", "health", "companionPackJob", "startCompanionPackJob", "findCompanionPackInputs", "approveCompanionPackStage", "cancelCompanionPackJob", "answerCompanionPhotoSubject"] as const;
const originals = Object.fromEntries(methods.map((key) => [key, api[key]]));
const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); __setPackSampleSpeakerForTests(null); Object.assign(api, originals); globalThis.fetch = realFetch; });

const READY = { kind: "none", pid: null, alive: true, availability: "ready" };
const PAUSED = { kind: "failed", pid: null, alive: false, availability: "unavailable", cause: "memory", notice: { adult: "Picture making is paused. It starts again by itself.", teen: "t", child: "c", repairs_link: null } };
const names = ["source", "clips", "track", "shapes", "emotion", "assemble", "validate", "install"] as const;
const job = (extra: Partial<CompanionPackJob> = {}, done = 0): CompanionPackJob => ({ job: "j1", status: "running", stage: "clips", waiting_for: null, error: null, still_id: "v-1", shapes: "photo", stages: names.map((name, i) => ({ name, status: i < done ? "done" : "pending", reasons: [], report: null, stack_jobs: [] })), ...extra });

function open(current: CompanionPackJob | null, image: unknown = READY, extra: { autoStart?: boolean; stillId?: string | null; find?: () => Promise<CompanionPackFind> } = {}) {
  const calls = { start: [] as unknown[], approve: [] as string[], cancel: 0, find: 0 };
  api.findCompanionPackInputs = async () => { calls.find++; return extra.find ? extra.find() : { status: "photo", reason: null, source: null, confidence: null, width: null, height: null, mouth: null, eyes: null }; };
  api.health = async () => ({ brain: "stack", voice: "stack", ok: true, uptimeSeconds: 1, sidecars: [], engines: { chat: READY, embed: READY, background: READY, voice: READY, image, video: READY } }) as never;
  api.companionPackJob = async () => { if (!current) throw new ApiError("No pack job.", 404); return current; };
  api.startCompanionPackJob = async (_id, body) => { calls.start.push(body); current = job({}, 1); return current; };
  api.approveCompanionPackStage = async (_id, stage) => { calls.approve.push(stage); return job({}, 3); };
  api.cancelCompanionPackJob = async () => { calls.cancel++; current = job({ status: "cancelled" }); return current; };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><WakeWordPersonContext.Provider value={{ role: "adult", age_band: "adult" } as never}><PackSection companionId="hc-one" stillId={extra.stillId === undefined ? "v-1" : extra.stillId} {...(extra.autoStart ? { autoStart: true } : {})} /></WakeWordPersonContext.Provider></QueryClientProvider>);
  return { view, calls };
}
type View = ReturnType<typeof open>["view"];
const btn = (view: View, name: string) => view.getByRole("button", { name }) as HTMLButtonElement;

test("collapsed: the intro line and the Preview button only, and Preview starts the quick preview with the approved picture", async () => {
  const { view, calls } = open(null);
  const make = await waitFor(() => btn(view, "Preview"));
  expect(view.queryByRole("progressbar")).toBeNull();
  fireEvent.click(make);
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: false, mode: "preview" }]));
  await view.findByText("Making the clips... 13%");
});

test("Preview needs no engine (it is made by code), so a paused picture engine does not disable it; Make higher quality carries the existing reason", async () => {
  const { view } = open(null, PAUSED);
  await waitFor(() => expect(btn(view, "Preview").disabled).toBe(false));
  cleanup();
  const done = open(job({ status: "done", stage: null, mode: "preview", instant_installed: true, preview: { pack_url_base: "/api/companions/hc-one/pack/", pack_json_url: "/api/companions/hc-one/pack/pack.json", installed: true } }, 1), PAUSED);
  await waitFor(() => expect(btn(done.view, "Make higher quality").title).toBe("Picture making is paused. It starts again by itself."));
  expect(btn(done.view, "Make higher quality").disabled).toBe(true);
});

test("a running job shows the stage in words with its percent, and Stop cancels", async () => {
  const { view, calls } = open(job({ stage: "track" }, 2));
  await view.findByText("Tracking the head... 25%");
  fireEvent.click(btn(view, "Stop"));
  await waitFor(() => expect(calls.cancel).toBe(1));
  await waitFor(() => btn(view, "Preview"));
});

test("approval B lists the clips; Looks good approves B and Make it again restarts", async () => {
  const clips = ["idle", "listening", "thinking", "speaking"].map((state) => ({ state, take: `t-${state}`, url: `/clip/${state}.h264.mp4` }));
  const { view, calls } = open(job({ status: "waiting_approval", waiting_for: "B", clips }, 2));
  await view.findByText("Idle");
  expect(view.getByText("Speaking")).toBeTruthy();
  fireEvent.click(btn(view, "Looks good, continue"));
  await waitFor(() => expect(calls.approve).toEqual(["B"]));
  await view.findByText("Making the clips... 38%");
});

test("approval B: Make it again restarts the job", async () => {
  const { view, calls } = open(job({ status: "waiting_approval", waiting_for: "B", clips: [] }, 2));
  fireEvent.click(await waitFor(() => btn(view, "Make it again")));
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: true }]));
});

test("approval C mounts the kit player on the preview pack; Use this character approves C, Not yet stops", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ name: "man" }), { status: 200, headers: { "content-type": "application/json" } })) as never;
  const { view, calls } = open(job({ status: "waiting_approval", waiting_for: "C", preview: { pack_url_base: "/api/companions/hc-one/pack-job/preview/", pack_json_url: "/api/companions/hc-one/pack-job/preview/pack.json", installed: false } }, 7));
  const player = await view.findByTestId("pack-player");
  expect(player.getAttribute("data-base")).toBe("/api/companions/hc-one/pack-job/preview/");
  fireEvent.click(btn(view, "Use this character"));
  await waitFor(() => expect(calls.approve).toEqual(["C"]));
});

test("approval C: Not yet stops the job", async () => {
  globalThis.fetch = (async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })) as never;
  const { view, calls } = open(job({ status: "waiting_approval", waiting_for: "C", preview: { pack_url_base: "/p/", pack_json_url: "/p/pack.json", installed: false } }, 7));
  fireEvent.click(await waitFor(() => btn(view, "Not yet")));
  await waitFor(() => expect(calls.cancel).toBe(1));
});

test("a failed job shows its plain reason and Try again restarts it", async () => {
  const { view, calls } = open(job({ status: "failed", error: "The head could not be found in the picture. Use a picture that shows the face." }, 2));
  await view.findByText("The head could not be found in the picture. Use a picture that shows the face.");
  fireEvent.click(btn(view, "Try again"));
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: true }]));
});

test("a refused start shows Home's reason", async () => {
  const { view } = open(null);
  api.startCompanionPackJob = async () => { throw new ApiError("Pack making is for adults only here. Ask an adult to make it.", 403); };
  fireEvent.click(await waitFor(() => btn(view, "Preview")));
  await view.findByText("Pack making is for adults only here. Ask an adult to make it.");
});

test("a finished job says Done", async () => {
  const { view } = open(job({ status: "done", stage: null }, 8));
  await view.findByText(/^Done\./);
});

test("autoStart makes the quick preview by itself, once, when no job exists", async () => {
  const { calls } = open(null, READY, { autoStart: true });
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: false, mode: "preview" }]));
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(calls.start.length).toBe(1);
});

test("autoStart leaves a job that already exists alone", async () => {
  const { view, calls } = open(job({ status: "running" }, 2), READY, { autoStart: true });
  await view.findByRole("status");
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(calls.start).toEqual([]);
});

test("autoStart does not wait for the picture or video engines: the quick preview needs neither", async () => {
  const { calls } = open(null, PAUSED, { autoStart: true });
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: false, mode: "preview" }]));
});

const quick = (extra: Partial<CompanionPackJob> = {}): CompanionPackJob => job({ mode: "preview", stage: "instant", estimate_seconds: 8, remaining_seconds: 6, ...extra }, 0);
const installedPreview = { pack_url_base: "/api/companions/hc-one/pack/", pack_json_url: "/api/companions/hc-one/pack/pack.json", installed: true };

test("a running quick preview shows the measured time left, then nearly done once the estimate has run out", async () => {
  const first = open(quick());
  await first.view.findByText("Making a quick preview, about 6 seconds left");
  expect(previewPercent({ estimate_seconds: 8, remaining_seconds: 6 })).toBe(25);
  cleanup();
  const late = open(quick({ remaining_seconds: 0 }));
  await late.view.findByText("Making a quick preview, nearly done");
  expect(previewPercent({ estimate_seconds: 8, remaining_seconds: 0 })).toBe(95); expect(previewPercent({ estimate_seconds: null, remaining_seconds: null })).toBe(0);
});

test("Preview, checking: a maker whose job carries idle_preview sees the code-made loop with that label, only while it runs and not installed; without the flag, or once installed, nothing", async () => {
  const withFlag = open(quick({ idle_preview: true }));
  await withFlag.view.findByText("Preview, checking");
  const video = withFlag.view.container.querySelector("video") as HTMLVideoElement | null;
  expect(video?.getAttribute("src") ?? video?.querySelector("source")?.getAttribute("src") ?? "").toContain("/api/companions/hc-one/pack-job/idle-preview");
  cleanup();
  const plain = open(quick());
  await plain.view.findByText(/Making a quick preview/);
  expect(plain.view.queryByText("Preview, checking")).toBeNull();
  cleanup();
  const installed = open(quick({ idle_preview: true, instant_installed: true, preview: { pack_url_base: "/api/companions/hc-one/pack/", pack_json_url: "/api/companions/hc-one/pack/pack.json", installed: true } }));
  await waitFor(() => expect(installed.view.queryByText("Preview, checking")).toBeNull());
});

test("a finished quick preview plays in the real player with Hear it; Make higher quality continues the job and Preview again starts over", async () => {
  withManifest({ name: "frog", mouth: { calm: { dir: "mouth/calm" } } }); api.companion = async () => ({ voice_value: "" }) as never;
  const { view, calls } = open(quick({ status: "done", stage: null, remaining_seconds: null, instant_installed: true, preview: installedPreview }));
  expect((await view.findByTestId("pack-player")).getAttribute("data-base")).toBe("/api/companions/hc-one/pack/");
  await waitFor(() => expect(btn(view, "Hear it").disabled).toBe(false));
  fireEvent.click(btn(view, "Make higher quality"));
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: false }]));
  cleanup();
  const again = open(quick({ status: "done", stage: null, remaining_seconds: null, instant_installed: true, preview: installedPreview }));
  fireEvent.click(await waitFor(() => btn(again.view, "Preview again")));
  await waitFor(() => expect(again.calls.start).toEqual([{ still_id: "v-1", restart: true, mode: "preview" }]));
});

test("a quick preview with an empty {} manifest still renders the idle player and no Hear it", async () => {
  withManifest({});
  const { view } = open(quick({ status: "done", stage: null, remaining_seconds: null, instant_installed: true, preview: installedPreview }));
  await view.findByTestId("pack-player"); expect(view.queryByText("Hear it")).toBeNull();
});

test("a later step that failed keeps the preview: the screen says so and Try again continues without starting over", async () => {
  const { view, calls } = open(job({ mode: "full", status: "failed", stage: "emotion", resumable: true, instant_installed: true, error: "The safety check could not look at a picture, so the higher quality steps stopped. Your quick preview is still installed. Choose Try again to continue from this step." }, 4));
  await view.findByText(/Your quick preview is still installed and works in the chat pane/);
  fireEvent.click(btn(view, "Try again"));
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: false }]));
});

test("a failed quick preview offers Try again as a preview, never as the full job", async () => {
  const { view, calls } = open(quick({ status: "failed", error: "The quick preview could not find the mouth and eyes in this picture. Mark the mouth box and the eyes, or choose a picture where the face is clear, then try again." }));
  fireEvent.click(await waitFor(() => btn(view, "Try again")));
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: false, mode: "preview" }]));
});

const waitingC = () => job({ status: "waiting_approval", waiting_for: "C", preview: { pack_url_base: "/p/", pack_json_url: "/p/pack.json", installed: false } }, 7);
const withManifest = (manifest: unknown) => { globalThis.fetch = (async () => new Response(JSON.stringify(manifest), { status: 200, headers: { "content-type": "application/json" } })) as never; };
const sampleCalls = () => { const spoken: Array<{ line: string; voice: string | undefined }> = []; let end: () => void = () => undefined; __setPackSampleSpeakerForTests((line, voice, onEnd) => { spoken.push({ line, voice }); end = onEnd; return { stop: () => undefined }; }); return { spoken, finish: () => end() }; };

test("approval C offers Hear it when the pack has mouth shapes, speaks the fixed line in the companion's voice and plays the speak state, then returns to idle", async () => {
  withManifest({ name: "pixar", mouth: { calm: { dir: "mouth/calm" } } });
  api.companion = async () => ({ voice_value: "voice-9" }) as never;
  const { spoken, finish } = sampleCalls();
  const { view } = open(waitingC());
  const hear = await waitFor(() => { const b = btn(view, "Hear it"); expect((b as HTMLButtonElement).disabled).toBe(false); return b; });
  expect((await view.findByTestId("pack-player")).getAttribute("data-state")).toBe("idle");
  fireEvent.click(hear);
  expect(spoken).toEqual([{ line: "Hello, this is how I sound.", voice: "voice-9" }]);
  await waitFor(() => expect(view.getByTestId("pack-player").getAttribute("data-state")).toBe("speak"));
  act(() => finish());
  await waitFor(() => expect(view.getByTestId("pack-player").getAttribute("data-state")).toBe("idle"));
});

test("approval C has no Hear it when the pack has no mouth shapes, and an empty {} manifest still renders the idle player", async () => {
  withManifest({ name: "plain" });
  const { view } = open(waitingC());
  await view.findByTestId("pack-player");
  expect(view.queryByText("Hear it")).toBeNull();
  cleanup();
  withManifest({});
  const again = open(waitingC());
  await again.view.findByText("Your talking character is ready. Watch it move, then decide.");
  expect(again.view.queryByText("Hear it")).toBeNull();
});

test("the spoken line is fixed text from the catalog: a translated catalog changes it", async () => {
  withManifest({ name: "pixar", mouth: { calm: { dir: "mouth/calm" } } });
  api.companion = async () => ({ voice_value: "" }) as never;
  const { spoken } = sampleCalls();
  const before = i18n.locale;
  i18n.load("zz", { "Hello, this is how I sound.": "Hola, así sueno yo.", "Hear it": "Escúchalo" }); i18n.activate("zz");
  try {
    const { view } = open(waitingC());
    const hear = await waitFor(() => { const b = btn(view, "Escúchalo"); expect((b as HTMLButtonElement).disabled).toBe(false); return b; });
    fireEvent.click(hear);
    expect(spoken).toEqual([{ line: "Hola, así sueno yo.", voice: undefined }]);
  } finally { i18n.activate(before); }
});

// ---------------------------------------------------------------- COMP-23: the stage chips (Idle ready, Talking ready, Improving)

type Chip = NonNullable<CompanionPackJob["progress"]>[number];
const chip = (id: Chip["id"], state: Chip["state"], extra: Partial<Chip> = {}): Chip => ({ id, state, viewable: false, progress: null, why: null, detail: null, cue: null, ...extra });
const staged = (chips: Chip[], extra: Partial<CompanionPackJob> = {}) => quick({ instant_installed: true, preview: installedPreview, character: { treatment: "stylised", source: "no_face", reason: "x" }, progress: chips, ...extra });
const MOUTHS = { name: "frog", mouth: { calm: { dir: "mouth/calm" } } };

test("the chips show in order with plain labels, idle is playable as soon as it is ready while talking is still being made", async () => {
  withManifest(MOUTHS); api.companion = async () => ({ voice_value: "" }) as never;
  const { view } = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "working", { viewable: true, progress: 40 }), chip("improving", "pending", { why: "not_started" })]));
  await view.findByText("Idle ready"); view.getByText("Making it talk..."); view.getByText("Improving: not started");
  const group = view.getByRole("group", { name: "Build stages" }); expect(group.textContent).toBe("Idle readyMaking it talk...Improving: not started");
  expect((await view.findByTestId("pack-player")).getAttribute("data-state")).toBe("idle"); // idle plays now
  expect(view.queryByText("Hear it")).toBeNull(); // viewing the idle stage: nothing to listen to yet
  expect(view.getByRole("progressbar")).toBeTruthy(); expect(view.queryByText(/Choose Make higher quality to start this step/)).toBeNull(); // only Stop is available while it runs
  fireEvent.click(view.getByText("Making it talk...")); // look at the talking stage
  await waitFor(() => expect(btn(view, "Hear it").disabled).toBe(false));
});

test("each state says what to do: not available yet, no mouth, failed with the earlier stage kept", async () => {
  withManifest(MOUTHS);
  const a = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "unavailable", { viewable: true, why: "no_lip_sync", cue: "nod" }), chip("improving", "pending", { why: "not_started" })], { status: "done", stage: null, character: { treatment: "photo_human", source: "landmarks", reason: "x" } }));
  await a.view.findByText("Making it talk: not available yet"); a.view.getByText("Real lip sync for a photo of a person is not available yet. It nods gently while it speaks.");
  a.view.getByText("Treated as a photo of a person: it breathes, blinks and nods while it speaks."); cleanup();
  const b = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "ready", { viewable: true, why: "no_mouth_pulse", cue: "pulse" }), chip("improving", "pending")], { status: "done", stage: null }));
  await b.view.findByText("Talking ready"); b.view.getByText(/No mouth was found on this character, so it speaks with a gentle pulse/); cleanup();
  const c = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "failed", { viewable: true, detail: "The mouth shapes did not come out. Try again.", why: "kept_earlier" }), chip("improving", "pending")], { status: "failed", stage: "talking", error: "The mouth shapes did not come out. Try again." }));
  await c.view.findByText("Talking failed"); c.view.getByText("The mouth shapes did not come out. Try again. The idle loop is still installed. Choose Try again to continue from here.");
  expect((await c.view.findByTestId("pack-player")).getAttribute("data-state")).toBe("idle"); // the idle stage still plays after a later failure
  fireEvent.click(btn(c.view, "Try again")); await waitFor(() => expect(c.calls.start).toEqual([{ still_id: "v-1", restart: false, mode: "preview" }]));
});

test("a failed Making it talk says why in plain words, keeps the idle loop playable, and shows the percentage while it works", async () => {
  withManifest(MOUTHS);
  const a = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "failed", { viewable: true, cue: "nod", code: "no_face", detail: "Couldn't make it talk: no face was found. The picture still idles and nods.", why: "kept_earlier" }), chip("improving", "pending")], { status: "failed", stage: "talking", error: "x" }));
  await a.view.findByText("Talking failed"); a.view.getByText("Couldn't make it talk: no face was found. The picture still idles and nods.");
  expect((await a.view.findByTestId("pack-player")).getAttribute("data-state")).toBe("idle"); cleanup();
  cleanup();
  const c = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "working", { viewable: true, cue: "nod", progress: 10, why: "setting_up" }), chip("improving", "pending")], { status: "running", stage: "talking" }));
  await c.view.findByText("Getting the talking tools ready. The first time takes about a minute and only happens once."); cleanup();
  const b = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "working", { viewable: true, cue: "nod", progress: 42 }), chip("improving", "pending")], { status: "running", stage: "talking" }));
  await b.view.findByText("Making it talk..."); const bar = b.view.getByRole("progressbar", { name: "Making it talk..." }); expect((bar.firstElementChild as HTMLElement).style.transform).toBe("translateX(-58%)"); // 42 percent of the bar is filled
});

test("a photo of a person that needs a yes asks once; Yes records it and makes the preview again, No records it and keeps the nod", async () => {
  withManifest(MOUTHS);
  const needs = (answer: "yes" | "no" | null) => staged([chip("idle", "ready", { viewable: true }), chip("talking", "unavailable", { viewable: true, why: "needs_yes", cue: "nod" }), chip("improving", "pending", { why: "not_started" })], { status: "done", stage: null, photo_subject: answer, character: { treatment: "photo_human", source: "landmarks", reason: "x" } });
  const recorded: Array<{ still_id: string; yes: boolean }> = [];
  const a = open(needs(null)); api.answerCompanionPhotoSubject = async (_id, body) => { recorded.push(body); return { photo_subject: body.yes ? "yes" : "no" }; };
  await a.view.findByText("Making it talk needs a yes: is this you, or someone who said yes? The picture still idles and nods.");
  expect(a.view.getAllByText("Is this you, or someone who said yes to this?")).toHaveLength(1);
  fireEvent.click(btn(a.view, "Yes")); await waitFor(() => expect(a.calls.start).toEqual([{ still_id: "v-1", restart: true, mode: "preview", treat_as: "photo_human" }]));
  expect(recorded).toEqual([{ still_id: "v-1", yes: true }]); cleanup();
  const b = open(needs(null)); api.answerCompanionPhotoSubject = async (_id, body) => { recorded.push(body); return { photo_subject: "no" }; };
  fireEvent.click(await waitFor(() => btn(b.view, "No"))); await waitFor(() => expect(recorded.at(-1)).toEqual({ still_id: "v-1", yes: false }));
  expect(b.calls.start).toEqual([]); expect((await b.view.findByTestId("pack-player")).getAttribute("data-state")).toBe("idle"); cleanup();
  const c = open(needs("yes")); await c.view.findByText("Making it talk needs a yes: is this you, or someone who said yes? The picture still idles and nods."); expect(btn(c.view, "Yes").getAttribute("aria-pressed")).toBe("true");
});

test("a chip that is not ready cannot be selected, and a ready one can", async () => {
  withManifest(MOUTHS);
  const { view } = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "pending"), chip("improving", "pending")], { status: "running" }));
  await view.findByText("Idle ready");
  expect(view.getByText("Idle ready").closest("[role=button]")).not.toBeNull(); expect(view.getByText("Talking: waiting").closest("[role=button]")).toBeNull();
});

test("Treat as corrects a wrong call: it starts the preview again with the override", async () => {
  withManifest(MOUTHS);
  const { view, calls } = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "ready", { viewable: true }), chip("improving", "pending")], { status: "done", stage: null }));
  fireEvent.click(await waitFor(() => btn(view, "Treat as a photo of a person")));
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: true, mode: "preview", treat_as: "photo_human" }]));
});

test("a job from a Home without chips still renders (empty {} reply) with no chips and no crash", async () => {
  withManifest({});
  const { view } = open(quick({ status: "done", stage: null, remaining_seconds: null, instant_installed: true, preview: installedPreview }));
  await view.findByTestId("pack-player"); expect(view.queryByTestId("pack-stage-chips")).toBeNull();
});

test("the job is read every 400 ms until the idle loop is installed, then slowly, and not at all when it is not running", () => {
  expect(packPollMs({ status: "running", mode: "preview", instant_installed: false, preview: null })).toBe(400);
  expect(packPollMs({ status: "running", mode: "full", instant_installed: false, preview: { installed: false } })).toBe(400);
  expect(packPollMs({ status: "running", mode: "preview", instant_installed: true, preview: { installed: true } })).toBe(1000);
  expect(packPollMs({ status: "running", mode: "full", instant_installed: true, preview: { installed: true } })).toBe(2000);
  expect(packPollMs({ status: "done", mode: "preview", instant_installed: true, preview: { installed: true } })).toBe(false);
  expect(packPollMs(null)).toBe(false);
});

// ---- mark by hand
const GUESS: CompanionPackFind = { status: "needs_marking", reason: "The mouth and eyes could not be found for certain. Mark them by hand to continue.", source: null, confidence: null, width: 400, height: 400, mouth: { x: 110, y: 250, w: 180, h: 24 }, eyes: { left: { x: 100, y: 90, w: 80, h: 80 }, right: { x: 220, y: 90, w: 80, h: 80 } } };
const marker = (view: View, name: RegExp) => view.getByLabelText(name) as HTMLElement;

test("a face the finder cannot place opens the marking screen with its reason and guess; nothing starts yet", async () => {
  const { view, calls } = open(null, READY, { find: async () => GUESS });
  fireEvent.click(await waitFor(() => btn(view, "Preview")));
  await view.findByText("Drag the boxes onto the mouth and the eyes");
  view.getByText(GUESS.reason!);
  expect(marker(view, /^Mouth box/)).toBeTruthy(); expect(marker(view, /^Left eye box/)).toBeTruthy(); expect(marker(view, /^Right eye box/)).toBeTruthy();
  expect(calls.find).toBe(1); expect(calls.start).toEqual([]);
});

test("Looks right, make it starts the preview with the marked mouth box and both eye outlines, as a drawn character", async () => {
  const { view, calls } = open(null, READY, { find: async () => GUESS });
  fireEvent.click(await waitFor(() => btn(view, "Preview")));
  await view.findByText("Drag the boxes onto the mouth and the eyes");
  fireEvent.keyDown(marker(view, /^Mouth box/), { key: "ArrowRight" });
  fireEvent.click(btn(view, "Looks right, make it"));
  await waitFor(() => expect(calls.start.length).toBe(1));
  const sent = calls.start[0] as { still_id: string; mode: string; shapes: string; treat_as: string; box: number[]; eyes: { left: number[][]; right: number[][] }; restart: boolean };
  expect(sent).toMatchObject({ still_id: "v-1", mode: "preview", shapes: "stylised", treat_as: "stylised", restart: true });
  expect(sent.box).toEqual([112, 250, 180, 24]);
  expect(sent.eyes.left.length).toBe(12); expect(sent.eyes.right.length).toBe(12);
  expect(Math.min(...sent.eyes.left.map((p) => p[0]!))).toBe(100); expect(Math.max(...sent.eyes.right.map((p) => p[0]!))).toBe(300);
});

test("No mouth sends no box and the no_mouth flag, with the eyes", async () => {
  const { view, calls } = open(null, READY, { find: async () => GUESS });
  fireEvent.click(await waitFor(() => btn(view, "Preview")));
  await view.findByText("Drag the boxes onto the mouth and the eyes");
  fireEvent.click(view.getByRole("checkbox", { name: "No mouth" }));
  expect(view.queryByLabelText(/^Mouth box/)).toBeNull();
  view.getByText("This character will speak with a gentle body pulse instead of a moving mouth.");
  fireEvent.click(btn(view, "Looks right, make it"));
  await waitFor(() => expect(calls.start.length).toBe(1));
  const sent = calls.start[0] as { box?: number[]; no_mouth: boolean; eyes: unknown };
  expect(sent.no_mouth).toBe(true); expect(sent.box).toBeUndefined(); expect(sent.eyes).toBeTruthy();
});

test("Skip makes the preview without marks: nothing is looked for again and the character speaks with the body pulse", async () => {
  const { view, calls } = open(null, READY, { find: async () => GUESS });
  fireEvent.click(await waitFor(() => btn(view, "Preview")));
  await view.findByText("Drag the boxes onto the mouth and the eyes");
  fireEvent.click(btn(view, "Skip"));
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: false, mode: "preview", shapes: "stylised", treat_as: "stylised", no_mouth: true }]));
  expect(calls.find).toBe(1);
});

test("a face the finder placed for certain starts the preview at once with those boxes (no second lookup)", async () => {
  const found: CompanionPackFind = { ...GUESS, status: "found", reason: null, source: "classical", confidence: 0.8 };
  const { view, calls } = open(null, READY, { find: async () => found });
  fireEvent.click(await waitFor(() => btn(view, "Preview")));
  await waitFor(() => expect(calls.start.length).toBe(1));
  expect(calls.start[0]).toMatchObject({ mode: "preview", shapes: "stylised", treat_as: "stylised", box: [110, 250, 180, 24] });
  expect(view.queryByText("Drag the boxes onto the mouth and the eyes")).toBeNull();
});

test("a photo of a person, or a lookup that fails, starts the preview the old way", async () => {
  const photo = open(null);
  fireEvent.click(await waitFor(() => btn(photo.view, "Preview")));
  await waitFor(() => expect(photo.calls.start).toEqual([{ still_id: "v-1", restart: false, mode: "preview" }]));
  cleanup();
  const broken = open(null, READY, { find: async () => { throw new Error("down"); } });
  fireEvent.click(await waitFor(() => btn(broken.view, "Preview")));
  await waitFor(() => expect(broken.calls.start).toEqual([{ still_id: "v-1", restart: false, mode: "preview" }]));
});

test("Adjust opens the marking screen from the boxes the job used, and Cancel closes it without starting anything", async () => {
  const done = job({ status: "done", stage: null, mode: "preview", instant_installed: true, shapes: "stylised", box: [110, 250, 180, 24], eyes: { left: [[100, 130], [140, 90], [180, 130], [140, 170]], right: [[220, 130], [260, 90], [300, 130], [260, 170]] }, preview: { pack_url_base: "/api/companions/hc-one/pack/", pack_json_url: "/api/companions/hc-one/pack/pack.json", installed: true } }, 1);
  const { view, calls } = open(done);
  fireEvent.click(await waitFor(() => btn(view, "Adjust the mouth and eyes")));
  await view.findByText("Drag the boxes onto the mouth and the eyes");
  expect(view.queryByText(GUESS.reason!)).toBeNull();
  fireEvent.click(btn(view, "Cancel"));
  await waitFor(() => expect(view.queryByText("Drag the boxes onto the mouth and the eyes")).toBeNull());
  expect(calls.start).toEqual([]);
});

test("an empty {} reply from the lookup starts the preview the old way and never crashes", async () => {
  const { view, calls } = open(null, READY, { find: async () => ({}) as never });
  fireEvent.click(await waitFor(() => btn(view, "Preview")));
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: false, mode: "preview" }]));
});

// ---------------------------------------------------------------- the photo question, the talking clip and the progress line

const photoJob = (answer: "yes" | "no" | null, status: "done" | "running" = "done") => staged([chip("idle", "ready", { viewable: true }), chip("talking", "unavailable", { viewable: true, why: "needs_yes", cue: "nod" }), chip("improving", "pending", { why: "not_started" })], { status, stage: null, photo_subject: answer, character: { treatment: "photo_human", source: "landmarks", reason: "x" } });
const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

test("the photo question sits directly under the preview (before the action buttons), is scrolled into view, and the chip no longer says not available yet", async () => {
  withManifest({ name: "photo" });
  const scrolled: Element[] = []; const realScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
  try {
    const { view } = open(photoJob(null));
    const player = await view.findByTestId("pack-player"), ask = await view.findByTestId("photo-subject-ask");
    expect(follows(player, ask)).toBe(true); expect(follows(ask, btn(view, "Make higher quality"))).toBe(true);
    expect(ask.previousElementSibling).toBe(player.closest("[data-testid=pack-preview-box]"));
    expect(scrolled).toContain(ask);
    expect(view.queryByText("Making it talk: not available yet")).toBeNull(); view.getByText("Making it talk: needs your yes");
  } finally { HTMLElement.prototype.scrollIntoView = realScroll; }
});

test("Yes records the answer once for the approved picture and makes it talk; nothing is recorded before a click", async () => {
  withManifest({ name: "photo" });
  const recorded: Array<{ still_id: string; yes: boolean }> = [];
  const { view, calls } = open(photoJob(null)); api.answerCompanionPhotoSubject = async (_id, body) => { recorded.push(body); return { photo_subject: "yes" }; };
  await view.findByTestId("photo-subject-ask"); expect(recorded).toEqual([]); expect(calls.start).toEqual([]);
  fireEvent.click(btn(view, "Yes"));
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: true, mode: "preview", treat_as: "photo_human" }]));
  expect(recorded).toEqual([{ still_id: "v-1", yes: true }]);
});

test("No reads You said no. with a Change answer button, starts no talking job, and Change answer asks again", async () => {
  withManifest({ name: "photo" });
  const recorded: Array<{ still_id: string; yes: boolean }> = [];
  const { view, calls } = open(photoJob(null)); api.answerCompanionPhotoSubject = async (_id, body) => { recorded.push(body); return { photo_subject: body.yes ? "yes" : "no" }; };
  fireEvent.click(await waitFor(() => btn(view, "No")));
  await view.findByText("You said no."); expect(calls.start).toEqual([]); expect(recorded).toEqual([{ still_id: "v-1", yes: false }]);
  expect(view.queryByText(/needs a yes/)).toBeNull(); expect(view.queryByRole("button", { name: "Yes" })).toBeNull();
  fireEvent.click(btn(view, "Change answer"));
  await view.findByText("Is this you, or someone who said yes to this?"); expect(recorded).toHaveLength(1); // re-asking records nothing until a click
  fireEvent.click(btn(view, "Yes"));
  await waitFor(() => expect(calls.start).toEqual([{ still_id: "v-1", restart: true, mode: "preview", treat_as: "photo_human" }]));
  expect(recorded.at(-1)).toEqual({ still_id: "v-1", yes: true });
});

test("the photo question is not shown for a drawn character", async () => {
  withManifest(MOUTHS);
  const { view } = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "ready", { viewable: true, cue: "mouth" }), chip("improving", "pending")], { status: "done", stage: null }));
  await view.findByTestId("pack-player"); expect(view.queryByTestId("photo-subject-ask")).toBeNull(); expect(view.queryByText("You said no.")).toBeNull();
});

const talkingPack = { name: "photo", states: { speak: [{ file: "clips/speak.mp4", encoding: "stacked-alpha-h264" }] } };
const talkingReady = (extra: Partial<CompanionPackJob> = {}) => staged([chip("idle", "ready", { viewable: true }), chip("talking", "ready", { viewable: true, cue: "nod" }), chip("improving", "pending", { why: "not_started" })], { status: "done", stage: null, character: { treatment: "photo_human", source: "landmarks", reason: "x" }, photo_subject: "yes", ...extra });

test("a talking-head pack offers Hear it when Talking is ready: no autoplay, and the clip plays with the line only after the click", async () => {
  withManifest(talkingPack); api.companion = async () => ({ voice_value: "voice-9" }) as never;
  const { spoken } = sampleCalls();
  const { view } = open(talkingReady());
  const hear = await waitFor(() => { const b = btn(view, "Hear it"); expect(b.disabled).toBe(false); return b; });
  expect(view.container.querySelector("video")).toBeNull(); expect(spoken).toEqual([]);
  fireEvent.click(hear);
  await waitFor(() => expect(view.container.querySelector("video")?.getAttribute("src")).toBe("/api/companions/hc-one/pack/clips/speak.mp4"));
  expect(spoken).toHaveLength(1); expect(spoken[0]!.voice).toBe("voice-9"); expect(spoken[0]!.line).toBe(TALKING_SAMPLE_LINE);
});

test("a photo of a person whose pack also carries a mouth set still plays the talking clip, not mouth shapes", async () => {
  withManifest({ ...talkingPack, mouth: { calm: { dir: "mouth/calm" } } }); api.companion = async () => ({ voice_value: "" }) as never;
  sampleCalls();
  const { view } = open(talkingReady());
  fireEvent.click(await waitFor(() => { const b = btn(view, "Hear it"); expect(b.disabled).toBe(false); return b; }));
  await waitFor(() => expect(view.container.querySelector("video")?.getAttribute("src")).toBe("/api/companions/hc-dana/pack/clips/speak.mp4".replace("hc-dana", "hc-one")));
  expect(view.getAllByText("Hear it")).toHaveLength(1);
});

test("Hear it for the talking clip is absent unless Talking is ready", async () => {
  withManifest(talkingPack);
  const working = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "working", { viewable: true, cue: "nod", progress: 20 }), chip("improving", "pending")], { status: "running", stage: "talking" }));
  await working.view.findByTestId("pack-player"); expect(working.view.queryByText("Hear it")).toBeNull(); cleanup();
  const needs = open(photoJob(null)); await needs.view.findByTestId("pack-player"); expect(needs.view.queryByText("Hear it")).toBeNull();
});

test("while Talking runs, the line says about how long it takes (40 s without a measured time)", async () => {
  withManifest({ name: "photo" });
  const { view } = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "working", { viewable: true, cue: "nod", progress: 10 }), chip("improving", "pending")], { status: "running", stage: "talking" }));
  await view.findByText("Making it talk, about 40 s");
});

const IMPROVE_LINE = "Choose Make higher quality to start this step. The idle loop and talking keep working meanwhile.";
test("PS-1: the Make higher quality line shows only when that button exists (not while a job runs)", async () => {
  withManifest(MOUTHS);
  const running = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "working", { viewable: true, progress: 10 }), chip("improving", "pending", { why: "not_started" })], { status: "running", stage: "talking" }));
  await running.view.findByTestId("pack-player"); expect(running.view.queryByText(IMPROVE_LINE)).toBeNull(); cleanup();
  const done = open(staged([chip("idle", "ready", { viewable: true }), chip("talking", "ready", { viewable: true }), chip("improving", "pending", { why: "not_started" })], { status: "done", stage: null }));
  await done.view.findByText(IMPROVE_LINE); btn(done.view, "Make higher quality");
});

test("PS-2: the press Hear it instruction shows only with a Hear it button", async () => {
  withManifest(talkingPack);
  const needs = open(photoJob(null)); await needs.view.findByTestId("pack-player");
  expect(needs.view.queryByText(/Press Hear it/)).toBeNull(); expect(needs.view.queryByText("Hear it")).toBeNull(); cleanup();
  api.companion = async () => ({ voice_value: "" }) as never; sampleCalls();
  const ready = open(talkingReady());
  await waitFor(() => expect(btn(ready.view, "Hear it").disabled).toBe(false)); ready.view.getByText(/Press Hear it/);
});

test("PS-3: pressing Hear it keeps the preview box and its height, so the page does not jump", async () => {
  withManifest(talkingPack); api.companion = async () => ({ voice_value: "" }) as never; sampleCalls();
  const heights = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return (this as HTMLElement).dataset.testid === "pack-preview-box" ? 312 : 0; } });
  try {
    const { view } = open(talkingReady());
    const hear = await waitFor(() => { const b = btn(view, "Hear it"); expect(b.disabled).toBe(false); return b; });
    const box = view.getByTestId("pack-preview-box"), top = document.scrollingElement?.scrollTop ?? 0;
    fireEvent.click(hear);
    await waitFor(() => expect(view.container.querySelector("video")).not.toBeNull());
    expect(view.getByTestId("pack-preview-box")).toBe(box); // same node, not re-mounted
    expect(box.style.minHeight).toBe("312px"); expect(document.scrollingElement?.scrollTop ?? 0).toBe(top);
  } finally { if (heights) Object.defineProperty(HTMLElement.prototype, "offsetHeight", heights); }
});
