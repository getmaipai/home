// COMP-11 acceptance: the recordings are ranked with a plain reason each, one long clip gets a span picker with a transcript
// the person can fix, and Make voice sends the chosen span and the corrected words to the existing clone route.
import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { householdVoicesApi, type HouseholdVoice } from "@/lib/householdVoicesApi";
import { voicePreviewPlayer } from "@/lib/voice/voicePreviewPlayer";
import { AddVoiceForm } from "@/apps/settings/AddVoiceForm";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const testI18n = setupI18n({ locale: "en", messages: { en: {} } });
const made: HouseholdVoice = { id: "voice-abc123", label: "Mum", creatorId: "p1", creatorName: "Taylor", bytes: 10, createdAt: "" };
afterEach(() => { cleanup(); mock.restore(); });
const file = (name: string) => new File(["x"], name, { type: "audio/wav" });

function open() {
  spyOn(voicePreviewPlayer, "start").mockResolvedValue(undefined as never);
  const make = spyOn(householdVoicesApi, "make").mockResolvedValue(made);
  const view = renderWithQueryClient(<I18nProvider i18n={testI18n}><AddVoiceForm canTune onBusyChange={() => {}} onCancel={() => {}} onMade={() => {}} /></I18nProvider>);
  fireEvent.change(view.getByLabelText("Name"), { target: { value: "Mum" } });
  return { view, make };
}

describe("voice sample picker (COMP-11)", () => {
  test("several recordings are listed best first, each with its reason", async () => {
    spyOn(householdVoicesApi, "rankSamples").mockResolvedValue({ best: "talk.wav", span: null, samples: [
      { name: "talk.wav", score: 1, reason: "Best: clear and 12 seconds", seconds: 12, duration: 12 },
      { name: "tiny.wav", score: 0.3, reason: "Too short: add a few more seconds.", seconds: 2, duration: 2 },
    ] });
    const { view } = open();
    fireEvent.change(view.getByLabelText("Recording"), { target: { files: [file("tiny.wav")] } });
    fireEvent.change(view.getByLabelText("Second recording (optional)"), { target: { files: [file("talk.wav")] } });
    await view.findByText("Best: clear and 12 seconds");
    const items = view.getAllByRole("listitem").map((item) => item.textContent ?? "");
    expect(items[0]).toContain("talk.wav");
    expect(items[1]).toContain("Too short");
  });

  test("one long clip: pick the span, fix the transcript, and the clone route gets both", async () => {
    spyOn(householdVoicesApi, "rankSamples").mockResolvedValue({ best: "long.wav", span: { start: 8, end: 20, seconds: 12 }, samples: [{ name: "long.wav", score: 0.7, reason: "Long: 40 seconds, so a stretch of 6 to 20 seconds will be used.", seconds: 40, duration: 40 }] });
    const spanText = spyOn(householdVoicesApi, "spanText").mockResolvedValue({ text: "helo there frend" });
    const { view, make } = open();
    const clip = file("long.wav");
    fireEvent.change(view.getByLabelText("Recording"), { target: { files: [clip] } });
    const start = (await view.findByLabelText("Start (seconds)")) as HTMLInputElement;
    const end = view.getByLabelText("End (seconds)") as HTMLInputElement;
    expect(start.value).toBe("8");
    expect(end.value).toBe("20");
    fireEvent.change(start, { target: { value: "10" } });
    fireEvent.change(end, { target: { value: "22" } });
    fireEvent.click(view.getByRole("button", { name: "Show the words" }));
    const words = (await view.findByLabelText("Words in this part")) as HTMLTextAreaElement;
    await waitFor(() => expect(words.value).toBe("helo there frend"));
    expect(spanText).toHaveBeenCalledWith({ clip, start: 10, end: 22 });
    fireEvent.change(words, { target: { value: "Hello there, friend." } });
    fireEvent.click(view.getByRole("button", { name: "Make voice" }));
    await waitFor(() => expect(make).toHaveBeenCalled());
    expect(make.mock.calls[0]![0]).toMatchObject({ name: "Mum", clip, spanStart: 10, spanEnd: 22, transcript: "Hello there, friend." });
  });

  test("a clip that is not long shows no span picker and sends no span", async () => {
    spyOn(householdVoicesApi, "rankSamples").mockResolvedValue({ best: "ok.wav", span: { start: 0, end: 12, seconds: 12 }, samples: [{ name: "ok.wav", score: 1, reason: "Best: clear and 12 seconds", seconds: 12, duration: 12 }] });
    const { view, make } = open();
    fireEvent.change(view.getByLabelText("Recording"), { target: { files: [file("ok.wav")] } });
    await waitFor(() => expect(householdVoicesApi.rankSamples).toHaveBeenCalled());
    expect(view.queryByLabelText("Start (seconds)")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Make voice" }));
    await waitFor(() => expect(make).toHaveBeenCalled());
    expect(make.mock.calls[0]![0].spanStart).toBeUndefined();
    expect(make.mock.calls[0]![0].transcript).toBeUndefined();
  });
});
