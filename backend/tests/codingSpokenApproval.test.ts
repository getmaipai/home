// Spoken approval: only the server's own transcription of speech, only for the one approval card waiting when the microphone opened,
// only for the session's owner. Anything unclear approves nothing. The spoken end-of-turn line is built from recorded facts.
import { afterEach, describe, expect, test } from "bun:test";
import { websocket } from "hono/bun";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { IDENTITY_HEADERS, startStackFixture } from "./stackFixture";
import { createTurnHost, pendingRequestsFor } from "@/lib/codingBridge";
import { openSpokenApproval, spokenLineFor } from "@/lib/codingSpokenApproval";
import { noteAgentCommand, turnFactsFor } from "@/lib/codingTurns";
import { createCodingSession } from "@/lib/codingSessions";
import { input, owner, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

function setup() {
  rig = startRig();
  const me = owner();
  const session = createCodingSession(me, input({ mode: "ask", confirm: "allow" }));
  const stop = new AbortController();
  const host = createTurnHost({ sessionId: session.id, personId: me.id, signal: stop.signal });
  const ask = (command: string) => host.permit({ effect: "command", detail: { command } } as never);
  const waiting = () => pendingRequestsFor(me.id, session.id);
  return { person: me, session, ask, waiting, stop };
}

describe("spoken approval", () => {
  test("an exact phrase answers the one card that was waiting", async () => {
    const t = setup();
    const answer = t.ask("make build");
    const mic = openSpokenApproval(t.person, t.session.id, t.waiting()[0]!.request_id, null)!;
    expect(mic.hear("Approve it.")).toBe("allow");
    expect(await answer).toBe("allow");
    expect(mic.hear("approve")).toBeNull();
  });

  test("deny works, and unclear speech approves nothing", async () => {
    const t = setup();
    const answer = t.ask("make build");
    const mic = openSpokenApproval(t.person, t.session.id, t.waiting()[0]!.request_id, null)!;
    for (const said of ["approve?", "yes", "sure approve it then", "I approve", ""]) expect(mic.hear(said)).toBeNull();
    expect(t.waiting()).toHaveLength(1);
    expect(mic.hear("don't approve")).toBe("deny");
    expect(await answer).toBe("deny");
  });

  test("two waiting cards, a wrong id, or a card that arrived after the mic opened are never answered", () => {
    const t = setup();
    expect(openSpokenApproval(t.person, t.session.id, "creq-later", null)).toBeNull();
    void t.ask("make build");
    const first = t.waiting()[0]!.request_id;
    expect(openSpokenApproval(t.person, t.session.id, "creq-other", null)).toBeNull();
    const mic = openSpokenApproval(t.person, t.session.id, first, null)!;
    void t.ask("make clean");
    expect(mic.hear("approve")).toBeNull();
    expect(openSpokenApproval(t.person, t.session.id, first, null)).toBeNull();
    expect(t.waiting()).toHaveLength(2);
    t.stop.abort();
  });

  test("another person, and a shared-surface device, approve nothing", () => {
    const t = setup();
    void t.ask("make build");
    const id = t.waiting()[0]!.request_id;
    const other = person("adult");
    expect(openSpokenApproval(other, t.session.id, id, null)).toBeNull();
    for (const kind of ["robot", "tv", "pod"] as const) expect(openSpokenApproval(t.person, t.session.id, id, kind)).toBeNull();
    expect(t.waiting()).toHaveLength(1);
    t.stop.abort();
  });
});

describe("a request too long to be seen at once", () => {
  test("is never allowed by voice, and can still be refused by voice", async () => {
    const t = setup();
    for (const command of [`echo ${"a".repeat(250)}`, "one\ntwo\nthree\nfour"]) {
      const answer = t.ask(command);
      const mic = openSpokenApproval(t.person, t.session.id, t.waiting()[0]!.request_id, null)!;
      expect(mic.hear("approve")).toBeNull();
      expect(t.waiting()).toHaveLength(1);
      expect(mic.hear("don't approve")).toBe("deny");
      expect(await answer).toBe("deny");
    }
  });
});

describe("the spoken end-of-turn line", () => {
  test("a waiting card is said, and unread facts are never claimed", async () => {
    const t = setup();
    void t.ask("make build");
    expect(await spokenLineFor(t.person, t.session.id)).toBe("I could not check which files changed. I am waiting for your approval.");
    t.stop.abort();
  });
});

describe("tests the agent ran itself", () => {
  test("are counted from its recorded commands, and a failure is not hidden by a later passing command", () => {
    const run = (command: string, exit: number) => noteAgentCommand("s-facts", command, exit);
    run("ls", 0);
    expect(turnFactsFor("s-facts").tests).toBeNull();
    run("bun test a", 1); run("bun test b", 0);
    expect(turnFactsFor("s-facts").tests).toEqual({ exit: 1 });
    run("bun test a", 0);
    expect(turnFactsFor("s-facts").tests).toEqual({ exit: 0 });
  });
});

describe("over the speech socket", () => {
  test("the hub's own transcription of the audio answers the card, and typed text never does", async () => {
    rig = startRig();
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const id = ((await (await client.get("/api/auth/me")).json()) as { id: string }).id;
    const me = db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
    const session = createCodingSession(me, input({ mode: "ask", confirm: "allow" }));
    const stop = new AbortController();
    const answer = createTurnHost({ sessionId: session.id, personId: me.id, signal: stop.signal }).permit({ effect: "command", detail: { command: "make build" } } as never);
    const card = pendingRequestsFor(me.id, session.id)[0]!.request_id;
    const fixture = startStackFixture({ "POST /v1/audio/transcriptions": async () => Response.json({ text: "Approve it." }, { headers: IDENTITY_HEADERS }) });
    setHouseholdSettingValue("engines.stack.url", fixture.url);
    __setStackClientForTests(fixture.client);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch, websocket });
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/stt/stream?coding_session=${session.id}&coding_request=${card}`, { headers: { cookie: client.getCookie()! } });
      const final = new Promise<{ v: string; approval?: string }>((resolve) => ws.addEventListener("message", (e) => {
        const msg = JSON.parse(e.data as string);
        if (msg.t === "ready") {
          ws.send(JSON.stringify({ t: "final", v: "approve" })); // typed words from the client are not speech
          const frame = new Float32Array(1600); for (let i = 0; i < frame.length; i++) frame[i] = Math.sin(i / 8) * 0.4;
          for (let i = 0; i < 10; i++) ws.send(frame.buffer);
          ws.send(JSON.stringify({ t: "end" }));
        }
        if (msg.t === "final") resolve(msg);
      }));
      expect((await final).approval).toBe("allow");
      expect(await answer).toBe("allow");
      ws.close();
    } finally { server.stop(true); fixture.stop(); __resetStackEngineForTests(); stop.abort(); }
  });
});
