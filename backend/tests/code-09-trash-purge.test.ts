// CODE-09 trash and purge: restoring keeps the workspace folder, purging removes it and gives the storage back, and only the owner can purge.
import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCodingSession } from "@/lib/codingSessions";
import { deleteCodingSession } from "@/lib/codingTurns";
import { __setWorkspaceRootForTests, codingWorkspace } from "@/lib/codingShare";
import { personStorageUse } from "@/lib/codingImport";
import "@/lib/trash/codingSessions";
import { trashProvider } from "@/lib/trash/registry";
import { input, owner, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let root = "";
beforeEach(() => { rig = startRig(); root = fs.mkdtempSync(path.join(os.tmpdir(), "code09-trash-")); __setWorkspaceRootForTests(root); });
afterEach(() => { __setWorkspaceRootForTests(null); rig.restore(); fs.rmSync(root, { recursive: true, force: true }); });

function sessionWithFiles(actor = owner(), bytes = 4096) {
  const session = createCodingSession(actor, input());
  const work = codingWorkspace(actor.id, session.id);
  fs.mkdirSync(work, { recursive: true }); fs.writeFileSync(path.join(work, "big.bin"), Buffer.alloc(bytes));
  return { actor, session, work };
}
const provider = () => trashProvider("coding_session")!;

test("code09 trash: a deleted session keeps its folder until purge, then the folder is gone and the storage is free", async () => {
  const { actor, session, work } = sessionWithFiles();
  await deleteCodingSession(actor, session.id);
  expect(fs.existsSync(work)).toBe(true); // still restorable
  expect((await personStorageUse(actor.id)).held_bytes).toBe(4096);
  expect(provider().purge({ id: actor.id } as never, session.id)).toBe(true);
  expect(fs.existsSync(path.dirname(work))).toBe(false);
  expect((await personStorageUse(actor.id)).held_bytes).toBe(0);
});

test("code09 trash: purging one session leaves the person's other session folder alone", async () => {
  const a = sessionWithFiles(); const other = sessionWithFiles(a.actor, 100);
  await deleteCodingSession(a.actor, a.session.id);
  provider().purge({ id: a.actor.id } as never, a.session.id);
  expect(fs.existsSync(other.work)).toBe(true);
  expect((await personStorageUse(a.actor.id)).held_bytes).toBe(100);
});

test("code09 trash: another person cannot purge the session, and its folder stays", async () => {
  const { actor, session, work } = sessionWithFiles();
  await deleteCodingSession(actor, session.id);
  const intruder = person("owner");
  expect(provider().purge({ id: intruder.id } as never, session.id)).toBe(false);
  expect(provider().list({ id: intruder.id } as never)).toEqual([]);
  expect(fs.existsSync(work)).toBe(true);
});

test("code09 trash: restore brings the session back with its files", async () => {
  const { actor, session, work } = sessionWithFiles();
  await deleteCodingSession(actor, session.id);
  expect(provider().restore({ id: actor.id } as never, session.id)).toBe(true);
  expect(fs.readFileSync(path.join(work, "big.bin")).length).toBe(4096);
});
