// S5: one quiet line of facts under the thread: the clock while it works, then turns, tokens and time, and when it was last active. Only numbers the hub's messages carry.
import { expect, test } from "bun:test";
import { activityLine, tokenWords } from "./codeActivity";
import type { CodeMessage } from "./codeApi";

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 25, 10, 0, 0) + minutes * 60_000).toISOString();
const user = (seq: number, min: number): CodeMessage => ({ id: `u${seq}`, seq, role: "user", parts: [{ type: "text", text: "go" }], created_at: at(min) });
const agent = (seq: number, min: number): CodeMessage => ({ id: `a${seq}`, seq, role: "agent", parts: [{ type: "text", text: "ok" }], created_at: at(min) });
const usage = (seq: number, min: number, input: number, output: number): CodeMessage => ({ id: `s${seq}`, seq, role: "system", parts: [{ type: "usage", input, output }], created_at: at(min) });

test("S5 a running session reads Working with the minutes and seconds since the last message from the person", () => {
  const now = Date.parse(at(10)) + 40_000; // last user message at minute 10, now 40 seconds after... plus two minutes
  const line = activityLine({ messages: [user(1, 0), agent(2, 1), user(3, 10)], running: true, now: now + 120_000, lastActivityAt: at(12) });
  expect(line).toBe("Working 2:40");
});

test("S5 a finished session reads turns, tokens and time, then how long ago it was active", () => {
  const messages: CodeMessage[] = [];
  for (let i = 0; i < 12; i++) messages.push(user(i * 3 + 1, i * 0.5), agent(i * 3 + 2, i * 0.5 + 0.2), usage(i * 3 + 3, i * 0.5 + 0.3, 3000, 1000));
  messages.push(agent(99, 6));
  const line = activityLine({ messages, running: false, now: Date.parse(at(9)), lastActivityAt: at(6) });
  expect(line).toBe("12 turns, 48k tokens, 6 min · Active 3 min ago");
});

test("S5 leaves out tokens when no usage arrived and never invents cost", () => {
  const line = activityLine({ messages: [user(1, 0), agent(2, 1)], running: false, now: Date.parse(at(1)) + 30_000, lastActivityAt: at(1) });
  expect(line).toBe("1 turn, 1 min · Active just now");
  expect(line).not.toContain("$");
});

test("S5 says nothing for a session with no turns", () => {
  expect(activityLine({ messages: [], running: false, now: 0, lastActivityAt: at(0) })).toBeNull();
});

test("S5 token words round to k and keep small numbers whole", () => {
  expect(tokenWords(950)).toBe("950 tokens");
  expect(tokenWords(48_400)).toBe("48k tokens");
  expect(tokenWords(1_250_000)).toBe("1.3M tokens");
});
