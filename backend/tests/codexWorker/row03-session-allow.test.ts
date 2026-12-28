// Matrix row 3, through Home's session routes: the recorded real permission ask (fixture `permission`) becomes a held request that names the tool,
// and "Allow for this session" holds, so the same call in the next turn runs without asking again. The real ask itself carries no tool name: Home reads it
// from the tool call the adapter announced just before.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { codexRoutes } from "./fixture";

describe("Codex row 3 through the routes: allow for this session", () => {
  const home = codexRoutes(() => ({ name: "permission" }));
  beforeAll(() => home.open()); afterAll(() => home.close());

  test("the held request names the tool, and the session allowance is kept for the next turn", async () => {
    const id = await home.start("Codex permission");
    expect((await home.send(id, "call home_ping")).status).toBe(202);
    const held = await home.until(id, (v) => v.requests.length > 0 || home.settled(v));
    expect(held.session.state).toBe("needs_you");
    const card = (await home.trail(id)).find((e) => e.kind === "approval_ask");
    expect(card.detail.what).toContain("home_ping");
    expect(card.detail.options.map((o: any) => o.id)).toEqual(["allow", "allow_session", "reject"]);
    expect((await home.post(`/api/code/sessions/${id}/requests/${held.requests[0].request_id}`, { answer: "allow", scope: "session" })).status).toBe(200);
    expect((await home.until(id, home.settled)).session.state).toBe("idle");
    // The same call again: no card, no needs-you, the turn just runs.
    expect((await home.send(id, "call home_ping again")).status).toBe(202);
    await new Promise((r) => setTimeout(r, 300));
    const after = await home.until(id, (v) => v.requests.length > 0 || home.settled(v));
    expect(after.requests.length).toBe(0);
    expect(after.session.state).toBe("idle");
    const trail = await home.trail(id);
    expect(trail.filter((e) => e.kind === "approval").length).toBe(1);
    // No second card either: a card for a call that was already allowed would sit on screen with nothing to answer.
    expect(trail.filter((e) => e.kind === "approval_ask").length).toBe(1);
  }, 60_000);
});
