// CODE-UI-04 (AV7): the project note over HTTP for the Notes tab: read it, undo the last save, remove it; a scratch session has none; another
// person's session is not found. Sign-in follows tests/codingApplyRoute.test.ts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { getProjectNote, saveProjectNote } from "@/lib/codingProjectNotes";
import { owner, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

let rigRun: ReturnType<typeof startRig>; let cookie = ""; let marlow: PersonRow;
beforeEach(async () => {
  rigRun = startRig();
  const res = await app.request("https://localhost/api/auth/setup", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ displayName: "Marlow", secret: "1234" }) }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  marlow = db.select().from(people).where(eq(people.displayName, "Marlow")).get()!;
});
afterEach(() => rigRun.restore());

const ask = (path: string, method = "GET") =>
  app.request(`https://localhost/api/code/sessions${path}`, { method, headers: { host: "localhost", cookie } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
const folderSession = (person: PersonRow) => createCodingSession(person, { title: "Thermostat", repo: { kind: "hub_folder", path: "projects/thermostat", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12" });

describe("the project note routes", () => {
  test("read, undo to the earlier text, then remove", async () => {
    const session = folderSession(marlow);
    expect(await (await ask(`/${session.id}/note`)).json()).toEqual({ project: "hub_folder:projects/thermostat", note: null });
    saveProjectNote({ personId: marlow.id, project: "hub_folder:projects/thermostat", sessionId: session.id, text: "The sensor driver lives in src/sensor.ts." });
    saveProjectNote({ personId: marlow.id, project: "hub_folder:projects/thermostat", sessionId: session.id, text: "Tests run with make check." });
    const read = await (await ask(`/${session.id}/note`)).json() as { note: { text: string } };
    expect(read.note.text).toBe("Tests run with make check.");
    const undone = await (await ask(`/${session.id}/note/undo`, "POST")).json() as { note: { text: string } };
    expect(undone.note.text).toBe("The sensor driver lives in src/sensor.ts.");
    const removed = await ask(`/${session.id}/note`, "DELETE");
    expect(removed.status).toBe(200);
    expect((await removed.json() as { note: unknown }).note).toBeNull();
    expect(getProjectNote(marlow.id, "hub_folder:projects/thermostat")).toBeNull();
  });

  test("a scratch session has no project and no note", async () => {
    const session = createCodingSession(marlow, { title: "Scratch", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12" });
    expect(await (await ask(`/${session.id}/note`)).json()).toEqual({ project: null, note: null });
  });

  test("another person's session is not found", async () => {
    const other = folderSession(owner());
    expect((await ask(`/${other.id}/note`)).status).toBe(404);
    expect((await ask(`/${other.id}/note`, "DELETE")).status).toBe(404);
  });
});
