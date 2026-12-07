import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { afterEach, describe, expect, test, mock, spyOn } from "bun:test";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { api } from "@/lib/api";
import { householdVoicesApi } from "@/lib/householdVoicesApi";
import { voicePreviewPlayer, type VoicePreviewState } from "@/lib/voice/voicePreviewPlayer";
import { VoiceLibraryBrowser } from "@/apps/settings/VoiceLibraryBrowser";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

// VOICE-BROWSER-02: the Download tab of Add voice, redesigned. Rows come from made-up sources ("fake-corpus") the code has never heard of.
const testI18n = setupI18n({ locale: "en", messages: { en: {} } });
afterEach(() => { cleanup(); mock.restore(); });

const entry = (id: string, more: Record<string, unknown> = {}) => ({
  id, name: id, gender: "woman", language: "en", language_name: "English", country: "US", country_name: "United States", accent: { label: "American", verified: true }, tone_tags: ["calm", "warm"], recommended: false,
  source: { id: "fake-corpus", corpus: "Fake corpus of readers", speaker_id: "spk-" + id.split("/")[1] }, licence: "CC0-1.0", attribution: "Fake corpus credit line.",
  clip: { media_type: "audio/flac", url: `/api/voice/library/sample?path=${id}`, duration_seconds: 8 }, render: { kind: "clip" }, ...more,
});
const GB = { country: "GB", country_name: "United Kingdom", accent: { label: "British", verified: true } };
const UNKNOWN = { country: null, country_name: null, accent: { label: "Other", verified: false } };
const recommended = [
  entry("fake-corpus/rec-gm", { name: "Deep - UK man 9", gender: "man", ...GB, recommended: true, tone_tags: ["deep"] }),
  entry("fake-corpus/rec-um", { name: "Calm - US man 9", gender: "man", recommended: true, tone_tags: ["calm"] }),
  entry("fake-corpus/rec-gw", { name: "Warm - UK woman 9", gender: "woman", ...GB, recommended: true, tone_tags: ["warm"] }),
  entry("fake-corpus/rec-uw", { name: "Bright - US woman 9", gender: "woman", recommended: true, tone_tags: ["bright", "lively"] }),
];
const usWomen = Array.from({ length: 14 }, (_, i) => entry(`fake-corpus/uw${i}`, { name: `Warm - US woman ${i}` }));
const gbMen = Array.from({ length: 4 }, (_, i) => entry(`fake-corpus/gm${i}`, { name: `Clear - UK man ${i}`, gender: "man", ...GB, tone_tags: ["clear"] }));
const unverified = Array.from({ length: 3 }, (_, i) => entry(`fake-corpus/un${i}`, { name: `Deep - man ${i}`, gender: "man", ...UNKNOWN, tone_tags: ["deep"] }));
const sources = [{ id: "fake-corpus", corpus: "Fake corpus of readers", licence: "CC0-1.0", attribution: "Fake corpus credit line.", count: 25 }];

function open(entries: unknown[] = [...recommended, ...usWomen, ...gbMen, ...unverified]) {
  spyOn(api, "voiceLibrary").mockResolvedValue({ entries: entries as never, sources });
  const notices: string[] = [];
  const view = renderWithQueryClient(<I18nProvider i18n={testI18n}><VoiceLibraryBrowser onNotice={(line) => notices.push(line)} /></I18nProvider>);
  return { view, notices };
}
function openMenu(button: HTMLElement) { fireEvent.pointerDown(button, { button: 0, ctrlKey: false }); fireEvent.click(button); }

describe("VoiceLibraryBrowser", () => {
  test("leads with four large recommended cards: US woman, US man, British woman, British man, each with Play and Use", async () => {
    const { view } = open();
    const row = await view.findByRole("region", { name: "Recommended" });
    const cards = within(row).getAllByRole("listitem");
    expect(cards.map((c) => c.querySelector("[data-voice-name]")?.textContent)).toEqual(["US woman", "US man", "British woman", "British man"]);
    for (const card of cards) { within(card).getByRole("button", { name: /^Play / }); within(card).getByRole("button", { name: /^Use / }); }
    within(cards[0]!).getByText("A bright and lively voice.");
    // the recommended voices are not listed a second time below
    expect(view.queryByText("Bright - US woman 9")).toBeNull();
  });

  test("shows 12 voices first, grouped by accent, and Show more adds 12 more until none are left", async () => {
    const { view } = open();
    const grid = await view.findByRole("region", { name: "All voices" });
    expect(within(grid).getAllByRole("listitem")).toHaveLength(12);
    within(grid).getByRole("heading", { name: /American \(US\)/ });
    expect(within(grid).queryByRole("heading", { name: /British \(UK\)/ })).toBeNull();
    fireEvent.click(within(grid).getByRole("button", { name: "Show more (6 left)" }));
    expect(within(grid).getAllByRole("listitem")).toHaveLength(18);
    within(grid).getByRole("heading", { name: /British \(UK\)/ });
    expect(within(grid).queryByRole("button", { name: /Show more/ })).toBeNull();
  });

  test("a card shows its name and at most two tags, with Play and a menu, and never a file id or speaker id", async () => {
    const { view } = open();
    const grid = await view.findByRole("region", { name: "All voices" });
    const card = within(grid).getByText("Warm - US woman 0").closest("li")!;
    within(card).getByText("Calm");
    within(card).getByText("Warm");
    within(card).getByRole("button", { name: "Play Warm - US woman 0" });
    within(card).getByRole("button", { name: "More for Warm - US woman 0" });
    expect(grid.textContent).not.toMatch(/\.flac|spk-/);
  });

  test("voices with an unverified accent stay hidden until the toggle is on, and the toggle counts them", async () => {
    const { view } = open();
    const grid = await view.findByRole("region", { name: "All voices" });
    expect(view.queryByText("Deep - man 0")).toBeNull();
    const toggle = view.getByRole("switch", { name: "Show voices with an accent we could not confirm (3)" });
    fireEvent.click(toggle);
    fireEvent.click(await within(grid).findByRole("button", { name: /Show more/ }));
    await within(grid).findByText("Deep - man 0");
    within(grid).getByRole("heading", { name: "Accent not stated" });
  });

  test("Gender, Accent and Tone are three chips that open menus; a choice becomes a removable chip", async () => {
    const { view } = open();
    await view.findByRole("region", { name: "All voices" });
    for (const name of ["Gender", "Accent", "Tone"]) view.getByRole("button", { name });
    expect(view.queryByRole("menu")).toBeNull();
    openMenu(view.getByRole("button", { name: "Gender" }));
    fireEvent.click(await view.findByRole("menuitemradio", { name: "Man" }));
    const active = await view.findByRole("group", { name: "Filters in use" });
    within(active).getByText("Man");
    const grid = view.getByRole("region", { name: "All voices" });
    expect(within(grid).queryByText("Warm - US woman 0")).toBeNull();
    within(grid).getByText("Clear - UK man 0");
    // the Recommended row steps aside while a filter is on
    expect(view.queryByRole("region", { name: "Recommended" })).toBeNull();
    fireEvent.click(within(active).getByRole("button", { name: "Remove Man" }));
    await view.findByRole("region", { name: "Recommended" });
    expect(view.queryByRole("group", { name: "Filters in use" })).toBeNull();
  });

  test("one search box narrows by name, tone or accent, and an empty result says what to do", async () => {
    const { view } = open();
    const grid = await view.findByRole("region", { name: "All voices" });
    fireEvent.change(view.getByRole("searchbox", { name: "Search voices" }), { target: { value: "british" } });
    await waitFor(() => expect(within(grid).queryByText("Warm - US woman 0")).toBeNull());
    within(grid).getByText("Clear - UK man 0");
    fireEvent.change(view.getByRole("searchbox", { name: "Search voices" }), { target: { value: "zzz" } });
    await view.findByText("No voices match. Clear the search or a filter and try again.");
    fireEvent.click(view.getByRole("button", { name: "Clear all" }));
    await view.findByRole("region", { name: "Recommended" });
  });

  test("one tap plays, the playing card is marked with a progress line, and the same tap stops it", async () => {
    let listener: (state: VoicePreviewState) => void = () => {};
    const start = spyOn(voicePreviewPlayer, "start").mockImplementation(async () => {});
    const stop = spyOn(voicePreviewPlayer, "stop").mockImplementation(() => {});
    spyOn(voicePreviewPlayer, "subscribe").mockImplementation((next) => { listener = next; next({ voiceId: null, busy: false, error: null }); return () => true; });
    const { view } = open();
    const grid = await view.findByRole("region", { name: "All voices" });
    const card = within(grid).getByText("Warm - US woman 0").closest("li")!;
    expect(within(card).queryByRole("progressbar")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Play Warm - US woman 0" }));
    expect(start).toHaveBeenCalledWith("/api/voice/library/sample?path=fake-corpus/uw0");
    act(() => listener({ voiceId: "/api/voice/library/sample?path=fake-corpus/uw0", busy: false, error: null, startedAt: Date.now() }));
    within(card).getByRole("progressbar", { name: "Playing Warm - US woman 0" });
    expect(card.getAttribute("aria-current")).toBe("true");
    fireEvent.click(within(card).getByRole("button", { name: "Stop Warm - US woman 0" }));
    expect(stop).toHaveBeenCalled();
    expect(start).toHaveBeenCalledTimes(1);
  });

  test("Use makes it the person's voice, says so, and marks the card In use", async () => {
    const select = spyOn(api, "selectCatalogVoice").mockResolvedValue({ key: "tts.voice_id", value: "voice-made1" } as never);
    const { view, notices } = open();
    const row = await view.findByRole("region", { name: "Recommended" });
    fireEvent.click(within(row).getByRole("button", { name: "Use US man" }));
    await waitFor(() => expect(select).toHaveBeenCalledWith("fake-corpus/rec-um"));
    await within(row).findByText("In use");
    expect(notices[0]).toBe("Calm - US man 9 is now your voice. You can change it any time.");
  });

  test("temperature and pitch are not on the page; a used voice's menu opens them in a drawer and Save sends the numbers", async () => {
    spyOn(api, "selectCatalogVoice").mockResolvedValue({ key: "tts.voice_id", value: "voice-made1" } as never);
    const update = spyOn(householdVoicesApi, "update").mockResolvedValue({} as never);
    const { view } = open();
    const grid = await view.findByRole("region", { name: "All voices" });
    expect(view.queryByText(/Liveliness|Pitch/)).toBeNull();
    const card = within(grid).getByText("Warm - US woman 0").closest("li")!;
    openMenu(within(card).getByRole("button", { name: "More for Warm - US woman 0" }));
    expect(view.queryByRole("menuitem", { name: "Fine-tune" })).toBeNull();
    fireEvent.click(await view.findByRole("menuitem", { name: "Use this voice" }));
    await within(card).findByText("In use");
    openMenu(within(card).getByRole("button", { name: "More for Warm - US woman 0" }));
    fireEvent.click(await view.findByRole("menuitem", { name: "Fine-tune" }));
    const drawer = await view.findByRole("dialog", { name: "Warm - US woman 0" });
    fireEvent.change(within(drawer).getByRole("spinbutton", { name: "Liveliness" }), { target: { value: "1.2" } });
    fireEvent.change(within(drawer).getByRole("spinbutton", { name: "Pitch" }), { target: { value: "-1.5" } });
    fireEvent.click(within(drawer).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("voice-made1", { temperature: 1.2, pitchSemitones: -1.5 }));
  });

  test("About this voice shows the collection, speaker, licence and credit only inside the drawer", async () => {
    const { view } = open();
    const grid = await view.findByRole("region", { name: "All voices" });
    const card = within(grid).getByText("Warm - US woman 0").closest("li")!;
    expect(view.queryByText("spk-uw0")).toBeNull();
    openMenu(within(card).getByRole("button", { name: "More for Warm - US woman 0" }));
    fireEvent.click(await view.findByRole("menuitem", { name: "About this voice" }));
    const drawer = await view.findByRole("dialog", { name: "Warm - US woman 0" });
    within(drawer).getByText("Fake corpus of readers");
    within(drawer).getByText("spk-uw0");
    within(drawer).getByText("CC0-1.0");
    expect(within(drawer).queryByRole("spinbutton", { name: "Liveliness" })).toBeNull();
  });

  test("loading, empty and error each say what is happening and what to do", async () => {
    spyOn(api, "voiceLibrary").mockImplementation(() => new Promise(() => {}));
    const loading = renderWithQueryClient(<I18nProvider i18n={testI18n}><VoiceLibraryBrowser onNotice={() => {}} /></I18nProvider>);
    await loading.findByRole("status", { name: "Loading voices" });
    cleanup(); mock.restore();
    open([]);
    await within(document.body).findByText("No voices to browse yet. Install the Voice library from Apps, or make a voice from a recording on the Clone tab.");
    cleanup(); mock.restore();
    spyOn(api, "voiceLibrary").mockRejectedValue(new Error("down"));
    const failed = renderWithQueryClient(<I18nProvider i18n={testI18n}><VoiceLibraryBrowser onNotice={() => {}} /></I18nProvider>);
    await failed.findByText("Could not load voices. Try again.");
    failed.getByRole("button", { name: "Try again" });
  });
});
