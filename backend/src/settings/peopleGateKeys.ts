import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

/** HP1 (docs/design/reachy-experience/people-and-sources-design.md in getmaipai/reachy-mini): one switch per robot. Off by default.
 *  When on, a robot turn must carry source evidence that a live face sits in the direction of the voice (lib/peopleGate.ts). */
export const DEVICE_PEOPLE_GATE_KEY = "device.people_gate";
export const PEOPLE_GATE_SETTINGS_KEYS = [
  SettingsKey.parse({ key: DEVICE_PEOPLE_GATE_KEY, scope: "device", selector: "boolean", default: false, label: "Answer only people it can see", help: "The robot answers a voice only when a face is in the direction the voice comes from. A television or a speaker out of view gets no answer.", level: "advanced", lives_in: "device.people_gate", honoured_by: ["home"] }),
];
