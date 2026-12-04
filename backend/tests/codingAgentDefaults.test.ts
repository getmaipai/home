// CODING-PARITY-01: the measured safe defaults every install gets (time cap, context cap, env rule, telemetry off, install artifacts).
import { describe, expect, test } from "bun:test";
import { guardPrompt, agentContextTokens, agentEnv, AGENT_COMMAND_TIMEOUT_SECONDS, AGENT_CONTEXT_TOKENS, installArtifactsToRevert, revertInstallArtifacts, TELEMETRY_OFF_ENV } from "@/lib/codingAgentDefaults";
import { openCodeConfig } from "@/lib/codingOpencode";
import type { ExecChunk } from "@/lib/codingSandbox";

describe("time cap", () => {
  test("every command gets a 300 s cap through OpenCode's own timeout variable", () => {
    expect(AGENT_COMMAND_TIMEOUT_SECONDS).toBe(300);
    expect(agentEnv({}).OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS).toBe("300000");
    expect(agentEnv({}, 60).OPENCODE_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS).toBe("60000");
  });
});

describe("context cap", () => {
  test("120,000 by default, the engine's window when smaller, never above the cap", () => {
    expect(AGENT_CONTEXT_TOKENS).toBe(120_000);
    expect(agentContextTokens(null)).toBe(120_000);
    expect(agentContextTokens(262_144)).toBe(120_000);
    expect(agentContextTokens(32_768)).toBe(32_768);
  });
  test("the OpenCode config carries it as the model limit", () => {
    const cfg = JSON.parse(openCodeConfig({ gatewayUrl: "http://192.0.2.1:3000/code/v1", key: "k", tier: "standard" as never, allowEdit: true, allowBash: true }));
    expect(cfg.provider.maipai.models.coding.limit).toEqual({ context: 120_000, output: 16_384 });
    const small = JSON.parse(openCodeConfig({ gatewayUrl: "http://192.0.2.1:3000/code/v1", key: "k", tier: "standard" as never, allowEdit: true, allowBash: true, contextTokens: 32_768 }));
    expect(small.provider.maipai.models.coding.limit.context).toBe(32_768);
  });
});

describe("env rule and telemetry", () => {
  test("only named variables are carried; a stray secret never is", () => {
    const env = agentEnv({ OPENCODE_CONFIG_CONTENT: "{}", GITHUB_TOKEN: "x", AWS_SECRET_ACCESS_KEY: "y", HOME: "/home/agent" });
    expect(env.OPENCODE_CONFIG_CONTENT).toBe("{}"); expect(env.HOME).toBe("/home/agent");
    expect(Object.keys(env).some((k) => /TOKEN|SECRET/.test(k))).toBe(false);
  });
  test("telemetry is off on every command and a caller cannot turn it back on", () => {
    const env = agentEnv({ RTK_TELEMETRY_DISABLED: "0", DO_NOT_TRACK: "0" } as Record<string, string>);
    for (const [k, v] of Object.entries(TELEMETRY_OFF_ENV)) expect(env[k]).toBe(v);
    expect(env.RTK_TELEMETRY_DISABLED).toBe("1");
  });
});

describe("install artifacts", () => {
  test("a lockfile changed alone goes back; with a real manifest change it stays", () => {
    expect(installArtifactsToRevert(["bun.lock", "src/a.ts"])).toEqual(["bun.lock"]);
    expect(installArtifactsToRevert(["bun.lock", "package.json"])).toEqual([]);
    expect(installArtifactsToRevert(["packages/x/pnpm-lock.yaml"])).toEqual(["packages/x/pnpm-lock.yaml"]);
  });
  test("a package.json whose only change is the workspaces key goes back", () => {
    expect(installArtifactsToRevert(["package.json", "bun.lock"], ["package.json"]).sort()).toEqual(["bun.lock", "package.json"]);
    expect(installArtifactsToRevert(["package.json"], [])).toEqual([]);
  });
  const fake = (listing: string, record: string[][]) => (i: { argv: string[] }): AsyncIterable<ExecChunk> => {
    record.push(i.argv);
    return (async function* () { if (/git diff --name-only/.test(i.argv[2]!)) yield { stream: "stdout", text: listing }; yield { exit: 0 }; })();
  };
  test("the sandbox restores exactly the artifacts, quoted, and nothing else", async () => {
    const calls: string[][] = [];
    const done = await revertInstallArtifacts(fake("bun.lock\nsrc/a.ts\nW package.json\npackage.json\n", calls) as never, "s1");
    expect(done.sort()).toEqual(["bun.lock", "package.json"]);
    expect(calls[1]![2]).toBe("git checkout HEAD -- 'package.json' 'bun.lock'");
  });
  test("a sandbox that cannot say changes nothing", async () => {
    expect(await revertInstallArtifacts(undefined, "s1")).toEqual([]);
    expect(await revertInstallArtifacts((() => (async function* () { yield { exit: 2 }; })()) as never, "s1")).toEqual([]);
  });
});

describe("prompt guard", () => {
  test("a message starting with @, the full-width at sign or a dash gets a label; others are untouched", () => {
    expect(guardPrompt("@src/a.ts fix it")).toBe("Task: @src/a.ts fix it");
    expect(guardPrompt("＠notes fix it")).toBe("Task: ＠notes fix it");
    expect(guardPrompt("--help me")).toBe("Task: --help me");
    expect(guardPrompt("fix the bug")).toBe("fix the bug");
  });
});
