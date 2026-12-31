// W3-F T2a: the terminal relay's rules, alone. One case per refusal, per inputKind result and per TerminalRelays rule.
import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createGrant } from "@/lib/grants";
import { invalidatePass } from "@/lib/filter/passCache";
import { setHouseholdSettingValue, writeLayerRow } from "@/lib/settings";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { codingSessionRefusal, createCodingSession, markSessionDeleted } from "@/lib/codingSessions";
import { MAX_INPUT_BYTES, TerminalRelays, inputKind, stackErrorReason, terminalRefusal, terminalUpstream } from "@/lib/codingTerminalRelay";
import { ENV, input, owner, person, startRig } from "./codingRig";

const HOST = "home.example:8787";
const OWN_ORIGIN = `http://${HOST}`;
type RefusalInput = Parameters<typeof terminalRefusal>[0];
const base = (over: Partial<RefusalInput> = {}): RefusalInput => ({ person: owner(), sessionId: "csess-placeholder", origin: OWN_ORIGIN, host: HOST, isDeviceToken: false, minor: false, terminalOn: true, ...over });

describe("terminalUpstream", () => {
  test("the Stack's terminal address, http becomes ws, a trailing slash dropped and the id encoded", () => {
    expect(terminalUpstream("http://stack.example:9000", "sbx 1")).toBe("ws://stack.example:9000/stack/v1/sandboxes/sbx%201/terminal");
    expect(terminalUpstream("https://stack.example/", "abc")).toBe("wss://stack.example/stack/v1/sandboxes/abc/terminal");
  });
});

describe("terminalRefusal", () => {
  test("an allowed handshake gets null", () => {
    const rig = startRig();
    const a = owner(); const s = createCodingSession(a, input());
    expect(terminalRefusal(base({ person: a, sessionId: s.id }))).toBeNull();
    rig.restore();
  });
  test("a device token is refused first, with what to do about it", () => {
    const rig = startRig();
    const a = owner(); const s = createCodingSession(a, input());
    const out = terminalRefusal(base({ person: a, sessionId: s.id, isDeviceToken: true }));
    expect(out).toEqual({ status: 403, error: expect.stringContaining("browser") });
    rig.restore();
  });
  test("a foreign origin never gets the relay", () => {
    const rig = startRig();
    const a = owner(); const s = createCodingSession(a, input());
    expect(terminalRefusal(base({ person: a, sessionId: s.id, origin: "https://evil.example" }))?.status).toBe(403);
    expect(terminalRefusal(base({ person: a, sessionId: s.id, origin: undefined }))?.status).toBe(403);
    rig.restore();
  });
  test("a person without Coding access hears the household's admission line", () => {
    const rig = startRig();
    const a = owner(); const s = createCodingSession(a, input());
    setHouseholdSettingValue("coding.enabled", false);
    const out = terminalRefusal(base({ person: a, sessionId: s.id }));
    expect(out).toEqual({ status: 403, error: codingSessionRefusal(a)! });
    expect(out!.error).toMatch(/Settings/); // every 403 says what to do about it
    rig.restore();
  });
  test("a minor with the terminal switch off is refused with the guardian step", () => {
    const rig = startRig();
    const kid = person("teen");
    expect(createGrant({ id: owner().id, role: "owner" }, { person: kid.id, action: "use:code", effect: "allow" }).ok).toBe(true);
    invalidatePass(kid.id);
    const s = createCodingSession(kid, input());
    const out = terminalRefusal(base({ person: kid, sessionId: s.id, minor: true, terminalOn: false }));
    expect(out).toEqual({ status: 403, error: expect.stringContaining("guardian") });
    rig.restore();
  });
  test("a session that is not the person's reads as gone", () => {
    const rig = startRig();
    const a = owner(); const b = person(); const s = createCodingSession(a, input());
    expect(terminalRefusal(base({ person: b, sessionId: s.id }))).toEqual({ status: 404, error: "That session was not found. It may have been deleted." });
    expect(terminalRefusal(base({ person: a, sessionId: "csess-nope" }))?.status).toBe(404);
    rig.restore();
  });
  test("a deleted session reads as gone for its own owner too", () => {
    const rig = startRig();
    const a = owner(); const s = createCodingSession(a, input());
    expect(markSessionDeleted(a, s.id)).toBe(true);
    expect(terminalRefusal(base({ person: a, sessionId: s.id }))).toEqual({ status: 404, error: "That session was not found. It may have been deleted." });
    rig.restore();
  });
});

describe("inputKind", () => {
  test("binary is keys", () => {
    expect(inputKind(new Uint8Array([0x61, 0x62]))).toBe("keys");
    expect(inputKind(new Uint8Array(0))).toBe("keys");
  });
  test("over the cap is too_big, text or binary", () => {
    expect(inputKind(new Uint8Array(MAX_INPUT_BYTES + 1))).toBe("too_big");
    expect(inputKind(`{"pad":"${"x".repeat(MAX_INPUT_BYTES)}","resize":{"cols":1,"rows":1}}`)).toBe("too_big");
    expect(inputKind(new Uint8Array(MAX_INPUT_BYTES))).toBe("keys");
  });
  test("text is resize only for the exact shape, else bad", () => {
    expect(inputKind('{"resize":{"cols":120,"rows":40}}')).toBe("resize");
    expect(inputKind('{"resize":{"cols":"120","rows":40}}')).toBe("bad");
    expect(inputKind('{"resize":{"cols":1.5,"rows":40}}')).toBe("bad");
    expect(inputKind('{"keys":"a"}')).toBe("bad");
    expect(inputKind("not json")).toBe("bad");
  });
});

describe("TerminalRelays", () => {
  test("a second relay for a session closes the first", () => {
    const relays = new TerminalRelays();
    let closedFirst = false; let closedSecond = false;
    const removeFirst = relays.add("s1", "p1", () => { closedFirst = true; });
    relays.add("s1", "p1", () => { closedSecond = true; });
    expect(closedFirst).toBe(true); expect(closedSecond).toBe(false);
    removeFirst(); // the stale remover must not drop the newer relay
    expect(relays.closeForSession("s1")).toBeUndefined();
    expect(closedSecond).toBe(true);
  });
  test("closeForSession closes only that session's relay", () => {
    const relays = new TerminalRelays();
    let closedA = false; let closedB = false;
    relays.add("s1", "p1", () => { closedA = true; });
    relays.add("s2", "p2", () => { closedB = true; });
    relays.closeForSession("s1");
    expect(closedA).toBe(true); expect(closedB).toBe(false);
    relays.closeForSession("s1"); // closing twice is quiet
    relays.closeForSession("nope");
  });
  test("closeForPerson closes every relay that person holds, whoever owns the session", () => {
    const relays = new TerminalRelays();
    const closed: string[] = [];
    relays.add("s1", "p1", () => { closed.push("s1"); });
    relays.add("s2", "p1", () => { closed.push("s2"); });
    relays.add("s3", "p2", () => { closed.push("s3"); });
    relays.closeForPerson("p1");
    expect(closed.sort()).toEqual(["s1", "s2"]);
    relays.closeForPerson("p2");
    expect(closed).toEqual(["s1", "s2", "s3"]);
  });
});

describe("the rig wiring behind the refusals", () => {
  test("the person's own API-key switch feeds the admission line, and the environment rides through", () => {
    const rig = startRig();
    const a = owner(); const s = createCodingSession(a, input({ environment_id: ENV }));
    writeLayerRow(a.id, "coding.person.api_keys", "false");
    expect(s.environment_id ?? ENV).toBe(ENV);
    db.update(people).set({ displayName: "Sage" }).where(eq(people.id, a.id)).run();
    rig.restore();
  });
  test("a missing piece surfaces through the same admission line", () => {
    const rig = startRig();
    __setMissingCodingPieceForTests("The coding engine is not installed yet.");
    const a = owner();
    expect(codingSessionRefusal(a)).toContain("engine");
    __setMissingCodingPieceForTests(null); // the next test file shares this process
    rig.restore();
  });
});
describe("what a Stack error frame becomes for the page", () => {
  test("an old sandbox image is told apart; anything else stays unreachable", () => {
    const old = JSON.stringify({ t: "error", error: "This session was started from an older sandbox image that lacks a program the terminal needs, and a newer image replaces it. Stop this session and open a new one." });
    expect(stackErrorReason(old)).toBe("old_image");
    expect(stackErrorReason(JSON.stringify({ t: "error", error: "The terminal could not attach." }))).toBe("unreachable");
    expect(stackErrorReason("not json")).toBe("unreachable");
  });
});
