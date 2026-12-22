import { afterEach, describe, expect, test, mock, spyOn } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api, type RobotCompanionInfo, type StackVoice } from "@/lib/api";
import { RobotCompanionChoices } from "@/apps/settings/RobotCompanionChoices";
import { companionVoiceKey } from "@/lib/companionVoice";

afterEach(() => { cleanup(); mock.restore(); });

const voice = (id: string, name: string): StackVoice => ({ id, name, description: "unknown", language: "en", country: "US", gender: "female", source: "cloned", engine: "chatterbox-turbo", onDisk: true, licence: null, revision: "r" });
const info = (more: Partial<RobotCompanionInfo> = {}): RobotCompanionInfo => ({
  controls: "child", companion_id: "rivet", home_location_set: true,
  companions: [{ id: "rivet", name: "Rivet", type: "child", audience: "all" }, { id: "lively-adult", name: "Nova", type: "child", audience: "all" }],
  speaking: { voice_id: "default", source: "home" }, ...more,
});

describe("RobotCompanionChoices", () => {
  test("says which voice the robot speaks in and where it comes from", async () => {
    spyOn(api, "stackVoices").mockResolvedValue({ voices: [voice("voice-bee1234", "Bee-Mo")] });
    spyOn(api, "robotCompanion").mockResolvedValue(info({ speaking: { voice_id: "voice-bee1234", source: "companion", companion_name: "Rivet" } }));
    const view = render(<MemoryRouter><RobotCompanionChoices deviceId="d1" /></MemoryRouter>);
    await view.findByText("Speaking in Bee Mo, from the companion Rivet.");
  });

  test("the plain home-default case, and an explicit companion is labeled for who may use it", async () => {
    spyOn(api, "stackVoices").mockResolvedValue({ voices: [] });
    spyOn(api, "robotCompanion").mockResolvedValue(info({ controls: "adult", companions: [{ id: "rivet", name: "Rivet", type: "child", audience: "all" }, { id: "edgy", name: "Edge", type: "adult", audience: "adult" }] }));
    const view = render(<MemoryRouter><RobotCompanionChoices deviceId="d1" /></MemoryRouter>);
    await view.findByText("Speaking in Home's default voice.");
    expect(view.getAllByText(/Adult answers/).length).toBeGreaterThan(0);
  });
});

describe("RobotCompanionPicker", () => {
  const people = (): RobotCompanionInfo => info({
    controls: "adult", companion_id: "hc-link-bmo-aaaaaa",
    companions: [
      { id: "rivet", name: "Rivet", type: "child", audience: "all", kind: "synth" },
      { id: "hc-link-bmo-aaaaaa", name: "BMO", type: "child", audience: "all", kind: "person", person_id: "person-jesse1", person: "Jesse" },
      { id: "hc-link-tessa-bbbbbb", name: "Tessa", type: "child", audience: "all", kind: "person", person_id: "person-pippa1", person: "Pippa" },
    ],
  });
  test("shows the chosen person's companion as Person: Companion", async () => {
    spyOn(api, "stackVoices").mockResolvedValue({ voices: [] });
    spyOn(api, "robotCompanion").mockResolvedValue(people());
    const view = render(<MemoryRouter><RobotCompanionChoices deviceId="d1" /></MemoryRouter>);
    await view.findByText(/Speaking in/);
    expect((view.getByLabelText("Companion") as HTMLInputElement).value).toBe("Jesse: BMO");
  });
  test("lists synths and each person's companions in groups, and search finds a person", async () => {
    spyOn(api, "stackVoices").mockResolvedValue({ voices: [] });
    spyOn(api, "robotCompanion").mockResolvedValue(people());
    const view = render(<MemoryRouter><RobotCompanionChoices deviceId="d1" /></MemoryRouter>);
    await view.findByText(/Speaking in/);
    const input = view.getByLabelText("Companion") as HTMLInputElement;
    input.focus(); fireEvent.keyDown(input, { key: "ArrowDown" }); fireEvent.change(input, { target: { value: "" } });
    await view.findByText("All synths");
    expect(view.getAllByText("Jesse").length).toBeGreaterThan(0);
    expect(view.getAllByText("Pippa").length).toBeGreaterThan(0);
    fireEvent.change(input, { target: { value: "pippa" } });
    await view.findByText("Pippa: Tessa");
    expect(view.queryByText("Rivet")).toBeNull();
  });
});

describe("companionVoiceKey", () => {
  test("names the setting the way the hub does", () => {
    expect(companionVoiceKey("lively-child")).toBe("companion.voice.lively_child");
    expect(companionVoiceKey("rivet")).toBe("companion.voice.rivet");
  });
});
