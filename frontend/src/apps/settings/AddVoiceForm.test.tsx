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

function setup(onMade = mock(() => {}), onCancel = mock(() => {})) {
  spyOn(householdVoicesApi, "make").mockResolvedValue(made);
  const start = spyOn(voicePreviewPlayer, "start").mockResolvedValue(undefined as never);
  const remove = spyOn(householdVoicesApi, "remove").mockResolvedValue({ success: true });
  const view = renderWithQueryClient(<I18nProvider i18n={testI18n}><AddVoiceForm canTune onBusyChange={() => {}} onCancel={onCancel} onMade={onMade} /></I18nProvider>);
  fireEvent.change(view.getByLabelText("Name"), { target: { value: "Mum" } });
  fireEvent.change(view.getByLabelText("Recording"), { target: { files: [new File(["x"], "clip.wav", { type: "audio/wav" })] } });
  fireEvent.click(view.getByRole("button", { name: "Make voice" }));
  return { view, start, remove, onMade, onCancel };
}

describe("AddVoiceForm proof render (VOICES-04c)", () => {
  test("after the voice is made it speaks a sample and waits for Keep or Remove before closing", async () => {
    const { view, start, onMade } = setup();
    await view.findByRole("button", { name: "Keep voice" });
    expect(start).toHaveBeenCalledWith("voice-abc123");
    expect(onMade).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("button", { name: "Keep voice" }));
    expect(onMade).toHaveBeenCalledWith("Mum");
  });
  test("Remove voice deletes the new voice and closes without announcing it", async () => {
    const { view, remove, onMade, onCancel } = setup();
    fireEvent.click(await view.findByRole("button", { name: "Remove voice" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("voice-abc123"));
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
    expect(onMade).not.toHaveBeenCalled();
  });
});
