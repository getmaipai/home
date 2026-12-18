// PERCEPT-60: the duplex session of a robot listens to the same frames for sounds that are not speech (a bark, a doorbell, glass breaking).
// The sounds are household context under the ambient switches (device.ambient and house.ambient.enabled), never stored with a name (rule A1).
// A sound of an event or notice tier is also reported so the robot can glance toward it; an ambient one (a television, running water) never is.
import type { PersonRow } from "@/types";
import { getDeviceSettingValue, getHouseholdSettingValue } from "@/lib/settings";
import { createHearState, decideSoundEvent, type HearEvent } from "@/lib/hear";
import { classifyWindow } from "@/lib/hearStack";
import { attachHearSampler } from "@/lib/hearSampler";
import { notifySoundEvent } from "@/lib/hearNotify";
import { ambientAllowedFor, DEVICE_AMBIENT_KEY, HOUSE_AMBIENT_ENABLED_KEY } from "@/settings/ambientKeys";

const SAMPLE_RATE = 16000;

export function makeAmbientListener(input: { deviceId: string; person: PersonRow; classify?: typeof classifyWindow }) {
  const listeners: Array<(event: { class: string }) => void> = [];
  let state = createHearState();
  const sampler = attachHearSampler({
    deviceId: input.deviceId, person: input.person, deviceKind: "robot", sampleRate: SAMPLE_RATE,
    isAllowed: (person) => ambientAllowedFor(input.deviceId, person, {
      householdEnabled: getHouseholdSettingValue(HOUSE_AMBIENT_ENABLED_KEY),
      deviceMode: getDeviceSettingValue(input.deviceId, DEVICE_AMBIENT_KEY), deviceKind: "robot",
    }),
    classify: input.classify ?? classifyWindow,
    decide: (events, now, id) => { const result = decideSoundEvent(events, state, now, id); state = result.state; return result.event; },
    notify: async (event: HearEvent, id: string) => {
      await notifySoundEvent(event, id);
      if (event.tier !== "A") for (const callback of listeners) callback({ class: event.class });
    },
  });
  if (!sampler) return undefined;
  return {
    push(pcm: Int16Array) {
      const frame = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) frame[i] = (pcm[i] ?? 0) / 32768;
      sampler.pushPcm(frame);
    },
    onSound(callback: (event: { class: string }) => void) { listeners.push(callback); },
    close() { sampler.close(); listeners.length = 0; },
  };
}
