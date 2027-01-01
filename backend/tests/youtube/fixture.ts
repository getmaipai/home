import { eq } from "drizzle-orm";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TestClient } from "../client";
import { db } from "@/db";
import { mediaItems, people } from "@/db/schema";
import { __setStackClientForTests } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";

export const VIDEO = "aaaaaaaaaaa";
export async function household() {
  const owner = new TestClient();
  const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const ownerId = (await setup.json() as { person: { id: string } }).person.id;
  const make = async (name: string, role: string) => {
    const response = await owner.post("/api/people", { displayName: name, role, secret: "0000" });
    const { id } = await response.json() as { id: string };
    const client = new TestClient();
    await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
    return { id, client, row: () => db.select().from(people).where(eq(people.id, id)).get() as PersonRow };
  };
  const child = await make("Pippa", "child");
  const teen = await make("Rover", "teen");
  const adult = await make("Jesse", "adult");
  return { owner, ownerId, ownerRow: () => db.select().from(people).where(eq(people.id, ownerId)).get() as PersonRow, child, teen, adult };
}

/** All inputs and output rows are local fixture data. */
export function fakeStack() {
  const dir = mkdtempSync(join(tmpdir(), "yt-fixture-"));
  const path = join(dir, `${VIDEO}.mp4`);
  writeFileSync(path, "hand-written fixture bytes");
  const asked: Array<Record<string, unknown>> = [];
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    submitJob: async ({ input }: { input: Record<string, unknown> }) => { asked.push(input); return ({ id: "fixture-job", kind: "media.fetch", reason: null, state: "done", result: { items: [{
      id: VIDEO, title: "Garden tour", channel: "Fixture channel", channel_id: "UCabcdefghijabcdefghij12", upload_date: "2026-12-30", duration_s: 45, path, ext: "mp4",
    }] } }); },
    releaseMediaOutput: async () => ({ released: true }),
  } as never);
  return asked;
}

export async function savedVideo(owner: TestClient, personId?: string) {
  fakeStack();
  const response = await owner.post("/api/media/fetch", { url: `https://youtu.be/${VIDEO}`, ...(personId ? { person_id: personId } : {}) });
  if (response.status !== 202) throw new Error(`Fixture save failed: ${response.status} ${await response.text()}`);
  const { __drainBackgroundWorkForTests } = await import("@/lib/backgroundWork");
  await __drainBackgroundWorkForTests();
  return db.select().from(mediaItems).all().find((item) => item.externalId === VIDEO)!;
}
