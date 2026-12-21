import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { app } from "@/app";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { resetDb } from "../../tests/reset-db";

const now = new Date().toISOString();
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  const token = `session-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return token;
}
const post = (path: string, token: string, body?: unknown) => app.request(`http://localhost${path}`, { method: "POST", headers: { cookie: `session=${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

beforeEach(() => resetDb());
afterEach(() => resetDb());

describe("scheduled action endpoints", () => {
  test("task pause and run routes require an adult owner", async () => {
    const child = addPerson("scheduled-child", "child");
    expect((await post("/api/turn-schedules/task-1/pause", child, { paused: true })).status).toBe(403);
    expect((await post("/api/turn-schedules/task-1/run", child)).status).toBe(403);
    const adult = addPerson("scheduled-adult", "adult");
    expect((await post("/api/turn-schedules/task-1/pause", adult, { paused: true })).status).toBe(404);
    expect((await post("/api/turn-schedules/task-1/run", adult)).status).toBe(404);
  });

  test("price watch actions check ownership and adult access", async () => {
    const child = addPerson("watch-child", "child");
    const adult = addPerson("watch-adult", "adult");
    expect((await post("/api/price-watches/watch-1/pause", child, { paused: true })).status).toBe(403);
    expect((await post("/api/price-watches/watch-1/run", child)).status).toBe(403);
    expect((await post("/api/price-watches/watch-1/pause", adult, { paused: true })).status).toBe(404);
    expect((await post("/api/price-watches/watch-1/run", adult)).status).toBe(404);
  });

  test("device schedule pause route checks ownership and adult access", async () => {
    const child = addPerson("device-child", "child");
    const adult = addPerson("device-adult", "adult");
    expect((await post("/api/house/schedules/device-1/pause", child, { paused: true })).status).toBe(403);
    expect((await post("/api/house/schedules/device-1/pause", adult, { paused: true })).status).toBe(404);
  });
});
