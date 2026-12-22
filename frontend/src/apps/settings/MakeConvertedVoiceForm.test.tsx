import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { householdVoicesApi, type HouseholdVoice, type PreparedVoiceClips, type VoiceTrainingStatus } from "@/lib/householdVoicesApi";
import { voicePreviewPlayer } from "@/lib/voice/voicePreviewPlayer";
import { MakeConvertedVoiceForm } from "@/apps/settings/MakeConvertedVoiceForm";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const testI18n = setupI18n({ locale: "en", messages: { en: {} } });
const prepared: PreparedVoiceClips = { dataset: "ds-1", pieces: 12, reference_seconds: 20, reference_text: "Hello.", clean_seconds: 150, needed_seconds: 600, more_seconds: 450, enough: false, isolated: true, skipped: 0 };
const done: VoiceTrainingStatus = { job: "job-1", state: "done", phase: "done", stage_label: null, progress: 100, error: null, code: null, result: { epochs: 100, checkpoints: [{ epoch: 100 }], bytes: 10 } };
const made: HouseholdVoice = { id: "voice-1", label: "Pat", creatorId: "p1", creatorName: "Taylor", bytes: 10, createdAt: "", hasConversion: true };
afterEach(() => { cleanup(); mock.restore(); });

function setup() {
  const onMade = mock(() => {}); const onCancel = mock(() => {});
  const prepare = spyOn(householdVoicesApi, "prepareClips").mockResolvedValue(prepared);
  const start = spyOn(householdVoicesApi, "startTraining").mockResolvedValue(done);
  const finish = spyOn(householdVoicesApi, "finishConverted").mockResolvedValue(made);
  const play = spyOn(voicePreviewPlayer, "start").mockResolvedValue(undefined as never);
  const view = renderWithQueryClient(<I18nProvider i18n={testI18n}><MakeConvertedVoiceForm onBusyChange={() => {}} onCancel={onCancel} onMade={onMade} /></I18nProvider>);
  fireEvent.change(view.getByLabelText("Name"), { target: { value: "Pat" } });
  fireEvent.change(view.getByLabelText("Recordings"), { target: { files: [new File(["x"], "a.mp3", { type: "audio/mpeg" })] } });
  return { view, prepare, start, finish, play, onMade, onCancel };
}

describe("MakeConvertedVoiceForm (MAKE-VOICE-01)", () => {
  test("it says how much clean speech was found and how much more is needed", async () => {
    const { view, prepare } = setup();
    fireEvent.click(view.getByRole("button", { name: "Prepare recordings" }));
    await view.findByText("Found 2.5 minutes of clean speech.");
    expect(prepare).toHaveBeenCalledWith({ clips: expect.any(Array), isolateVoice: true });
    view.getByText(/Send about 7\.5 more minutes/);
  });
  test("training, saving and keeping a voice runs in order and the voice speaks a sentence before it is kept", async () => {
    const { view, start, finish, play, onMade } = setup();
    fireEvent.click(view.getByRole("button", { name: "Prepare recordings" }));
    fireEvent.click(await view.findByRole("button", { name: "Train voice" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith("ds-1"));
    fireEvent.click(await view.findByRole("button", { name: "Save voice" }));
    await waitFor(() => expect(finish).toHaveBeenCalledWith({ job: "job-1", dataset: "ds-1", label: "Pat" }));
    await view.findByRole("button", { name: "Keep voice" });
    expect(play).toHaveBeenCalledWith("voice-1");
    fireEvent.click(view.getByRole("button", { name: "Keep voice" }));
    expect(onMade).toHaveBeenCalledWith("Pat");
  });
  test("a failed training says why and offers to train again", async () => {
    const { view, start } = setup();
    start.mockResolvedValue({ ...done, state: "failed", progress: 40, error: "The train step failed: out of memory", code: "failed", result: null });
    fireEvent.click(view.getByRole("button", { name: "Prepare recordings" }));
    fireEvent.click(await view.findByRole("button", { name: "Train voice" }));
    await view.findByText("The train step failed: out of memory");
    view.getByRole("button", { name: "Train again" });
  });
});
