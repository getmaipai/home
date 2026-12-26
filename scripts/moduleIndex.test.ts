import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "module-index.py");

const run = (root: string, ...args: string[]) => Bun.spawnSync(["python3", SCRIPT, "--root", root, ...args]);

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "module-index-"));
  mkdirSync(join(root, "backend", "src", "lib", "gate"), { recursive: true });
  mkdirSync(join(root, "backend", "src", "lib", "emptyLib"));
  mkdirSync(join(root, "backend", "src", "routes"));
  writeFileSync(join(root, "backend", "src", "app.ts"), [
    'import { auth } from "@/routes/auth";',
    'import { sttRoutes, sttStatusRoutes } from "@/routes/stt";',
    'import { imageCollectionRoutes } from "@/routes/imageCollections";',
    'import { libraryRoutes } from "@/routes/library";',
    'import { mediaAppRoutes } from "@/routes/mediaApps";',
    'app.route("/api/auth", auth);',
    'app.route("/api/stt", sttRoutes);',
    'app.route("/api/voice", sttStatusRoutes);',
    'app.route("/api/plugins/image", imageCollectionRoutes());',
    'for (const { id, routes } of mediaAppRoutes) app.route(`/api/plugins/${id}`, routes);',
    'app.route("/api/library", libraryRoutes);',
  ].join("\n") + "\n");
  writeFileSync(join(root, "backend", "src", "routes", "auth.ts"), "// Session F, step 6: sign-in and sessions.\nexport const auth = new Hono();\n");
  writeFileSync(join(root, "backend", "src", "routes", "stt.ts"), "import { z } from \"zod\";\nexport const sttRoutes = new Hono();\nexport const sttStatusRoutes = new Hono();\n");
  writeFileSync(join(root, "backend", "src", "routes", "imageCollections.ts"), "export function imageCollectionRoutes() { return new Hono(); }\n");
  writeFileSync(join(root, "backend", "src", "routes", "library.ts"), "// Library items and retention.\nexport const libraryRoutes = new Hono();\n");
  writeFileSync(join(root, "backend", "src", "routes", "mediaApps.ts"), [
    'import { videoPlaylistRoutes } from "./videoPlaylists";',
    "export const mediaAppRoutes = [];",
    "function make() { const routes = new Hono(); routes.route(\"/\", videoPlaylistRoutes()); return routes; }",
  ].join("\n") + "\n");
  writeFileSync(join(root, "backend", "src", "routes", "videoPlaylists.ts"), "// VIDEO-CREATE-02: playlists for the video app.\nexport function videoPlaylistRoutes() { return new Hono(); }\n");
  writeFileSync(join(root, "backend", "src", "lib", "gate", "decide.ts"), "// GATE-01: age and surface gates.\n");
  return root;
}

test("the index lists every lib folder and route file with its first comment line and mount path", () => {
  const root = fixture();
  const out = run(root);
  expect(out.exitCode).toBe(0);
  const text = readFileSync(join(root, "docs", "dev", "module-index.md"), "utf8");
  expect(text).toContain("`backend/src/lib/gate/` | GATE-01: age and surface gates.");
  expect(text).toContain("`backend/src/lib/emptyLib/` | ");
  expect(text).toContain("`backend/src/routes/auth.ts` | `/api/auth` | Session F, step 6: sign-in and sessions.");
  // A file whose first line is code has no leading comment: empty cell.
  expect(text).toContain("`backend/src/routes/imageCollections.ts` | `/api/plugins/image` | ");
  // Mount paths come from where the app mounts each router, including factory calls and loop mounts.
  expect(text).toContain("`backend/src/routes/stt.ts` | `/api/stt`, `/api/voice` | ");
  expect(text).toContain("`backend/src/routes/videoPlaylists.ts` | `/` | VIDEO-CREATE-02: playlists for the video app.");
});

test("--check fails naming the missing folder when a new lib folder appears, and passes after regenerating", () => {
  const root = fixture();
  expect(run(root).exitCode).toBe(0);
  mkdirSync(join(root, "backend", "src", "lib", "freshArea"));
  const stale = run(root, "--check");
  expect(stale.exitCode).toBe(1);
  const msg = stale.stdout.toString() + stale.stderr.toString();
  expect(msg).toContain("freshArea");
  expect(msg).toContain("python3 scripts/module-index.py");
  expect(run(root).exitCode).toBe(0);
  expect(run(root, "--check").exitCode).toBe(0);
});

test("--check fails naming the missing route when a new route file appears", () => {
  const root = fixture();
  expect(run(root).exitCode).toBe(0);
  writeFileSync(join(root, "backend", "src", "routes", "alarms.ts"), "// ALARMS: alarms and timers.\nexport const alarmsRoutes = new Hono();\n");
  const stale = run(root, "--check");
  expect(stale.exitCode).toBe(1);
  const msg = stale.stdout.toString() + stale.stderr.toString();
  expect(msg).toContain("alarms.ts");
  expect(msg).toContain("python3 scripts/module-index.py");
  expect(run(root).exitCode).toBe(0);
  expect(run(root, "--check").exitCode).toBe(0);
});