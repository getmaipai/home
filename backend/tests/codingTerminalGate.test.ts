// W3-F: who may hold a session's live terminal (terminalRefusal), in one place.
import { beforeEach, expect, test } from "bun:test";
import { createCodingSession } from "@/lib/codingSessions";
import { createGrant } from "@/lib/grants";
import { guardianTerminalOn, terminalRefusal } from "@/lib/codingTerminalRelay";
import { getPersonSettingValue, setValue, writeLayerRow } from "@/lib/settings";
import { input, owner, person, startRig } from "./codingRig";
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

test("a teen or child cannot turn their own terminal on; an admin can, and the person's own write stays refused", () => {
  const boss = owner();
  for (const band of ["teen", "child"] as const) {
    const kid = person(band);
    const own = setValue(kid, `person:${kid.id}`, "coding.person.terminal", true);
    expect(own.ok).toBe(false);
    expect(getPersonSettingValue(kid, "coding.person.terminal")).toBe(false);
    expect(setValue(boss, `person:${kid.id}`, "coding.person.terminal", true).ok).toBe(true);
    expect(getPersonSettingValue(kid, "coding.person.terminal")).toBe(true);
  }
});

test("a minor's stored ON with no guardian's stamp is off for the gate; a guardian's ON is on", () => {
  const boss = owner(); const kid = person("teen"); expect(createGrant({ id: boss.id, role: "owner" }, { person: kid.id, action: "use:code", effect: "allow" }).ok).toBe(true);
  const session = createCodingSession(kid, input());
  const ask = () => terminalRefusal({ person: kid, sessionId: session.id, origin: "https://hub.example.com", host: "hub.example.com", isDeviceToken: false, minor: true, terminalOn: guardianTerminalOn(kid.id) });
  writeLayerRow(kid.id, "coding.person.terminal", "true");
  expect(ask()?.status).toBe(403);
  expect(setValue(boss, `person:${kid.id}`, "coding.person.terminal", true).ok).toBe(true);
  expect(ask()).toBeNull();
});
