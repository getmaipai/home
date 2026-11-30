// WRITE-PROMPT-CHAT-01: where `write_prompt` is offered and who may call it (the same gates as the make tools; a forged call is refused).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { resetDb } from "./reset-db";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import { __resetToolGateLatchForTests, budgetWithTurnToolGates } from "@/lib/turnMachine/toolGates";
import { resolveTurnBudgetBase } from "@/lib/turnMachine/budget";
import { __setVideoStatusForTests, readyVideoStatusForTests } from "@/lib/videos/ready";
import { WRITE_PROMPT_TOOL_ID } from "@/lib/media/writePromptTool";
import type { PersonRow } from "@/types";
import type { TurnState } from "@/lib/turnMachine/contract";

function person(role: string): PersonRow {
  const now = new Date().toISOString(); const id = `wp-${role}`;
  db.insert(people).values({ id, displayName: role, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
}
const state = (actor: PersonRow, extra: object = {}) => ({ actor, surface: "chat", planBasis: { surfaceClass: "written" }, plan: { surfaceClass: "written" }, context: [], crisis: false, temporary: false, utterance: "make a video", ...extra } as unknown as TurnState);
beforeEach(() => { resetDb(); __resetToolGateLatchForTests(); __setVideoStatusForTests(readyVideoStatusForTests({ ltx25: "ready" })); });
afterEach(() => __setVideoStatusForTests(undefined));

describe("write_prompt offer and policy", () => {
  const base = (actor: PersonRow) => ({ budget: resolveTurnBudgetBase(undefined, "adult"), actor, band: "adult" as const, surface: "chat" as const, surfaceClass: "written" as const, spoken: false, temporary: false, bare: false, ephemeral: false, text: "make a video of a dog" });
  test("offered with the video tool to an adult on their written screen, and not on a spoken or bare turn", async () => {
    const actor = person("owner");
    expect((await budgetWithTurnToolGates(base(actor) as never)).budget.tools_offered).toContain(WRITE_PROMPT_TOOL_ID);
    expect((await budgetWithTurnToolGates({ ...base(actor), spoken: true, surfaceClass: "spoken" as const } as never)).budget.tools_offered).not.toContain(WRITE_PROMPT_TOOL_ID);
    expect((await budgetWithTurnToolGates({ ...base(actor), bare: true } as never)).budget.tools_offered).not.toContain(WRITE_PROMPT_TOOL_ID);
  });
  test("a turn that offers no make tool offers no writer (video off)", async () => {
    __setVideoStatusForTests(undefined);
    const actor = person("owner");
    __setVideoStatusForTests(readyVideoStatusForTests({ ltx25: "down" } as never));
    const offered = (await budgetWithTurnToolGates(base(actor) as never)).budget.tools_offered;
    if (!offered.includes("generate_video") && !offered.includes("generate_image")) expect(offered).not.toContain(WRITE_PROMPT_TOOL_ID);
  });
  test("policy allows an offered call and refuses a forged one", async () => {
    const actor = person("owner");
    const call = { id: "c", tool: WRITE_PROMPT_TOOL_ID, args: { kind: "video", idea: "a dog runs" } };
    const ok = await policyNode(state(actor, { writePromptAllowed: true }), { calls: [call] }, new AbortController().signal);
    expect(ok.output.entries[0]?.decision).toMatchObject({ allow: true });
    const forged = await policyNode(state(actor, { writePromptAllowed: false }), { calls: [call] }, new AbortController().signal);
    expect(forged.output.entries[0]?.decision).toMatchObject({ allow: false });
  });
});
