import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { VIRTUAL_TOOL_REGISTRY } from "@/lib/projects/tool";
import { toolOfferLabel, resolveTurnBudget, withTurnToolGates } from "@/lib/turnMachine/budget";
import { loadManifestOnly } from "@/lib/plugins";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";
import { writtenChatToolIds } from "@/routes/plugins";
import { browserAllowed } from "@/lib/stack/browserTool";
import { browserMinorsOverride } from "@/lib/turnMachine/toolGates";
import { linkAccount } from "@/lib/accounts/store";
import { setHouseholdSettingValue } from "@/lib/settings";
import { useDefaultScriptedStack } from "../stackFixture";
import { db } from "@/db";
import { people } from "@/db/schema";
import { newPersonId, randomSuffix } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import type { PersonRow } from "@/types";
import { resetDb } from "../reset-db";

beforeEach(() => resetDb());

describe("calendar offer", () => {
  test("calendar offer wiring exists", async () => {
    const mod = await import("@/lib/turnMachine/toolGates");
    expect(typeof mod.calendarRoleOverride).toBe("function");
  });

  test("registered as a conditional virtual tool and as a bundled package with the same gate", () => {
    const entry = VIRTUAL_TOOL_REGISTRY.find((tool) => tool.id === "calendar")!;
    expect(entry.offer).toEqual({ mode: "conditional", gate: "calendarAllowed", bench_row: "calendar-tool", priority: 4 });
    const manifest = loadManifestOnly("calendar");
    expect(manifest.ok).toBe(true);
    if (manifest.ok) {
      expect(manifest.value.offer).toEqual(entry.offer);
      expect(toolOfferLabel(manifest.value, "enabled")).toBe("not offered: calendarAllowed");
    }
  });

  test("offered only when the gate passes", () => {
    const base = resolveTurnBudget("qwen3-8b-instruct-q4-k-m", "adult");
    expect(withTurnToolGates(base, false).tools_offered).not.toContain("calendar");
    // CAL-TOOL-01: calendarOk is the new last positional argument; every middle gate stays false, like the mail test.
    const offered = withTurnToolGates(base, false, false, false, false, false, false, false, false, null, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, true);
    expect(offered.tools_offered).toContain("calendar");
  });

  test("the tool spec is withheld until the turn is allowed it", () => {
    expect(toolSpecFor("calendar")).toBeNull();
  });

  test("writtenChatToolIds offers calendar only to an adult with a linked calendar_read account", async () => {
    useDefaultScriptedStack();
    setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
    const insertPerson = (role: string): PersonRow => {
      const id = newPersonId();
      const at = new Date().toISOString();
      db.insert(people).values({ id, displayName: "Sage", role, avatarSeed: randomSuffix(12), source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
      return db.select().from(people).where(eq(people.id, id)).get()!;
    };
    const linkCalendar = (personId: string) => linkAccount(personId, {
      provider: "caldav.example.com", account: "sage@example.com", auth: "password",
      verbs: ["calendar_read"], secret: "hunter2", provenance: "Linked in Settings",
    });
    const adult = insertPerson("adult");
    expect((await writtenChatToolIds(adult)).has("calendar")).toBe(false);
    linkCalendar(adult.id);
    expect((await writtenChatToolIds(adult)).has("calendar")).toBe(true);
    const child = insertPerson("child");
    linkCalendar(child.id);
    expect((await writtenChatToolIds(child)).has("calendar")).toBe(false);
  });

  test("tools.browser.roles decides whether a teen band gets the browser tool", () => {
    const written = { actor: { role: "adult" }, surfaceClass: "written", spoken: false, bare: false };
    // Unset (the default "adults"): a teen band is not offered the browser.
    expect(browserAllowed({ ...written, band: "teen" }, { configured: () => true, minorsAllowed: browserMinorsOverride })).toBe(false);
    setHouseholdSettingValue("tools.browser.roles", "adults_and_teens");
    expect(browserAllowed({ ...written, band: "teen" }, { configured: () => true, minorsAllowed: browserMinorsOverride })).toBe(true);
  });
});
