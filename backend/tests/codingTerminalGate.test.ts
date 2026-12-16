// W3-F: who may hold a session's live terminal (terminalRefusal), in one place.
import { beforeEach, expect, test } from "bun:test";
import { createCodingSession } from "@/lib/codingSessions";
import { terminalRefusal } from "@/lib/codingTerminalRelay";
import { input, owner, startRig } from "./codingRig";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); startRig(); });

test("only the person's own page, for their own session, with the switch for a minor", () => {
  const me = owner();
  const session = createCodingSession(me, input());
  const ask = (over: Partial<Parameters<typeof terminalRefusal>[0]>) => terminalRefusal({ person: me, sessionId: session.id, origin: "https://hub.example.com", host: "hub.example.com", isDeviceToken: false, minor: false, terminalOn: false, ...over });
  expect(ask({})).toBeNull();
  expect(ask({ isDeviceToken: true })!.status).toBe(403);
  expect(ask({ origin: "https://elsewhere.example.com" })!.status).toBe(403);
  expect(ask({ minor: true })!.status).toBe(403);
  expect(ask({ minor: true, terminalOn: true })).toBeNull();
  expect(ask({ sessionId: "csess-nothing000" })!.status).toBe(404);
});
