// Matrix row 14: a message sent while Codex works waits in the queue, shows as queued, can be taken back, and goes out by itself when the turn ends.
// "Send now" stops the running turn after the step in hand and sends the waiting message next in the same Codex session. Codex takes no new prompt inside
// a running turn (the adapter answers one prompt at a time), so "send now" is cancel, then prompt: the session's history is kept, the rest of the stopped turn is not done.
// Recordings: `stop` (a real turn that runs until cancelled), `permission` (a real turn held at an ask), `start`.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { alive, codexRoutes, recorded } from "./fixture";

const promptsOf = (sent: any[]): string[] => sent.filter((m) => m.method === "session/prompt").map((m) => JSON.stringify(m.params.prompt));

describe("Codex row 14: a message while Codex works", () => {
  test("what Codex itself does (recording `steer`): a second prompt sent during a running turn is held by the adapter and answered only after the first turn is cancelled, so there is no steering inside a turn", () => {
    const log = recorded("steer");
    const prompts = log.filter((e) => e.dir === "out" && e.msg.method === "session/prompt");
    const answerAt = (id: number): number => log.findIndex((e) => e.dir === "in" && e.msg.id === id && !e.msg.method);
    const cancelAt = log.findIndex((e) => e.dir === "out" && e.msg.method === "session/cancel");
    expect(log.indexOf(prompts[1]!)).toBeLessThan(cancelAt); // the second prompt went out while the first ran
    expect(answerAt(prompts[0]!.msg.id)).toBeGreaterThan(cancelAt);
    expect(log[answerAt(prompts[0]!.msg.id)]!.msg.result.stopReason).toBe("cancelled");
    expect(answerAt(prompts[1]!.msg.id)).toBeGreaterThan(answerAt(prompts[0]!.msg.id));
    // Cancel, then prompt, in the same session keeps the history: the third answer names the command from the first message.
    const third = answerAt(prompts[2]!.msg.id);
    const said = log.slice(answerAt(prompts[1]!.msg.id), third).filter((e) => e.dir === "in" && e.msg.params?.update?.sessionUpdate === "agent_message_chunk").map((e) => e.msg.params.update.content.text).join("");
    expect(said).toContain("sleep 25");
  });
  describe("queued and taken back", () => {
    const home = codexRoutes(() => ({ name: "stop" }));
    beforeAll(() => home.open()); afterAll(() => home.close());
    test("a message sent during a running turn waits, is shown with the person's words, and can be taken back; nothing reaches Codex", async () => {
      const id = await home.start();
      expect((await home.send(id, "sleep 60")).status).toBe(202);
      await home.until(id, (v) => v.session.state === "working" && home.sent().some((m) => m.method === "session/prompt"));
      const second = await home.send(id, "second thought");
      expect(second.status).toBe(202); expect(second.body.queued_message_id).toBeTruthy(); expect(second.body.turn_id).toBeUndefined();
      expect((await home.view(id)).queued).toEqual([{ id: second.body.queued_message_id, text: "second thought" }]);
      expect((await home.json(`/api/code/sessions/${id}/queue/${second.body.queued_message_id}`, { method: "DELETE" })).status).toBe(200);
      expect((await home.view(id)).queued).toEqual([]);
      expect(promptsOf(home.sent()).length).toBe(1);
      const pid = home.pids()[0]!; expect(alive(pid)).toBe(true);
      expect((await home.post(`/api/code/sessions/${id}/stop`)).status).toBe(200);
      await home.until(id, home.settled);
      for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
      expect(alive(pid)).toBe(false);
    }, 60_000);
  });

  describe("send now", () => {
    const home = codexRoutes((n) => (n === 0 ? { name: "permission", env: { REPLAY_PACE: "150" } } : { name: "start" }));
    beforeAll(() => home.open()); afterAll(() => home.close());
    test("send now stops the running turn once the step in hand is finished, and the waiting message runs next in the same Codex session", async () => {
      const id = await home.start();
      await home.send(id, "call home_ping");
      const held = await home.until(id, (v) => v.requests.length > 0);
      const waiting = await home.send(id, "do this instead");
      expect((await home.post(`/api/code/sessions/${id}/queue/${waiting.body.queued_message_id}/now`)).status).toBe(200);
      expect(home.sent().some((m) => m.method === "session/cancel")).toBe(false); // the step in hand (the held tool call) is not cut off
      await home.post(`/api/code/sessions/${id}/requests/${held.requests[0].request_id}`, { answer: "allow", scope: "once" });
      await home.until(id, (v) => home.settled(v) && promptsOf(home.sent()).length === 2);
      const sent = home.sent();
      const cancel = sent.findIndex((m) => m.method === "session/cancel");
      expect(cancel).toBeGreaterThan(-1);
      expect(cancel).toBeLessThan(sent.findLastIndex((m) => m.method === "session/prompt"));
      expect(promptsOf(sent)[1]).toContain("do this instead");
      expect(sent.some((m) => m.method === "session/load")).toBe(true); // the same Codex session, so its history is kept
      expect((await home.view(id)).queued).toEqual([]);
      for (const pid of home.pids()) { for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50)); expect(alive(pid)).toBe(false); }
    }, 60_000);
  });

  describe("the default", () => {
    const home = codexRoutes((n) => ({ name: n === 0 ? "permission" : "start" }));
    beforeAll(() => home.open()); afterAll(() => home.close());
    test("a queued message is sent by itself when the turn ends", async () => {
      const id = await home.start();
      await home.send(id, "call home_ping");
      const held = await home.until(id, (v) => v.requests.length > 0);
      const waiting = await home.send(id, "and then say ok");
      expect(waiting.body.queued_message_id).toBeTruthy();
      expect(promptsOf(home.sent()).length).toBe(1);
      await home.post(`/api/code/sessions/${id}/requests/${held.requests[0].request_id}`, { answer: "allow", scope: "once" });
      await home.until(id, (v) => home.settled(v) && promptsOf(home.sent()).length === 2);
      expect(promptsOf(home.sent())[1]).toContain("and then say ok");
      expect((await home.view(id)).queued).toEqual([]);
    }, 60_000);
  });
});
