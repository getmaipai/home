import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { VIRTUAL_TOOL_REGISTRY } from "@/lib/projects/tool";
import { toolOfferLabel, resolveTurnBudget, withTurnToolGates } from "@/lib/turnMachine/budget";
import { loadManifestOnly } from "@/lib/plugins";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";
import { writtenChatToolIds } from "@/routes/plugins";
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

describe("mail offer", () => {
  test("registered as a conditional virtual tool and as a bundled package with the same gate", () => {
    const entry = VIRTUAL_TOOL_REGISTRY.find((tool) => tool.id === "mail")!;
    expect(entry.offer).toEqual({ mode: "conditional", gate: "mailAllowed", bench_row: "mail-tool", priority: 4 });
    const manifest = loadManifestOnly("mail");
    expect(manifest.ok).toBe(true);
    if (manifest.ok) {
      expect(manifest.value.offer).toEqual(entry.offer);
      expect(toolOfferLabel(manifest.value, "enabled")).toBe("not offered: mailAllowed");
    }
  });

  test("offered only when the gate passes", () => {
    const base = resolveTurnBudget("qwen3-8b-instruct-q4-k-m", "adult");
    expect(withTurnToolGates(base, false).tools_offered).not.toContain("mail");
    // MAIL-READ-01: mailOk is the new last positional argument; every middle gate stays false, like the uptime test.
    const offered = withTurnToolGates(base, false, false, false, false, false, false, false, false, null, false, false, false, false, false, false, false, false, false, false, false, false, false, false, true);
    expect(offered.tools_offered).toContain("mail");
  });

  test("the tool spec is withheld until the turn is allowed it", () => {
    expect(toolSpecFor("mail")).toBeNull();
  });

  // MAIL-READ-01 fix: mailOk must land in its own slot of withTurnToolGates, not songNameOk's.
  test("writtenChatToolIds offers mail only to an adult with a linked mail_read account", async () => {
    useDefaultScriptedStack();
    setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
    const insertPerson = (role: string): PersonRow => {
      const id = newPersonId();
      const at = new Date().toISOString();
      db.insert(people).values({ id, displayName: "Sage", role, avatarSeed: randomSuffix(12), source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
      return db.select().from(people).where(eq(people.id, id)).get()!;
    };
    const linkMail = (personId: string) => linkAccount(personId, {
      provider: "imap.example.com", account: "marlow@example.com", auth: "password",
      verbs: ["mail_read"], secret: "hunter2", provenance: "Linked in Settings",
    });
    const adult = insertPerson("adult");
    expect((await writtenChatToolIds(adult)).has("mail")).toBe(false);
    linkMail(adult.id);
    expect((await writtenChatToolIds(adult)).has("mail")).toBe(true);
    const child = insertPerson("child");
    linkMail(child.id);
    expect((await writtenChatToolIds(child)).has("mail")).toBe(false);
  });
});
