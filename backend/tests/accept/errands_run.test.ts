import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { HomeProcess } from "./homeProcess";

test("a freshly started hub schedules the job that runs errands", async () => {
  const home = await HomeProcess.boot();
  try {
    const file = (readdirSync(home.dataDir, { recursive: true }) as string[]).find((name) => /\.(db|sqlite)$/.test(name))!;
    const db = new Database(join(home.dataDir, file), { readonly: true });
    const row = db.query("select status from scheduled_jobs where job = 'errand.tick'").get();
    db.close();
    expect(row).not.toBeNull();
  } finally {
    await home.stop();
  }
}, 120_000);
