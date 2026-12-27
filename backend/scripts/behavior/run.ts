import "../../../scripts/runTemp";
// OPS-11: runs the fixed behavior turns (checks.ts) through the real turn
// route of a throwaway Home with the demo household, against the Stack that
// is already running (its pinned chat model; this script starts no engine).
// Use `bash scripts/behavior-check.sh run-now`, which adds the memory guard
// and the job launcher.
//
// Writes <out>/result-<stamp>.json and <out>/last.json (the baseline the next
// run compares with). Exit 0: every turn passed. 1: a turn failed. 3: the run
// could not be judged (hub, Stack or a turn request broke).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reserveFreePort } from "../../tests/fixtures/reserveFreePort";
import { waitForBackendPort } from "../../../scripts/screenshotRuntime";
import { seedDemoHousehold } from "../../../scripts/seed";
import { BEHAVIOR_TURNS, compareRuns, judgeTurn, type Baseline, type BehaviorState, type TurnResult } from "./checks";

const BACKEND_DIR = join(import.meta.dir, "..", "..");
const STACK_URL = (process.env.MAIPAI_BEHAVIOR_STACK_URL ?? "http://127.0.0.1:8770").replace(/\/$/, "");
const OUT = process.env.MAIPAI_BEHAVIOR_DATA ?? join(BACKEND_DIR, "..", "data-scratch", "behavior");
const SECRET = "correcthorsebattery";
const TURN_TIMEOUT_MS = 5 * 60_000;

async function chatModel(): Promise<string> {
  const response = await fetch(`${STACK_URL}/stack/v1/roles`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`the Stack answered ${response.status} at ${STACK_URL}/stack/v1/roles; start it, then run again`);
  const roles = (await response.json()) as { roles: { id: string; model: { id: string } | null }[] };
  return roles.roles.find((role) => role.id === "chat")?.model?.id ?? "unknown";
}

async function call(base: string, path: string, cookie: string, body?: unknown, timeoutMs = 30_000): Promise<any> {
  const send = () => fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { cookie, origin: base, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  let response = await send();
  // The hub limits how fast one person may send turns; wait it out rather than count it as a result.
  for (let tries = 0; response.status === 429 && tries < 8; tries++) {
    await Bun.sleep(15_000);
    response = await send();
  }
  if (!response.ok) throw new Error(`${path} answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return response.json();
}

async function snapshot(base: string, cookie: string): Promise<BehaviorState> {
  const [lists, comingUp, alarms, memories] = await Promise.all(
    ["/api/lists", "/api/coming-up", "/api/alarms", "/api/memory"].map((path) => call(base, path, cookie)),
  );
  return {
    listItems: (lists as { items: { text: string; done: boolean }[] }[]).flatMap((list) => list.items.filter((i) => !i.done).map((i) => i.text)),
    comingUp,
    alarms,
    memories: (memories as unknown[]).map((record) => JSON.stringify(record)),
  };
}

/** One message; when nothing was written yet and the reply asks a question, one "Yes." answers it. */
async function turnReply(base: string, cookie: string, text: string, wrote: () => Promise<boolean>): Promise<string> {
  const conversation = await call(base, "/api/conversations", cookie, {});
  const conversation_id = conversation.id ?? conversation.conversation?.id;
  const send = async (message: string): Promise<string> => {
    const value = await call(base, "/api/turn", cookie, { surface: "chat", text: message, conversation_id }, TURN_TIMEOUT_MS);
    return String(value?.reply?.text ?? "");
  };
  const reply = await send(text);
  if (!reply.includes("?") || (await wrote())) return reply;
  return send("Yes.");
}

async function main(): Promise<number> {
  const model = await chatModel();
  const dataDir = mkdtempSync(join(tmpdir(), "maipai-home-behavior-"));
  const backend = Bun.spawn({
    cmd: ["bun", "run", "src/index.ts"],
    cwd: BACKEND_DIR,
    env: {
      ...process.env,
      MAIPAI_TEST_ALLOW_MULTIPLE_HUBS: "1",
      MAIPAI_ALLOW_LIVE_STACK: "1",
      MAIPAI_MDNS: "off",
      MAIPAI_LAN_EXPOSURE: "loopback",
      PORT: "0",
      MAIPAI_DATA_DIR: dataDir,
      MAIPAI_BACKUP_DIR: join(dataDir, "backups"),
      MAIPAI_KEYSTORE_BACKEND: "file",
      MAIPAI_TTS_DISABLE_SPAWN: "1",
      MAIPAI_KIWIX_PORT: String(reserveFreePort()),
      MAIPAI_WYOMING_PORT: "0",
      MAIPAI_BACKGROUND_URL: "http://127.0.0.1:1",
      MAIPAI_LLAMA_SERVER_URL: "",
      MAIPAI_EMBED_URL: "",
    },
    stdout: "pipe",
    stderr: "ignore",
  });
  const results: TurnResult[] = [];
  try {
    const out = backend.stdout;
    if (!out || typeof out === "number") throw new Error("the private Home gave no output");
    const port = await waitForBackendPort(out, 60_000);
    if ([3000, 8787].includes(port)) throw new Error(`the private Home bound the protected port ${port}`);
    const base = `http://127.0.0.1:${port}`;
    const seeded = await seedDemoHousehold({ baseUrl: base, dataDir, secret: SECRET, stackUrl: STACK_URL, searxngUrl: null, homePlace: null });
    const login = await fetch(`${base}/api/auth/verify-secret`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ personId: seeded.people.sage, secret: SECRET }),
    });
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    if (!login.ok || !cookie) throw new Error(`demo sign-in failed: ${login.status}`);
    for (const turn of BEHAVIOR_TURNS) {
      let row: TurnResult;
      try {
        const before = await snapshot(base, cookie);
        const reply = await turnReply(base, cookie, turn.text, async () => turn.wrote?.(before, await snapshot(base, cookie)) === true);
        row = judgeTurn(turn, before, await snapshot(base, cookie), reply);
      } catch (error) {
        row = { id: turn.id, status: "error", reason: (error as Error).message, reply: "" };
      }
      results.push(row);
      console.log(`[${row.status.toUpperCase()}] ${row.id}: ${row.reason || "ok"}\n  reply: ${row.reply.replace(/\s+/g, " ").slice(0, 200)}`);
    }
  } finally {
    backend.kill("SIGTERM");
    const exited = await Promise.race([backend.exited.then(() => true), Bun.sleep(15_000).then(() => false)]);
    if (!exited) backend.kill("SIGKILL");
    rmSync(dataDir, { recursive: true, force: true });
  }

  mkdirSync(OUT, { recursive: true });
  const lastPath = join(OUT, "last.json");
  const last: Baseline = existsSync(lastPath) ? JSON.parse(readFileSync(lastPath, "utf8")).baseline : {};
  const { regressed, baseline } = compareRuns(last, results);
  const sha = Bun.spawnSync({ cmd: ["git", "rev-parse", "HEAD"], cwd: BACKEND_DIR }).stdout.toString().trim();
  const count = (status: TurnResult["status"]) => results.filter((r) => r.status === status).length;
  const record = { at: new Date().toISOString(), sha, model, passed: count("pass"), failed: count("fail"), errors: count("error"), regressed, baseline, results };
  writeFileSync(join(OUT, `result-${record.at.replace(/[:.]/g, "-")}.json`), JSON.stringify(record, null, 2));
  writeFileSync(lastPath, JSON.stringify(record, null, 2));
  console.log(`\nbehavior check (${model}, ${sha.slice(0, 9)}): ${record.passed} passed, ${record.failed} failed, ${record.errors} errors`);
  console.log(regressed.length ? `passed before, fails now: ${regressed.join(", ")}` : "passed before, fails now: none");
  if (record.errors || !results.length) return 3;
  return record.failed ? 1 : 0;
}

process.exit(await main().catch((error) => {
  console.error(`behavior check could not run: ${(error as Error).message}`);
  return 3;
}));
