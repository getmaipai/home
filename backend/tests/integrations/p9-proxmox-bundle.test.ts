import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { presetByKey, presetInstalled, presetTransport } from "@/lib/mcp/presets";
import { PROXMOX_MCP_PIN } from "@/lib/mcp/proxmoxPin";

// P9: the Proxmox MCP server (ry-ops/proxmox-mcp-server v3.1.2, MIT) is a Stack-installed Python tool.
// Home finds its console script under the Stack data folder, launches it read-only, and keeps the token off the command line.
const roots: string[] = [];
const saved = { dir: process.env.MAIPAI_STACK_DATA_DIR, bin: process.env.MAIPAI_PROXMOX_MCP_BIN, ro: process.env.PROXMOX_READ_ONLY, probe: process.env.HUB_SECRET_PROBE };
afterEach(() => {
  for (const [key, value] of [["MAIPAI_STACK_DATA_DIR", saved.dir], ["MAIPAI_PROXMOX_MCP_BIN", saved.bin], ["PROXMOX_READ_ONLY", saved.ro], ["HUB_SECRET_PROBE", saved.probe]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});
function fakeBundle(): string {
  const root = mkdtempSync(join(tmpdir(), "p9-stack-")); roots.push(root);
  const env = join(root, "engines", "proxmox-mcp", PROXMOX_MCP_PIN.version);
  mkdirSync(join(env, "venv", "bin"), { recursive: true });
  const bin = join(env, "venv", "bin", "proxmox-mcp-server");
  writeFileSync(bin, "#!/bin/sh\nexit 0\n"); chmodSync(bin, 0o755);
  writeFileSync(join(env, ".env-ready"), "");
  process.env.MAIPAI_STACK_DATA_DIR = root; delete process.env.MAIPAI_PROXMOX_MCP_BIN;
  return bin;
}

test("proxmox bundled read-only launch", () => {
  const preset = presetByKey("proxmox")!;
  process.env.MAIPAI_STACK_DATA_DIR = mkdtempSync(join(tmpdir(), "p9-empty-")); roots.push(process.env.MAIPAI_STACK_DATA_DIR);
  delete process.env.MAIPAI_PROXMOX_MCP_BIN;
  expect(presetInstalled(preset)).toBe(false);
  expect(presetTransport(preset, "pve.lan", "tok")).toBeNull();

  const bin = fakeBundle();
  expect(presetInstalled(preset)).toBe(true);
  process.env.PROXMOX_READ_ONLY = "false"; process.env.HUB_SECRET_PROBE = "hub-secret-value";
  const secret = "s3cret-token-value-1234";
  const transport = presetTransport(preset, "https://pve.lan:8007", secret, { tokenId: "ro@pve!home", tlsFingerprint: "AB:CD:EF" });
  if (!transport || transport.kind !== "stdio") throw new Error("expected a stdio launch");
  expect(transport.command).toBe(bin);
  expect(transport.args).toEqual([]);
  const env = transport.env as Record<string, string>;
  expect(env.PROXMOX_READ_ONLY).toBe("true");
  expect(env.PROXMOX_HOST).toBe("pve.lan");
  expect(env.PROXMOX_PORT).toBe("8007");
  expect(env.PROXMOX_USER).toBe("ro@pve");
  expect(env.PROXMOX_TOKEN_NAME).toBe("home");
  expect(env.PROXMOX_TOKEN_VALUE).toBe(secret);
  expect(env.PROXMOX_TLS_FINGERPRINT).toBe("AB:CD:EF");
  expect(env.HUB_SECRET_PROBE).toBeUndefined();
  expect(JSON.stringify([transport.command, transport.args])).not.toContain(secret);
  expect(PROXMOX_MCP_PIN).toMatchObject({ version: "3.1.2", licence: "MIT" });
  expect(PROXMOX_MCP_PIN.sha256).toMatch(/^[0-9a-f]{64}$/);
});
