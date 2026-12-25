// PACKAGE-SPOKEN-01: a line a package or command answers (what time, what day, a joke) never streams tokens; the turn holds the answer as its finished reply.
// The robot must say it. Before the fix every one of these ended in an empty stream and the sorry line.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

describe("the robot says what a package answered", () => {
  for (const [line, pattern] of [["What time is it?", /^It.s \S+/u], ["What day is it?", /\w{4,}/u], ["Tell me a joke.", /\S{3,}/u]] as const) {
    test(line, async () => {
      await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
      const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
      const robot = issueDeviceToken(actor.id, "robot", "Reachy");
      const deps = makeDuplexDeps(actor, undefined, robot.deviceId);
      const said: string[] = [];
      for await (const sentence of deps.reply(line, [])) said.push(sentence);
      expect(said.join(" ").trim()).toMatch(pattern);
    }, 60_000);
  }
});
