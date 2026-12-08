import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { stableToolOrder } from "@/lib/turnMachine/budget";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { resetDb } from "../reset-db";
import { contextToMessages } from "@/lib/turnMachine/messages";
import { resolveTurnBudgetBase } from "@/lib/turnMachine/budget";
import { budgetWithTurnToolGates } from "@/lib/turnMachine/toolGates";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";
import { toToolDefinition } from "@/lib/llm";
import { turnWarmupPrompt, turnWarmupRequest } from "@/lib/turnMachine/warmup";
import { DEFAULT_PERSONA } from "@/lib/persona";
import { fallbackSignal } from "@/lib/turnSignal";
import { planFor, type PlanInput } from "@/lib/register";
import type { TurnSignal } from "@maipai/spec/gen/ts/turn-signal.js";

const signal: TurnSignal = fallbackSignal("hi", "adult", "identified_profile", "inform");
const plan = planFor({
  signal,
  surface: "chat",
  surfaceClass: "written",
  brevity: false,
  evidence: { choices: 0, sources: 0, deliverable: false },
  companion: { directness: "diplomatic", engagement: "balanced", vocabulary: "advanced" },
  band: "adult",
  deferred: false,
  disclosureWithheld: false,
} satisfies PlanInput);

beforeEach(() => {
  resetDb();
  __resetSettingsCacheForTests();
  const now = new Date().toISOString();
  db.insert(people).values({ id: "person-warmup-owner", displayName: "Owner", role: "owner", avatarSeed: "owner", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
});

afterEach(() => {
  resetDb();
  __resetSettingsCacheForTests();
});

describe("turnWarmupPrompt", () => {
  test("matches the real written adult prompt and its tool definitions in the stable order", async () => {
    const warmup = await turnWarmupPrompt();
    const realSystem = contextToMessages([], "hi", DEFAULT_PERSONA, plan, signal, "written")[0]?.content;
    if (typeof realSystem !== "string") throw new Error("The written adult turn did not build a system message.");
    const actor = db.select().from(people).get()!;
    const realBudget = await budgetWithTurnToolGates({
      budget: resolveTurnBudgetBase(undefined, "adult"),
      actor,
      band: "adult",
      surface: "chat",
      surfaceClass: "written",
      spoken: false,
      temporary: false,
      bare: false,
      ephemeral: false,
      text: "hi",
      musicEditAvailable: () => false,
    });
    const realTools = stableToolOrder(realBudget.budget.tools_offered)
      .map((id) => toolSpecFor(id))
      .filter((tool): tool is NonNullable<typeof tool> => tool !== null)
      .map(toToolDefinition);

    expect(warmup.system).toBe(realSystem);
    expect(JSON.stringify(warmup.tools)).toBe(JSON.stringify(realTools));
  });

  // WRITTEN-WARM-02: a warm built for a named adult carries the tools that person's written turn offers, in the same order as the real turn.
  test("a warm built for a named adult matches that adult's real written tools", async () => {
    const actor = db.select().from(people).get()!;
    const built = await turnWarmupRequest("written", actor);
    const real = await budgetWithTurnToolGates({
      budget: resolveTurnBudgetBase(undefined, "adult"), actor, band: "adult", surface: "chat", surfaceClass: "written", spoken: false, temporary: false, bare: false, ephemeral: false, text: "hello", musicEditAvailable: () => false,
    });
    expect(built.tools.map((t) => t.id)).toEqual(stableToolOrder(real.budget.tools_offered).map((id) => toolSpecFor(id)).filter((t) => t !== null).map((t) => t!.id));
  });

  // TOOL-ORDER-01: base tools lead in name order, conditional tools follow, so turns that offer different sets still share the base bytes.
  test("base tools come first and a conditional tool only changes the tail", async () => {
    const baseOnly = stableToolOrder(["websearch", "weather", "generate_image"].filter((id) => id !== "generate_image"));
    const withMedia = stableToolOrder(["generate_image", "websearch", "weather"]);
    expect(withMedia.slice(0, baseOnly.length)).toEqual(baseOnly);
    expect(withMedia[withMedia.length - 1]).toBe("generate_image");
  });
});
