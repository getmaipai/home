// Matrix row 12: a person who has not connected their own Codex account is told so when they start a session, even when the computer's own user or another
// person is signed in. Real adapter fact behind it: fixture `failure-signed-out` (an empty config home on a signed-in computer answers "Authentication required").
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { createCodingSession } from "@/lib/codingSessions";
import { input, owner, person, startRig } from "../codingRig";
import { answerTo, codexRig, recorded } from "./fixture";

describe("Codex row 12: no fallback to another login", () => {
  beforeEach(() => { startRig(); });
  afterEach(() => { setOutsideCredentialCheck(null); });
  test("recorded real adapter: an empty config home is not signed in, and a turn on it stops before any prompt", async () => {
    expect(answerTo(recorded("failure-signed-out"), "session/new")).toMatchObject({ code: -32000 });
    const rig = codexRig("failure-signed-out");
    await expect(rig.turn("hi")).rejects.toMatchObject({ reason: "outside_login" });
    expect(rig.sent().some((m) => m.method === "session/prompt")).toBe(false);
  }, 30_000);
  test("session create refuses a person who is not connected, whoever else is", () => {
    const connected = owner(); const other = person("adult");
    setOutsideCredentialCheck((personId, worker) => worker === "codex" && personId === connected.id);
    expect(createCodingSession(connected, input({ worker: "codex" }) as never).worker).toBe("codex");
    expect(() => createCodingSession(other, input({ worker: "codex" }) as never)).toThrow(/not connected|Set up Codex|connect your/i);
  });
  test("with no account source wired at all, nobody starts a Codex session", () => {
    setOutsideCredentialCheck(null);
    expect(() => createCodingSession(owner(), input({ worker: "codex" }) as never)).toThrow(/not connected|Set up Codex|connect your/i);
  });
});
