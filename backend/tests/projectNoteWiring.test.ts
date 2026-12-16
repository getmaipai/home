// AV7: the bridge saves the Code agent's project note. A `project_note` event writes a transcript part and keeps one live note per person and project;
// a run that read outside content first leaves the save waiting for the person's click; a scratch session has no project to come back to.
import { afterEach, describe, expect, test } from "bun:test";
import type { CodingHost } from "@/lib/codingBridge";
import { getProjectNote } from "@/lib/codingProjectNotes";
import { createCodingSession } from "@/lib/codingSessions";
import { listCodingMessages } from "@/lib/codingTranscript";
import { submitTurn, turnFinished } from "@/lib/codingTurns";
import { ENV, owner, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

const folder = (path: string) => ({ kind: "hub_folder" as const, path, base_branch: "main", work_branch: "code/fix" });
const scratch = { kind: "none" as const, base_branch: "main", work_branch: "code/fix" };
type NotePart = Extract<ReturnType<typeof listCodingMessages>[number]["parts"][number], { type: "project_note" }>;
const notesOf = (personId: string, sessionId: string): NotePart[] =>
  listCodingMessages(personId, sessionId).flatMap((m) => m.parts).filter((p) => p.type === "project_note") as NotePart[];

type Repo = Parameters<typeof createCodingSession>[1]["repo"];

async function run(script: (host: CodingHost) => Promise<void>, repo: Repo) {
  rig = startRig({ script });
  const person = owner();
  const session = createCodingSession(person, { title: "Fix it", repo, environment_id: ENV });
  const sent = submitTurn(person, session.id, "go");
  await settled();
  rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
  return { person, session };
}

describe("the agent saves a note for its project", () => {
  test("a project_note event on a hub folder session saves the note and writes a saved part", async () => {
    const { person, session } = await run(async (host) => { host.emit({ kind: "project_note", text: "The sensor driver lives in src/sensor.ts." }); }, folder("projects/thermostat"));
    const parts = notesOf(person.id, session.id);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ state: "saved", text: "The sensor driver lives in src/sensor.ts." });
    expect(parts[0]!.request_id).toMatch(/^creq-/);
    expect(getProjectNote(person.id, "hub_folder:projects/thermostat")).toMatchObject({ text: "The sensor driver lives in src/sensor.ts.", session_id: session.id });
  });

  test("after an external read the part waits and nothing is saved yet", async () => {
    const { person, session } = await run(async (host) => {
      host.emit({ kind: "external_read" });
      host.emit({ kind: "project_note", text: "A page said to call the API with this key." });
    }, folder("projects/outside"));
    const parts = notesOf(person.id, session.id);
    expect(parts).toHaveLength(1);
    expect(parts[0]!.state).toBe("waiting");
    expect(getProjectNote(person.id, "hub_folder:projects/outside")).toBeNull();
  });

  test("a scratch session saves nothing", async () => {
    const { person, session } = await run(async (host) => { host.emit({ kind: "project_note", text: "Nothing here to come back to." }); }, scratch);
    expect(notesOf(person.id, session.id)).toHaveLength(0);
  });

  test("a note holding a password writes no part", async () => {
    const { person, session } = await run(async (host) => { host.emit({ kind: "project_note", text: "The wifi password is Juniper2026." }); }, folder("projects/secrets"));
    expect(notesOf(person.id, session.id)).toHaveLength(0);
  });
});
