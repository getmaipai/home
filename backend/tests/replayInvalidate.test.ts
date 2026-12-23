// REPLAY-CACHE-01 safety: a finished turn replays as it was sent (context block included) for the engine prompt cache, but a forgotten or
// changed memory, or a role, age band or gate change, must not survive in that replay. Each case: turn 1, the change, turn 2; turn 2's
// request must carry turn 1 as the person's raw words only. The control case proves the replay is on when nothing changed.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { owner } from "./support/testAuth";
import { withEngine } from "./turnMachine/modeHarness";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { remember, forget } from "@/lib/memory";
import { invalidatePass, invalidatePassForSetting } from "@/lib/filter/passCache";

beforeEach(() => resetDb());
const BLOCK = "Context for this turn";

async function twoTurns(change: (actor: Awaited<ReturnType<typeof owner>>["row"]) => void): Promise<string> {
  const { row: actor } = await owner();
  const conv = resolveOrCreateConversation(actor, "chat");
  if (!conv.ok) throw new Error(conv.error);
  let second = "";
  await withEngine(() => "ok", async (seen) => {
    remember(actor, { text: "Sage likes the color teal", scope: "person", person: actor.id, source: "manual" } as never);
    expect((await runTurnNext(actor, "chat", "what color do I like", { conversationId: conv.value.id })).ok).toBe(true);
    change(actor);
    expect((await runTurnNext(actor, "chat", "and my favorite food", { conversationId: conv.value.id })).ok).toBe(true);
    second = JSON.stringify(seen[seen.length - 1]!.messages);
  });
  return second;
}

describe("replayed context blocks", () => {
  test("control: with no change, turn 1 replays with its context block", async () => {
    expect(await twoTurns(() => {})).toContain(BLOCK + " (background data first; the person's words follow):\\n\\n");
  });
  test("forgetting memories drops the replayed block", async () => {
    const second = await twoTurns((actor) => { forget(actor, actor.id); });
    expect(second.split(BLOCK).length - 1).toBe(1); // only the new turn's own block
    expect(second).not.toContain("teal");
  });
  test("a role, age band or control change drops the replayed block", async () => {
    const second = await twoTurns((actor) => invalidatePass(actor.id));
    expect(second.split(BLOCK).length - 1).toBe(1);
  });
  test("a household gate setting change drops the replayed block", async () => {
    const second = await twoTurns(() => invalidatePassForSetting("household", "access.age"));
    expect(second.split(BLOCK).length - 1).toBe(1);
  });
});
