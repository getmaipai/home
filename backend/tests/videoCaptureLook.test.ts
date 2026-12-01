import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { newConversationTurnId } from "@/lib/id";
import { logTurn, resolveOrCreateConversation } from "@/lib/conversationHistory";
import { getVideoJobFor } from "@/lib/videos/jobs";
import { runEditVideo } from "@/lib/videos/editTool";
import { runGenerateVideo } from "@/lib/videos/tool";
import { __setAgeCheckRunnerForTests } from "@/lib/pictures/ageCheck";
import { __setKeyframesForTests } from "@/lib/pictures/keyframes";
import { __setVideoStatusForTests, readyVideoStatusForTests } from "@/lib/videos/ready";
import { __resetVideoAdapterCacheForTests } from "@/lib/videos/adapters";
import { captureLookFor, captureLookCall } from "@/lib/films/captureLook";
import { captureLookOps, CAPTURE_LOOK_PRESETS } from "@/lib/videos/editPlan";
import { resetDb } from "./reset-db";
import { installFakeVideoStack, testJpeg, type FakeVideoStack } from "./videoFixture";
import { installFakeEditStack, type FakeEditStack } from "./videoEditStackFixture";
import { until } from "./pictureFixture";
import type { PersonRow } from "@/types";
import type { TurnState } from "@/lib/turnMachine/contract";

let video: FakeVideoStack;
let stack: FakeEditStack;
beforeEach(() => {
  resetDb(); __resetVideoAdapterCacheForTests(); video = installFakeVideoStack(); video.ltx25 = "ready";
  __setVideoStatusForTests(readyVideoStatusForTests({ ltx25: "ready" }));
  __setAgeCheckRunnerForTests(async (images) => images.map(() => ({ ok: true as const, verdict: { adult: false } as never })));
  __setKeyframesForTests(async () => [testJpeg(), testJpeg(), testJpeg()]); stack = installFakeEditStack();
});
afterEach(() => { stack.restore(); video.restore(); __setVideoStatusForTests(undefined); __setKeyframesForTests(null); });

function person(): PersonRow {
  const now = new Date().toISOString(); const id = "person-capturelook";
  db.insert(people).values({ id, displayName: "Owner", role: "owner", avatarSeed: "owner", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
}
function state(actor: PersonRow): TurnState {
  const conv = resolveOrCreateConversation(actor, "chat", undefined, { temporary: false }); if (!conv.ok) throw new Error("no conversation");
  const turnId = newConversationTurnId();
  logTurn(actor, "chat", "make a video", { reply: { text: "On its way." }, source: "plugin", plugin_id: "generate_video", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conv.value.id, turn_id: turnId });
  return { actor, surface: "chat", turnId, conversationId: conv.value.id, temporary: false, planBasis: { surfaceClass: "written" }, context: [], utterance: "make a video", persona: null, crisis: false } as unknown as TurnState;
}
async function clip(actor: PersonRow) {
  const chat = state(actor); const made = await runGenerateVideo({ state: chat, args: { prompt: "A paper boat floats down a rainy street" }, callId: "make", spoken: false });
  const id = (made.result?.data as { videoJobId?: string } | undefined)?.videoJobId; if (!id) throw new Error("no generated video");
  await until(() => getVideoJobFor(actor, id)?.state === "done"); return { job: getVideoJobFor(actor, id)!, chat: state(actor) };
}
async function finish(actor: PersonRow, result: Awaited<ReturnType<typeof runEditVideo>>) {
  const id = (result.result?.data as { videoJobId?: string } | undefined)?.videoJobId; expect(id).toBeTruthy();  await until(() => ["done", "failed", "cancelled"].includes(getVideoJobFor(actor, id!)?.state ?? "")); return getVideoJobFor(actor, id!)!;
}

describe("capture look: the type decides the device finish", () => {
  test("six presets, an op builder that passes label and clock", () => {
    expect([...CAPTURE_LOOK_PRESETS]).toEqual(["phone", "security_cam", "camcorder_tape", "broadcast", "cinema_film", "drawn_on_twos"]);
    expect(captureLookOps("security_cam", { label: "FRONT DOOR", clockStartS: 1_700_000_000 })).toEqual([{ op: "capture_look", preset: "security_cam", label: "FRONT DOOR", clock_start_s: 1_700_000_000 }]);
    expect(captureLookOps("phone")).toEqual([{ op: "capture_look", preset: "phone" }]);
  });
  test("each film type maps to its device; types without one get none", () => {
    expect(captureLookFor("phone-capture")?.preset).toBe("phone");
    expect(captureLookFor("doorbell-camera")).toEqual({ preset: "security_cam", label: "FRONT DOOR" });
    expect(captureLookFor("tv-commercial")?.preset).toBe("broadcast");
    expect(captureLookFor("drama")?.preset).toBe("cinema_film");
    expect(captureLookFor("tv-cartoon")?.preset).toBe("drawn_on_twos");
    for (const id of ["talking-head", "short-form-social", "nature-film", "unknown", undefined]) expect(captureLookFor(id as string | undefined)).toBeNull();
  });
  test("the call is a separate edit of the clean join with the device, no brand text, no disclosure mark", () => {
    const call = captureLookCall({ preset: "doorbell-camera" } as never, "job-1", 1_700_000_000);
    expect(call).toEqual({ change: "capture_look", clip: "job-1", capture: "security_cam", capture_label: "FRONT DOOR", capture_clock_s: 1_700_000_000 });
    expect(captureLookCall({ preset: "talking-head" } as never, "job-1", 1)).toBeNull();
    expect(JSON.stringify(call)).not.toMatch(/ring|nest|ai|generated|fake/i);
  });
});

describe("edit_video capture_look", () => {
  test("sends the op to the Stack and refuses an unknown device", async () => {
    const actor = person(); const made = await clip(actor);
    const result = await runEditVideo({ state: made.chat, args: { clip: "latest", change: "capture_look", capture: "security_cam", capture_label: "Front door", capture_clock_s: 1_700_000_000 }, callId: "finish", spoken: false });
    expect((await finish(actor, result)).state).toBe("done");
    expect(stack.jobs[0]!.input.ops).toEqual([{ op: "capture_look", preset: "security_cam", label: "Front door", clock_start_s: 1_700_000_000 }]);
    const bad = await runEditVideo({ state: made.chat, args: { clip: "latest", change: "capture_look", capture: "vhs" }, callId: "bad", spoken: false });
    expect((bad.result?.data as { videoJobId?: string } | undefined)?.videoJobId).toBeUndefined();
    const none = await runEditVideo({ state: made.chat, args: { clip: "latest", change: "capture_look" }, callId: "none", spoken: false });
    expect((none.result?.data as { videoJobId?: string } | undefined)?.videoJobId).toBeUndefined();
  });
});
