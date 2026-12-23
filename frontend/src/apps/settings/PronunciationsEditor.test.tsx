import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { afterEach, describe, expect, test, mock, spyOn } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { api, ApiError, type ResolvedSetting } from "@/lib/api";
import { PronunciationsEditor } from "@/apps/settings/PronunciationsEditor";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const testI18n = setupI18n({ locale: "en", messages: { en: {} } });
afterEach(() => { cleanup(); mock.restore(); });

const setting = (value: unknown): ResolvedSetting => ({ key: "voice.pronunciations", value, source: "user", label: "Pronunciations", level: "basic", secret: false } as ResolvedSetting);
function render(value: unknown = []) {
  spyOn(api, "settingsValues").mockResolvedValue([setting(value)]);
  return renderWithQueryClient(<I18nProvider i18n={testI18n}><PronunciationsEditor /></I18nProvider>);
}
const type = (view: ReturnType<typeof render>, label: string, text: string) => fireEvent.change(view.getByLabelText(label), { target: { value: text } });

describe("PronunciationsEditor", () => {
  test("shows saved fixes and an empty hint", async () => {
    const view = render([{ word: "Nguyen", say_as: "win" }]);
    await view.findByText("Nguyen");
    expect(view.getByText("win")).toBeTruthy();
    cleanup();
    const empty = render([]);
    await empty.findByText(/No fixes yet/);
  });

  test("adds a word and saves the whole list to the household setting", async () => {
    const save = spyOn(api, "setSetting").mockImplementation(async (_s, _k, value) => setting(value));
    const view = render([{ word: "Siobhan", say_as: "shi-vawn" }]);
    await view.findByText("Siobhan");
    type(view, "Word", "Nguyen"); type(view, "Say it as", "win");
    fireEvent.click(view.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("household", "voice.pronunciations", [{ word: "Siobhan", say_as: "shi-vawn" }, { word: "Nguyen", say_as: "win" }]));
    await view.findByText("Nguyen");
  });

  test("removes a word", async () => {
    const save = spyOn(api, "setSetting").mockImplementation(async (_s, _k, value) => setting(value));
    const view = render([{ word: "Nguyen", say_as: "win" }, { word: "Siobhan", say_as: "shi-vawn" }]);
    await view.findByText("Nguyen");
    fireEvent.click(view.getByRole("button", { name: "Remove Nguyen" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("household", "voice.pronunciations", [{ word: "Siobhan", say_as: "shi-vawn" }]));
    await waitFor(() => expect(view.queryByText("Nguyen")).toBeNull());
  });

  test("Hear it asks the speak route to say the replacement", async () => {
    const speak = spyOn(api, "streamSpeech").mockRejectedValue(new Error("no audio in a test"));
    const view = render([{ word: "Nguyen", say_as: "win" }]);
    await view.findByText("Nguyen");
    fireEvent.click(view.getByRole("button", { name: "Hear Nguyen" }));
    await waitFor(() => expect(speak).toHaveBeenCalled());
    expect(speak.mock.calls[0]?.[0]).toBe("win");
    await view.findByText("Could not play this voice.");
  });

  test("a refused save shows the plain message and keeps what was typed", async () => {
    spyOn(api, "setSetting").mockRejectedValue(new ApiError("Home keeps at most 200 pronunciations. Remove one before adding another.", 400));
    const view = render([]);
    await view.findByText(/No fixes yet/);
    type(view, "Word", "Nguyen"); type(view, "Say it as", "win");
    fireEvent.click(view.getByRole("button", { name: "Add" }));
    await view.findByText(/at most 200 pronunciations/);
    expect((view.getByLabelText("Word") as HTMLInputElement).value).toBe("Nguyen");
  });

  test("a blank word or a repeat is refused before anything is sent", async () => {
    const save = spyOn(api, "setSetting").mockImplementation(async (_s, _k, value) => setting(value));
    const view = render([{ word: "Nguyen", say_as: "win" }]);
    await view.findByText("Nguyen");
    type(view, "Say it as", "x");
    fireEvent.click(view.getByRole("button", { name: "Add" }));
    await view.findByText("Type the word and how to say it.");
    type(view, "Word", "nguyen");
    fireEvent.click(view.getByRole("button", { name: "Add" }));
    await view.findByText(/already in the list/);
    expect(save).not.toHaveBeenCalled();
  });
});
