import { expect, test } from "bun:test";
import { BACKCHANNEL_SOUNDS } from "../../shared/backchannels";
import { initialState, step, type State } from "@/lib/duplexPolicy";

/** How much pressure a second of talk-over with these words builds up. */
function pressureFor(words: string[]): number {
  let state: State = initialState();
  for (let i = 1; i <= 10; i++) [state] = step(state, { t: i / 10, voiced: true, levelDb: -30, boundary: false, stop: false, words });
  return state.pressure;
}

test("every listening sound leaves the reply alone in the talk-over policy (plan P13)", () => {
  for (const sound of BACKCHANNEL_SOUNDS) expect([sound, pressureFor(sound.split(" "))]).toEqual([sound, 0]);
  expect(pressureFor(["stop", "that"])).toBeGreaterThan(0);
});
