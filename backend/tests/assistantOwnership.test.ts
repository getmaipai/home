import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { db } from "@/db";
import { people } from "@/db/schema";
import { TestClient } from "./client";
import { runAssistantTool } from "@/lib/assistant/tool";
import { createErrand, listErrands } from "@/lib/errands/errand";
import { createTurnSchedule, listTurnSchedules } from "@/lib/schedules/turnSchedules";

beforeEach(() => { resetDb(); useDefaultScriptedStack(); });

test("approving a stop or change of someone else's errand or task changes nothing", async () => {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const owner = db.select().from(people).get()!;
  const other = { ...owner, id: "person-other1", displayName: "Nova", role: "adult" as const };
  db.insert(people).values(other).run();
  const errand = await createErrand(owner.id, "Find a quiet robot vacuum");
  if (typeof errand === "string") throw new Error(errand);
  const task = createTurnSchedule({ person: owner, text: "Tell me the weather", time: "07:00", days: [1] });
  if (!task.ok) throw new Error(task.text);
  for (const args of [
    { action: "errand_stop", id: errand.id },
    { action: "task_stop", id: task.task.id },
    { action: "task_pause", id: task.task.id },
    { action: "task_update", id: task.task.id, text: "changed" },
  ]) {
    const out = await runAssistantTool({ actor: other, args, callId: args.action });
    expect({ action: args.action, status: out.status }).toEqual({ action: args.action, status: "failed" });
  }
  expect(listErrands(owner.id)[0]!.status).toBe("working");
  expect(listTurnSchedules(owner.id)).toMatchObject([{ state: "active", text: "Tell me the weather" }]);
});
