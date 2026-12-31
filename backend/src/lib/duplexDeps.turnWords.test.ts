// Rule 6a's turn record exception: words only for an adult's robot, never for a child or teen.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import * as speakerNow from "@/lib/perception/speakerNow";
import { __resetTurnTraceForTests, beginTurnTrace, timelineFile } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import * as stack from "@/lib/stackEngine";
import { LEARN_AT_HOME_KEY } from "@/lib/perception/meetVoice";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import type { PersonRow } from "@/types";

const DEVICE = "device-turn-words";
const owner = { id: "person-marlow", role: "owner", displayName: "Marlow" } as PersonRow;
const teen = { id: "person-quill", role: "teen", displayName: "Quill" } as PersonRow;
const robot = (controls: "adult" | "child") => { setValue(owner, `device:${DEVICE}`, "robot.controls", controls); };

async function hear(actor: PersonRow, line = "what time is it") {
  const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never, DEVICE);
  const id = beginTurnTrace();
  await deps.safetyFirstGate!({ text: line, clip: new Float32Array(16000), traceId: id });
  deps.trace!.reply!(id!, "It is three.");
  return { deps, id: id!, text: existsSync(timelineFile()) ? readFileSync(timelineFile(), "utf8") : "" };
}

const now = new Date().toISOString();
const person = (id: string, displayName: string, role: string) => db.insert(people).values({ id, displayName, role, avatarSeed: id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
person("person-marlow", "Marlow", "owner");
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: "person-marlow", offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();

const spies: Array<{ mockRestore(): void }> = [];
const voiceService = (embedding: number[] | null) => spies.push(spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => ({ data: { embedding } }) } as never));
beforeEach(() => { __resetTurnTraceForTests(); setHouseholdSettingValue(TURN_TRACE_KEY, true); voiceService([1, 0, 0]); });
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); setHouseholdSettingValue(TURN_TRACE_KEY, false); __resetTurnTraceForTests(); });

describe("words in a robot turn", () => {
  test("an adult on an adult robot: heard and said back are kept", async () => {
    robot("adult");
    const { deps, id, text } = await hear(owner);
    expect(text).toContain('Heard: "what time is it"');
    expect(text).toContain('Said back: "It is three."');
    expect(deps.trace!.keepWords!(id)).toBe(true);
  });

  test("a child-controls robot keeps no words", async () => {
    robot("child");
    const { deps, id, text } = await hear(owner);
    expect(text).not.toContain("what time");
    expect(text).not.toContain("It is three");
    expect(deps.trace!.keepWords!(id)).toBe(false);
  });

  test("a teen's robot keeps no words", async () => {
    robot("adult");
    expect((await hear(teen)).text).not.toContain("what time");
  });

  test("a child Home met keeps no words, on a naming line too", async () => {
    robot("adult");
    person("person-pippa", "Pippa", "child");
    setHouseholdSettingValue(LEARN_AT_HOME_KEY, true);
    spies.push(spyOn(speakerNow, "metSpeakerFor").mockReturnValue({ id: "person-pippa", name: "Pippa" }));
    for (const line of ["what time is it", "my name is Pippa"]) {
      __resetTurnTraceForTests();
      const { deps, id, text } = await hear(owner, line);
      expect(text).not.toContain(line);
      expect(text).not.toContain("It is three");
      expect(deps.trace!.keepWords!(id)).toBe(false);
    }
    setHouseholdSettingValue(LEARN_AT_HOME_KEY, false);
  });

  test("a speaker check that fails keeps no words", async () => {
    robot("adult");
    spies.splice(0).forEach((s) => s.mockRestore());
    voiceService(null);
    const { text } = await hear(owner);
    expect(text).not.toContain("what time");
    expect(text).not.toContain("It is three");
  });

  test("a line with no words says why, naming no one", async () => {
    robot("child");
    expect((await hear(owner)).text).toContain("words off controls");
    __resetTurnTraceForTests();
    robot("adult");
    spies.splice(0).forEach((s) => s.mockRestore());
    voiceService(null);
    const { text } = await hear(owner);
    expect(text).toContain("words off no voice id");
    expect(text).not.toContain("what time");
    expect(text).not.toContain("Marlow");
  });
});
