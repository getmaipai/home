import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

type SessionState = "queued" | "starting" | "working" | "needs_you" | "idle" | "paused" | "done" | "failed" | "blocked" | "archived";
export interface FollowInput {
  read: () => Promise<string>;
  state: () => Promise<SessionState>;
  answer: (requestId: string) => Promise<void>;
  onFrame: (frame: any) => void;
  deadline: number;
}

/** Follows NDJSON fragments until the session settles, answering all held requests through the owner route. */
export async function followFrames(input: FollowInput): Promise<SessionState> {
  let rest = "";
  const answered = new Set<string>();
  while (Date.now() < input.deadline) {
    rest += await input.read();
    const lines = rest.split("\n"); rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const frame = JSON.parse(line); input.onFrame(frame);
      const id = frame.data?.request_id ?? frame.request_id;
      if ((frame.type === "coding_request" || frame.type === "request") && typeof id === "string" && !answered.has(id)) {
        answered.add(id); await input.answer(id);
      }
    }
    const state = await input.state();
    if (["idle", "done", "failed", "blocked", "paused", "needs_you", "archived"].includes(state)) return state;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Coding session exceeded the 10 minute cap");
}

export function formatReport(input: { steps: string[]; files: string[]; test: string; elapsedMs: number; model: string; tier: string }): string {
  return ["# CODE-01 real run", "", `Steps: ${input.steps.join(" → ")}`, `Files changed: ${input.files.join(", ") || "none"}`, `Test result: ${input.test}`, `Model/tier: ${input.model} / ${input.tier}`, `Elapsed: ${(input.elapsedMs / 1000).toFixed(1)}s`, ""].join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const value = (name: string) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
  const base = value("--base"), tokenFile = value("--token-file");
  if (!base || !tokenFile) throw new Error("Usage: bun run scripts/code-real-run.ts --base http://localhost:<port> --token-file <path> [--keep]");
  const token = readFileSync(tokenFile, "utf8").trim();
  const request = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(new URL(path, base), { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init.headers } });
    if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${response.status} ${(await response.text()).slice(0, 500)}`);
    return response;
  };
  const started = Date.now();
  const keep = args.includes("--keep");
  const me = await (await request("/api/auth/me")).json() as { id: string };
  const codingRoot = process.env.MAIPAI_CODING_ROOT?.trim() || process.env.STACK_CODING_ROOT?.trim() || join(process.cwd(), "..", "data", "coding");
  const folder = `code01-real-${Date.now().toString(36)}`;
  const projects = join(codingRoot, me.id, "projects");
  const repo = join(projects, folder);
  const steps: string[] = [];
  try {
    mkdirSync(projects, { recursive: true });
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "code01-real", type: "module", scripts: { test: "bun test" } }, null, 2));
    writeFileSync(join(repo, "src", "answer.ts"), "export const answer = () => 41;\n");
    writeFileSync(join(repo, "answer.test.ts"), 'import { expect, test } from "bun:test"; import { answer } from "./src/answer"; test("answer is correct", () => expect(answer()).toBe(42));\n');
    const git = (args: string[]) => { const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    git(["init", "-q"]); git(["config", "user.email", "code01@example.invalid"]); git(["config", "user.name", "CODE-01"]); git(["add", "."]); git(["commit", "-qm", "seed"]); steps.push("created temporary project");
    const failing = spawnSync("bun", ["test"], { cwd: repo, encoding: "utf8" });
    if (failing.status === 0) throw new Error("Seed test unexpectedly passed"); steps.push("confirmed seed test fails");
    const body = { title: "CODE-01 real run", repo: { kind: "hub_folder", path: `projects/${folder}` }, environment_id: "cenv-default", mode: "auto_edit", network: { policy: "none", hosts: [] }, mounts: [] };
    const created = await (await request("/api/code/sessions", { method: "POST", body: JSON.stringify(body) })).json() as any;
    const id = created.id;
    await request(`/api/code/sessions/${id}/messages`, { method: "POST", body: JSON.stringify({ text: "Make the failing test pass" }) }); steps.push("sent coding task");
    let cursor = 0;
    await followFrames({
      read: async () => {
        const response = await request(`/api/code/sessions/${id}/stream?after=${cursor}`);
        if (!response.body) throw new Error("Code stream returned no body");
        const reader = response.body.getReader();
        const chunk = await reader.read();
        if (chunk.done) return "";
        const text = new TextDecoder().decode(chunk.value);
        for (const line of text.split("\n")) { if (!line) continue; try { cursor = Math.max(cursor, JSON.parse(line).seq ?? cursor); } catch { /* partial NDJSON is handled by followFrames */ } }
        void reader.cancel();
        return text;
      },
      state: async () => (await (await request(`/api/code/sessions/${id}`)).json() as any).session.state,
      answer: async (requestId) => { await request(`/api/code/sessions/${id}/requests/${requestId}`, { method: "POST", body: JSON.stringify({ answer: "allow", scope: "once" }) }); },
      onFrame: () => undefined,
      deadline: Date.now() + 10 * 60_000,
    });
    steps.push("session settled");
    const session = (await (await request(`/api/code/sessions/${id}`)).json() as any).session;
    const diff = git(["diff", "--name-only"]).split("\n").filter(Boolean);
    if (!diff.length || diff.some((file) => file !== "src/answer.ts")) throw new Error(`Unexpected git diff: ${diff.join(", ")}`);
    const tested = spawnSync("bun", ["test"], { cwd: repo, encoding: "utf8" });
    if (tested.status !== 0) throw new Error(`bun test failed: ${tested.stdout}\n${tested.stderr}`);
    if (!session.changes || session.changes.files < 1 || !session.tests || session.tests.exit !== 0) throw new Error("Session did not record both changes and a passing test result");
    steps.push("verified disk diff and bun test");
    const report = formatReport({ steps, files: diff, test: "PASS (bun test)", elapsedMs: Date.now() - started, model: session.model_id ?? "unreported", tier: session.tier });
    const out = join(process.cwd(), "../data-scratch/runs"); mkdirSync(out, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-"); const path = join(out, `code01-real-${stamp}.md`); writeFileSync(path, report);
    process.stdout.write(report); process.stdout.write(`Report: ${path}\n`);
  } finally { if (!keep) rmSync(repo, { recursive: true, force: true }); }
}

if (import.meta.main) main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
