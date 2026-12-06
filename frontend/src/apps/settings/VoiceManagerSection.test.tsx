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
  spyOn(api, "voiceLibrary").mockResolvedValue({ voices: [], attribution: "" });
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

describe("Add voice box: Download tab", () => {
  const voices = [
    { id: "vctk/p225_023_enhanced.wav", name: "Southern England woman", detail: "Woman, England, 20s", gender: "woman", language: "en", languageName: "English", country: "GB", countryName: "England", quality: "best", sizeMb: null, attribution: "VCTK", licence: "CC BY 4.0", sampleUrl: "/api/voice/library/sample?path=a" },
    { id: "vctk/p226_023_enhanced.wav", name: "Surrey man", detail: "Man, England, 20s", gender: "man", language: "en", languageName: "English", country: "GB", countryName: "England", quality: "best", sizeMb: null, attribution: "VCTK", licence: "CC BY 4.0", sampleUrl: "/api/voice/library/sample?path=b" },
    { id: "vctk/p234_023.wav", name: "Scottish woman", detail: "Woman, Scotland, 20s", gender: "woman", language: "en", languageName: "English", country: "GB-SCT", countryName: "Scotland", quality: "good", sizeMb: null, attribution: "VCTK", licence: "CC BY 4.0", sampleUrl: "/api/voice/library/sample?path=c" },
  ] as const;
  function open() {
    spyOn(api, "stackVoices").mockResolvedValue({ voices: [builtIn] });
    spyOn(householdVoicesApi, "list").mockResolvedValue({ voices: [] });
    spyOn(api, "settingsValues").mockResolvedValue([setting("default")]);
    spyOn(api, "voiceLibrary").mockResolvedValue({ voices: voices as never, attribution: "Voice Cloning Toolkit, CC BY 4.0." });
    return renderWithQueryClient(<I18nProvider i18n={testI18n}><VoiceManagerSection /></I18nProvider>);
  }

  test("three tabs with Download first, plain names, search narrows, Clear resets", async () => {
    const view = open();
    fireEvent.click(await view.findByRole("button", { name: "+ Add voice" }));
    const dialog = await view.findByRole("dialog");
    expect(within(dialog).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Download", "Clone", "Inspired"]);
    await within(dialog).findByText("Surrey man");
    expect(dialog.textContent).not.toMatch(/\.wav|p225/);
    fireEvent.change(within(dialog).getByLabelText("Search voices"), { target: { value: "scot" } });
    expect(within(dialog).queryByText("Surrey man")).toBeNull();
    within(dialog).getByText("Scottish woman");
    fireEvent.change(within(dialog).getByLabelText("Search voices"), { target: { value: "zzz" } });
    within(dialog).getByText("No voices match. Clear a filter or try another word.");
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Clear" })[0]!);
    await within(dialog).findByText("Surrey man");
  });

  test("Add sends the voice id to the select endpoint and the card shows Added", async () => {
    const select = spyOn(api, "selectCatalogVoice").mockResolvedValue(undefined as never);
    const view = open();
    fireEvent.click(await view.findByRole("button", { name: "+ Add voice" }));
    const dialog = await view.findByRole("dialog");
    await within(dialog).findByText("Surrey man");
    const card = within(dialog).getByText("Surrey man").closest("li")!;
    fireEvent.click(within(card).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(select).toHaveBeenCalledWith("vctk/p226_023_enhanced.wav"));
    await within(card).findByRole("button", { name: "Added" });
  });
});
