// Its own file so the settings store (core) can restart the window without the notice it sends (docs/dev/core-boundary.md).
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { memoryJudgeForgets } from "@/db/schema";

/** The person turned quiet saving back on: the counting starts again from now. */
export function resetQuietWindow(personId: string): void {
  const rows = db.select({ id: memoryJudgeForgets.id }).from(memoryJudgeForgets).where(eq(memoryJudgeForgets.personId, personId)).all();
  if (rows.length > 0) db.delete(memoryJudgeForgets).where(and(eq(memoryJudgeForgets.personId, personId), inArray(memoryJudgeForgets.id, rows.map((r) => r.id)))).run();
  db.insert(memoryJudgeForgets).values({ id: randomUUID(), personId, forgottenAt: new Date().toISOString(), kind: "reset" }).run();
}
