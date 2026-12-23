import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { noteEmbeddings, people, scheduledJobs } from "@/db/schema";
import { ensureCoreJob, runDueJobs } from "@/lib/scheduler";
import { runPlugin } from "@/lib/plugins";
import { setNotesDataRootForTests, vaultPath } from "@/lib/notes/vault";
import { indexVault } from "@/lib/notes/index";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "../reset-db";

let root = "";
const now = new Date().toISOString();
const adult = (id: string, role = "adult") => ({ id, displayName: id, nickname: null, bio: null, accent: null, birthdate: null, role, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test", enabled: true, guestExpiresAt: null, controls: null, memorializedAt: null });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notes-embed-job-")); setNotesDataRootForTests(root); resetDb();
  const quietStart = (new Date().getHours() + 2) % 24;
  setHouseholdSettingValue("household.quiet_hours.from", `${String(quietStart).padStart(2, "0")}:00`);
  setHouseholdSettingValue("household.quiet_hours.to", `${String((quietStart + 1) % 24).padStart(2, "0")}:00`);
  sqlite.exec("DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM note_links; DELETE FROM note_embeddings; DELETE FROM note_proposals; DELETE FROM notes;");
  db.insert(people).values(adult("a1") as never).run();
});
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });

describe("notes embedding fill", () => {
  test("the memory.embedding_retry job embeds note chunks that have no vector yet", async () => {
    const file = vaultPath(root, { scope: "person", ownerPersonId: "a1" }, "dog.md"); mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "---\ntitle: Dog\nchild_disclosure: adult_only\ntags: []\n---\n# Shots\n\nthe puppy needs shots\n");
    indexVault({ scope: "person", ownerPersonId: "a1" });
    expect(db.select().from(noteEmbeddings).all()).toHaveLength(0);
    ensureCoreJob("memory.embedding_retry", "every:1m");
    db.update(scheduledJobs).set({ nextRunAt: new Date(0).toISOString() }).where(eq(scheduledJobs.job, "memory.embedding_retry")).run();
    const result = await runDueJobs(runPlugin);
    expect(result.errors).toBe(0);
    expect(db.select().from(noteEmbeddings).all().length).toBeGreaterThan(0);
  });
});
