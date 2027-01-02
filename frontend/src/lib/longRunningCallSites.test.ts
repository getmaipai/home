// CHAT-15 audit: walks every real `request("/api/...")` call site in the frontend source, not the pattern list alone.
// A path whose name says it may wait on a model, a machine, a disk or the network must be exempt from the 30 s default
// (lib/longRunningPaths.ts) or sit in REVIEWED_FAST with the reason it answers at once. A new call site that fits neither fails here.
import { expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { isLongRunningPath } from "@/lib/longRunningPaths";

const MAY_WAIT = /generat|install|backup|restor|upload|import|download|transcri|clon|make|export|update|research|render|pull|stream|enroll|train|migrat|move|sync|scan|index|convert|translate|burn|job|record|synth|speak|tts|stt|film|video|music|song|image|picture|voice|embed|warm|prepare|plan|apply|run|check|fit|restart|credits/i;

/** Read by hand: each of these only reads or flips a small record, or has its own short timeout. */
const REVIEWED_FAST = new Set<string>([
  "/api/plugins/video/actions/youtube-transcribe/x", // queues the job and answers 202 at once; the transcription runs after
  "/api/plugins/audio/youtube-music/search", // one catalog page from the AI engine, well inside 30 s
  "/api/runtime-skills/usable", // reads the person's saved skills from the hub's own database
  "/api/trackers/x/rows/x/restore", // un-deletes one small row
  "/api/goals/x/restore", // un-deletes one small goal
  "/api/runtime-skills", // reads and writes small JSON files
  "/api/runtime-skills/x", // same
  "/api/runtime-skills/x/versions", // same
  "/api/runtime-skills/x/versions/x", // same
  "/api/runtime-skills/x/versions/x/restore", // same
  "/api/auth/totp/enroll", // creates a secret and a QR string
  "/api/companions/x/personality-versions/x/restore", // copies a small JSON file
  "/api/companions/x/remove", // deletes a folder of small files
  "/api/companions/warmup", // answers at once; the Stack call runs on its own with a 10 s limit
  "/api/health-checks", // reads stored results
  "/api/jobs", // lists stored jobs
  "/api/jobs/x/stop", // flips a flag
  "/api/memory/x/restore", "/api/notes/x/restore", "/api/trash/coding_session/x/restore", "/api/trash/file/x/restore", // un-delete of one record
  "/api/plugins/audio/recent-songs", // reads stored rows
  "/api/robots/hosts/x/cancel-install", "/api/robots/hosts/x/firmware-installed", "/api/robots/hosts/x/install-status", // device state flags
  "/api/scheduled-jobs", "/api/scheduled-jobs/x", "/api/scheduled-jobs/x/pause", // stored schedule rows
  "/api/setup-checklist", "/api/setup/checks/allow-tailnet", // stored list, one setting
  "/api/tts/voice", // asks for the current voice name and passes its own 3 s limit
  "/api/voice/stt/status", "/api/voice/trace", "/api/voice/voices", "/api/voice/wakewords", // stored lists and status
  "/api/jobs/x/stop",
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.tsx?$/.test(path) && !/\.test\.|[/\\]accept[/\\]/.test(path)) out.push(path);
  }
  return out;
}

function callSites(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of walk(join(import.meta.dir, ".."))) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/request(?:<[^()]*>)?\(\s*([`"'])(\/api\/[^`"']*)\1/g)) {
      found.set(m[2]!.split("?")[0]!.replace(/\$\{[^}]*\}/g, "x"), file);
    }
  }
  return found;
}

test("every call site that may wait is exempt from the 30 s default or reviewed as fast", () => {
  const sites = callSites();
  expect(sites.size).toBeGreaterThan(300);
  const unclassified = [...sites].filter(([path]) => MAY_WAIT.test(path) && !isLongRunningPath(path) && !REVIEWED_FAST.has(path)).map(([path, file]) => `${path} (${file.split("/src/")[1]})`);
  expect(unclassified).toEqual([]);
});

test("the long-running calls the app depends on are exempt", () => {
  for (const path of [
    "/api/turn/stream", "/api/turn/prewarm", "/api/library/upload", "/api/library/uploads", "/api/install/start", "/api/setup/install", "/api/backups/run", "/api/backups/x/restore",
    "/api/storage/move", "/api/updates", "/api/stack/self-update/apply", "/api/engines/models/pull", "/api/music/songs", "/api/films", "/api/videos", "/api/voice/make",
    "/api/voice/cloned/rank", "/api/reference/apply", "/api/reference/sets/x/install", "/api/transcripts", "/api/memory/export", "/api/code/import/upload", "/api/host/restart",
    "/api/companions/x/look/generate", "/api/companions/x/states/generate", "/api/health-checks/run",
  ]) expect(isLongRunningPath(path)).toBe(true);
});

test("an ordinary call still gets the default timeout", () => {
  for (const path of ["/api/conversations", "/api/people", "/api/settings", "/api/notifications"]) expect(isLongRunningPath(path)).toBe(false);
});
