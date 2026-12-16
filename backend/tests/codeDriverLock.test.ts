// T5: one driver. While the agent's interface is open in Terminal, Chat cannot send; the window cannot open while a turn runs; its key ends with it.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { closeAgentWindow, driverOf, openAgentWindow, type AgentWindowDeps } from "@/lib/codingAgentWindow";
import { AGENT_IN_TERMINAL } from "@/lib/codingDriver";
import { createCodingSession } from "@/lib/codingSessions";
import { sendMessage } from "@/lib/codingTurns";
import { terminalRefusal } from "@/lib/codingTerminalRelay";
import { TestClient } from "./client";
import { startRig, input } from "./codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let actor: PersonRow;
beforeEach(async () => {
  rig = startRig();
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
});
afterEach(() => rig.restore());

const calls: { method: string; path: string; body?: unknown }[] = [];
const revoked: string[] = [];
const deps: AgentWindowDeps = {
  gateway: async () => "http://192.0.2.1:8790/code/v1",
  key: () => "sk-window-secret",
  revoke: (id) => { revoked.push(id); },
  call: async (method, path, body) => { calls.push({ method, path, body }); return method === "POST" ? 201 : 200; },
  release: () => undefined,
};

test("while the window is open Chat cannot send, and closing gives the session back", async () => {
  calls.length = 0; revoked.length = 0;
  const session = createCodingSession(actor, input({}));
  expect(driverOf(session.id)).toBe("none");
  expect(await openAgentWindow(actor, session.id, deps)).toBe("ok");
  expect(driverOf(session.id)).toBe("person");
  expect(() => sendMessage(actor, session.id, "hello")).toThrow(AGENT_IN_TERMINAL);
  const sent = calls[0]!.body as { config: string };
  expect(sent.config).toContain("sk-window-secret");
  expect(JSON.parse(sent.config).enabled_providers).toEqual(["maipai"]);
  await closeAgentWindow(session.id, deps);
  expect(driverOf(session.id)).toBe("none");
  expect(revoked).toEqual([session.id]);
  expect(calls.at(-1)!.method).toBe("DELETE");
});

test("a Stack that refuses the config leaves nobody driving and no live key", async () => {
  calls.length = 0; revoked.length = 0;
  const session = createCodingSession(actor, input({}));
  expect(await openAgentWindow(actor, session.id, { ...deps, call: async () => 500 })).toBe("not_ready");
  expect(driverOf(session.id)).toBe("none");
  expect(revoked).toEqual([session.id]);
});

test("a minor without the terminal switch is refused the window like the shell", () => {
  const refusal = terminalRefusal({ person: actor, sessionId: "csess-x", origin: "http://hub", host: "hub", isDeviceToken: false, minor: true, terminalOn: false });
  expect(refusal?.status).toBe(403);
});
