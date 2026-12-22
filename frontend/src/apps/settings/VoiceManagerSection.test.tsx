import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { afterEach, describe, expect, test, mock, spyOn } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { api, ApiError, type ResolvedSetting, type StackVoice } from "@/lib/api";
import { householdVoicesApi, type HouseholdVoice } from "@/lib/householdVoicesApi";
import { voicePreviewPlayer } from "@/lib/voice/voicePreviewPlayer";
import { VoiceManagerSection } from "@/apps/settings/VoiceManagerSection";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const testI18n = setupI18n({ locale: "en", messages: { en: {} } });

afterEach(() => { cleanup(); mock.restore(); });

const stackVoice = (id: string, more: Partial<StackVoice> = {}): StackVoice => ({ id, name: id, description: "unknown", language: "en", country: "US", gender: "female", source: "preset", engine: "chatterbox-turbo", onDisk: true, licence: null, revision: "r", ...more });
const made = (id: string, more: Partial<HouseholdVoice> = {}): HouseholdVoice => ({ id, label: id, creatorId: "p", creatorName: "Sage", bytes: 10, createdAt: "", ...more });
const setting = (value: unknown): ResolvedSetting => ({ key: "tts.home_voice", value, source: "user", label: "Home's default voice", level: "basic", secret: false } as ResolvedSetting);

function render(voices: StackVoice[], household: HouseholdVoice[] = [], home: unknown = "default") {
  spyOn(api, "stackVoices").mockResolvedValue({ voices });
  spyOn(householdVoicesApi, "list").mockResolvedValue({ voices: household });
  spyOn(api, "settingsValues").mockResolvedValue([setting(home)]);
  spyOn(api, "voiceLibrary").mockResolvedValue({ entries: [], sources: [] });
  return renderWithQueryClient(<I18nProvider i18n={testI18n}><VoiceManagerSection /></I18nProvider>);
}
const builtIn = stackVoice("chatterbox-turbo-voice-default", { name: "Chatterbox default", gender: "unknown" });
const cutey = stackVoice("voice-cutey1234", { name: "Cutey", source: "cloned", gender: "unknown" });

function openCloneTab(dialog: HTMLElement) { const tab = within(dialog).getByRole("tab", { name: "Clone" }); fireEvent.mouseDown(tab); fireEvent.click(tab); }

describe("VoiceManagerSection", () => {
  test("lists each voice with its source, gender and language, and never calls a voice 'Default voice'", async () => {
    const view = render([builtIn, cutey, stackVoice("vera", { name: "Vera", gender: "female" })], [made("voice-cutey1234", { label: "Cutey", temperature: 1.05, pitchSemitones: -1 })]);
    await view.findByText("Cutey");
    expect(view.getByText("Built-in voice")).toBeTruthy();
    expect(view.getByText("Vera")).toBeTruthy();
    expect(view.getAllByText("Custom").length).toBeGreaterThan(0);
    expect(view.getAllByText("Built in").length).toBeGreaterThan(0);
    expect(view.getAllByText("Female").length).toBeGreaterThan(0);
    expect(view.getAllByText("English").length).toBeGreaterThan(0);
    view.getByText("Made by Sage · Liveliness 1.05 · Pitch -1");
    expect(view.queryByText("Default voice")).toBeNull();
  });

  test("hides the conversion control when no Stack voice can convert", async () => {
    const view = render([builtIn, stackVoice("voice-cutey1234", { name: "Cutey", source: "cloned" })], [made("voice-cutey1234")]);
    await view.findByText("Cutey");
    fireEvent.click(within(view.getByText("Cutey").closest("li")!).getByRole("button", { name: "Edit" }));
    expect(view.queryByLabelText("Voice model file")).toBeNull();
  });

  test("shows the conversion control only for a supporting Stack voice or an existing conversion", async () => {
    const view = render([{ ...builtIn, converts: true }, stackVoice("voice-cutey1234", { name: "Cutey", source: "cloned" })], [made("voice-cutey1234")]);
    await view.findByText("Cutey");
    fireEvent.click(within(view.getByText("Cutey").closest("li")!).getByRole("button", { name: "Edit" }));
    expect(await view.findByLabelText("Voice model file")).toBeTruthy();
  });

  test("the voice that is Home's default carries a badge and no Set as default button; the others offer it", async () => {
    const view = render([builtIn, cutey], [made("voice-cutey1234", { label: "Cutey" })], "voice-cutey1234");
    await view.findByText("Cutey");
    expect(view.getAllByText("Home's default")).toHaveLength(1);
    const cuteyRow = view.getByText("Cutey").closest("li")!;
    expect(within(cuteyRow).queryByRole("button", { name: "Set as default" })).toBeNull();
    const builtInRow = view.getByText("Built-in voice").closest("li")!;
    expect(within(builtInRow).getByRole("button", { name: "Set as default" })).toBeTruthy();
  });

  test("Set as default saves the household setting, and the engine's own voice is saved as 'default'", async () => {
    const view = render([builtIn, cutey], [made("voice-cutey1234", { label: "Cutey" })], "voice-cutey1234");
    const save = spyOn(api, "setSetting").mockImplementation(async (_scope: string, _key: string, value: unknown) => setting(value) as never);
    await view.findByText("Cutey");
    fireEvent.click(within(view.getByText("Built-in voice").closest("li")!).getByRole("button", { name: "Set as default" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("household", "tts.home_voice", "default"));
    await view.findByText("Built-in voice is now Home's default voice.");
  });

  test("only a custom voice can be deleted, after a confirmation", async () => {
    const view = render([builtIn, cutey], [made("voice-cutey1234", { label: "Cutey" })]);
    const remove = spyOn(householdVoicesApi, "remove").mockResolvedValue({ success: true });
    await view.findByText("Cutey");
    expect(within(view.getByText("Built-in voice").closest("li")!).queryByRole("button", { name: "Delete" })).toBeNull();
    fireEvent.click(within(view.getByText("Cutey").closest("li")!).getByRole("button", { name: "Delete" }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(await view.findByRole("button", { name: "Delete voice" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("voice-cutey1234"));
  });

  test("a custom voice can be renamed; a built-in voice has no Rename", async () => {
    const view = render([builtIn, cutey], [made("voice-cutey1234", { label: "Cutey" })]);
    const rename = spyOn(householdVoicesApi, "rename").mockResolvedValue(made("voice-cutey1234", { label: "Bee-Mo" }));
    await view.findByText("Cutey");
    expect(within(view.getByText("Built-in voice").closest("li")!).queryByRole("button", { name: "Rename" })).toBeNull();
    fireEvent.click(within(view.getByText("Cutey").closest("li")!).getByRole("button", { name: "Rename" }));
    const dialog = await view.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Voice name"), { target: { value: "Bee-Mo" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(rename).toHaveBeenCalledWith("voice-cutey1234", "Bee-Mo"));
    await view.findByText("The voice is now called Bee-Mo.");
  });

  test("Test plays the shared preview player", async () => {
    const start = spyOn(voicePreviewPlayer, "start").mockResolvedValue(undefined as never);
    const view = render([builtIn]);
    fireEvent.click(await view.findByRole("button", { name: "Test" }));
    expect(start).toHaveBeenCalledWith("chatterbox-turbo-voice-default");
  });

  test("Add voice opens a dialog: Make voice needs a name and a recording, then sends the numbers as numbers", async () => {
    // The proof preview that starts after a made voice builds an AudioContext, which the test DOM does not have.
    spyOn(voicePreviewPlayer, "start").mockResolvedValue(undefined);
    const make = spyOn(householdVoicesApi, "make").mockResolvedValue(made("voice-new", { label: "Fresh" }));
    const view = render([builtIn]);
    fireEvent.click(await view.findByRole("button", { name: "+ Add voice" }));
    const dialog = await view.findByRole("dialog");
    openCloneTab(dialog);
    const button = within(dialog).getByRole("button", { name: "Make voice" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Fresh" } });
    const clip = new File(["audio"], "clip.wav", { type: "audio/wav" });
    fireEvent.change(within(dialog).getByLabelText("Recording"), { target: { files: [clip] } });
    expect(button.disabled).toBe(false);
    fireEvent.change(within(dialog).getByLabelText("Liveliness (optional)"), { target: { value: "1.05" } });
    fireEvent.change(within(dialog).getByLabelText("Pitch (optional)"), { target: { value: "-1" } });
    fireEvent.submit(document.getElementById("add-voice-form")!);
    // The payload now also carries the cleaning options (VOICE-ISOLATE-01, VOICE-CLEAN-01, VOICE-ECHO-01): noise removal starts on, isolating and echo removal start off; the numbers still go as numbers.
    await waitFor(() => expect(make).toHaveBeenCalledWith(expect.objectContaining({ name: "Fresh", clip, temperature: 1.05, pitchSemitones: -1, isolateVoice: false, reduceNoise: true, reduceEcho: false })));
    // A made voice now shows a proof step first (Keep voice or Remove it); keeping it closes the dialog and posts the notice.
    fireEvent.click(await within(document.body).findByRole("button", { name: "Keep voice" }));
    await view.findByText("Fresh is ready. Test it here, then pick it for a person or a robot.");
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  });

  test("a refused recording shows the reason inside the dialog and keeps what was typed", async () => {
    spyOn(householdVoicesApi, "make").mockRejectedValue(new ApiError("The reference recording must be 6 to 30 seconds long; this one is 4.0 seconds.", 400));
    const view = render([builtIn]);
    fireEvent.click(await view.findByRole("button", { name: "+ Add voice" }));
    const dialog = await view.findByRole("dialog");
    openCloneTab(dialog);
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Keep me" } });
    fireEvent.change(within(dialog).getByLabelText("Recording"), { target: { files: [new File(["a"], "c.wav", { type: "audio/wav" })] } });
    fireEvent.submit(document.getElementById("add-voice-form")!);
    expect((await within(dialog).findByRole("alert")).textContent).toContain("6 to 30 seconds");
    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("Keep me");
  });

  test("an Inspired voice is labelled Inspired voice with its level, never clone", async () => {
    const view = render([builtIn, cutey], [made("voice-cutey1234", { label: "Cutey", creatorName: "Poppy", kind: "inspired", inspiredLevel: "very_different" })]);
    await view.findByText(/Inspired voice \(Very different\) · Made by Poppy/);
    expect(document.body.textContent).not.toMatch(/clone/i);
  });

  test("the dialog states the responsibility sentence without a consent checkbox (the only checkboxes are the three sound-cleaning options)", async () => {
    const view = render([builtIn]);
    fireEvent.click(await view.findByRole("button", { name: "+ Add voice" }));
    const dialog = await view.findByRole("dialog");
    openCloneTab(dialog);
    within(dialog).getByText("You are responsible for having the right to use this voice.");
    // VOICE-ISOLATE-01, VOICE-CLEAN-01 and VOICE-ECHO-01 added three cleaning options to the Clone form. They are not a rights confirmation: the sentence above stays the only statement.
    const names = within(dialog).queryAllByRole("checkbox").map((box) => box.closest("label")?.textContent ?? "");
    expect(names).toEqual(["Isolate the voice (remove music and other sounds)", "Remove background noise", "Remove echo and room sound (uses the echo remover model)"]);
    expect(names.join(" ")).not.toMatch(/right|permission|consent|agree|allowed/i);
  });

  test("a parent or admin sees a minor's voice with who made it, can test it and can delete it (AUDIO-PARITY-01 V4)", async () => {
    const view = render([builtIn, cutey], [made("voice-cutey1234", { label: "Cutey", creatorName: "Poppy" })]);
    await view.findByText("Cutey");
    view.getByText("Made by Poppy");
    expect(view.getAllByRole("button", { name: "Test" }).length).toBeGreaterThan(1);
    expect(view.getAllByRole("button", { name: "Delete" })).toHaveLength(1);
  });
});

// VOICES-10 contract: the browser renders any voice source from the entry shape alone. These rows come from two made-up sources
// ("fake-corpus" and "other-corpus", neither known to the code) and must list, filter, play, add and credit the same way.
describe("Add voice box: Download tab", () => {
  const entry = (id: string, more: Record<string, unknown> = {}) => ({
    id, name: id, gender: "woman", language: "en", language_name: "English", country: "GB", country_name: "United Kingdom", accent: { label: "British", verified: true }, tone_tags: [], recommended: false,
    source: { id: id.split("/")[0], corpus: "Fake corpus of readers", speaker_id: "spk-" + id.split("/")[1] }, licence: "CC0-1.0", attribution: "Fake corpus credit line.", clip: { media_type: "audio/flac", url: `/api/voice/library/sample?path=${id}` }, render: { kind: "clip" }, ...more,
  });
  const entries = [
    entry("fake-corpus/a", { name: "Calm, warm - UK woman", detail: "Woman, United Kingdom", tone_tags: ["calm", "warm"] }),
    entry("fake-corpus/b", { name: "Bright - US man", detail: "Man, United States", gender: "man", country: "US", country_name: "United States", accent: { label: "American", verified: true }, tone_tags: ["bright"] }),
    entry("other-corpus/c", { name: "Deep - man", detail: "Man, accent unverified", gender: "man", country: null, country_name: null, accent: { label: "Other", verified: false }, tone_tags: ["deep", "warm"], source: { id: "other-corpus", corpus: "Another collection", speaker_id: null }, attribution: "Another credit line." }),
    entry("fake-corpus/d", { name: "Clear - UK man", detail: "Man, United Kingdom", gender: "man", tone_tags: ["clear"], recommended: true }),
  ];
  const sources = [{ id: "fake-corpus", corpus: "Fake corpus of readers", licence: "CC0-1.0", attribution: "Fake corpus credit line.", count: 3 }, { id: "other-corpus", corpus: "Another collection", licence: "CC0-1.0", attribution: "Another credit line.", count: 1 }];
  function open() {
    spyOn(api, "stackVoices").mockResolvedValue({ voices: [builtIn] });
    spyOn(householdVoicesApi, "list").mockResolvedValue({ voices: [] });
    spyOn(api, "settingsValues").mockResolvedValue([setting("default")]);
    spyOn(api, "voiceLibrary").mockResolvedValue({ entries: entries as never, sources });
    return renderWithQueryClient(<I18nProvider i18n={testI18n}><VoiceManagerSection /></I18nProvider>);
  }
  async function dialogOf(view: ReturnType<typeof open>) {
    fireEvent.click(await view.findByRole("button", { name: "+ Add voice" }));
    const dialog = await view.findByRole("dialog");
    await within(dialog).findByText("Bright - US man");
    return dialog;
  }

  test("three tabs with Download first, plain names, search narrows, Clear all resets", async () => {
    const view = open();
    const dialog = await dialogOf(view);
    expect(within(dialog).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Download", "Clone", "Inspired", "Trained"]);
    expect(dialog.textContent).not.toMatch(/\.flac|\.wav|spk-/);
    fireEvent.change(within(dialog).getByLabelText("Search voices"), { target: { value: "united states" } });
    expect(within(dialog).queryByText("Calm, warm - UK woman")).toBeNull();
    within(dialog).getByText("Bright - US man");
    fireEvent.change(within(dialog).getByLabelText("Search voices"), { target: { value: "zzz" } });
    within(dialog).getByText("No voices match. Clear the search or a filter and try again.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear all" }));
    await within(dialog).findByText("Bright - US man");
  });

  test("a recommended voice leads in its own row and is not listed a second time, whatever its source", async () => {
    const view = open();
    const dialog = await dialogOf(view);
    const row = within(dialog).getByRole("region", { name: "Recommended" });
    expect(within(row).getAllByRole("listitem").map((li) => li.querySelector("[data-voice-name]")?.textContent)).toEqual(["British man"]);
    expect(within(dialog).queryByText("Clear - UK man")).toBeNull();
  });

  test("an accent the source could not confirm waits behind a toggle, and the voice stays once it is on", async () => {
    const view = open();
    const dialog = await dialogOf(view);
    expect(within(dialog).queryByText("Deep - man")).toBeNull();
    fireEvent.click(within(dialog).getByRole("switch", { name: "Show voices with an accent we could not confirm (1)" }));
    await within(dialog).findByText("Deep - man");
  });

  test("About this voice shows the collection, speaker id, licence and credit; the footer credits each source", async () => {
    const view = open();
    const dialog = await dialogOf(view);
    const card = within(dialog).getByText("Calm, warm - UK woman").closest("li")!;
    expect(within(dialog).queryByText("spk-a")).toBeNull();
    const more = within(card).getByRole("button", { name: "More for Calm, warm - UK woman" });
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false }); fireEvent.click(more);
    fireEvent.click(await view.findByRole("menuitem", { name: "About this voice" }));
    const drawer = await view.findByRole("dialog", { name: "Calm, warm - UK woman" });
    within(drawer).getByText("Fake corpus of readers");
    within(drawer).getByText("spk-a");
    within(drawer).getByText("CC0-1.0");
    expect(within(dialog).getAllByText("Fake corpus credit line.").length).toBeGreaterThan(0);
    within(dialog).getByText("Another credit line.");
  });

  test("Play streams the entry's own clip address", async () => {
    const start = spyOn(voicePreviewPlayer, "start").mockImplementation(async () => {});
    const view = open();
    const dialog = await dialogOf(view);
    fireEvent.click(within(dialog).getByRole("button", { name: "Play Bright - US man" }));
    expect(start).toHaveBeenCalledWith("/api/voice/library/sample?path=fake-corpus/b");
  });

  test("Use sends the voice id to the select endpoint and the card shows In use", async () => {
    const select = spyOn(api, "selectCatalogVoice").mockResolvedValue({ key: "tts.voice_id", value: "voice-made1" } as never);
    const view = open();
    const dialog = await dialogOf(view);
    const card = within(dialog).getByText("Bright - US man").closest("li")!;
    const more = within(card).getByRole("button", { name: "More for Bright - US man" });
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false }); fireEvent.click(more);
    fireEvent.click(await view.findByRole("menuitem", { name: "Use this voice" }));
    await waitFor(() => expect(select).toHaveBeenCalledWith("fake-corpus/b"));
    await within(card).findByText("In use");
  });
});
