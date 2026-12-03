import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = new URL("../src/db/migrations/", import.meta.url).pathname;
const file = readdirSync(dir).find((name) => name.endsWith("_music_job_source_strip.sql"));
describe("music_job_source_strip migration", () => {
  test("strips finished rows and rows already at the Stack, keeps queued rows with no stack job", () => {
    expect(file).toBeDefined();
    const sql = readFileSync(join(dir, file!), "utf8");
    const db = new Database(":memory:");
    db.exec("CREATE TABLE music_jobs (id text PRIMARY KEY, state text, stack_job text, request text)");
    const req = JSON.stringify({ title: "x", stackBody: { task: "edit", source: "QUJD", source_sha256: "abc" } });
    const insert = db.query("INSERT INTO music_jobs (id, state, stack_job, request) VALUES (?, ?, ?, ?)");
    insert.run("done", "done", null, req); insert.run("queued-none", "queued", null, req); insert.run("queued-at-stack", "queued", "job-1", req);
    insert.run("bad", "done", null, "not json"); insert.run("plain", "done", null, JSON.stringify({ title: "y" }));
    for (const statement of sql.split("--> statement-breakpoint")) if (statement.trim()) db.exec(statement);
    const body = (id: string) => JSON.parse((db.query("SELECT request FROM music_jobs WHERE id = ?").get(id) as { request: string }).request).stackBody;
    expect(body("done")).toEqual({ task: "edit", source_sha256: "abc" });
    expect(body("queued-at-stack")).toEqual({ task: "edit", source_sha256: "abc" });
    expect(body("queued-none").source).toBe("QUJD");
    expect((db.query("SELECT request FROM music_jobs WHERE id = 'bad'").get() as { request: string }).request).toBe("not json");
    expect(body("plain")).toBeUndefined();
  });
});
