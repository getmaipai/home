import { expect, test } from "bun:test";
import type { StackEngineInfo } from "@/lib/api";
import { engineGroups, enginePlainName } from "./enginesView";

// PAR6b: Settings > Stack > Engines shows this computer's engines only, one card per engine with a plain name, never raw build ids.
const engine = (over: Partial<StackEngineInfo>): StackEngineInfo => ({
  id: "x", name: "uv", label: "uv (macOS, Apple Silicon), 0.12.17", platform: "darwin", arch: "arm64", verified: true, installed: true, matchesThisMachine: true,
  running: null, currentTag: "0.12.17", newestTag: "0.12.17", current: true, notCurrent: false, needsRestart: false, state: "current", stateReason: null,
  directory: "/d", roleState: "installed", roleReason: null, update: null, ...over,
});

test("builds for other platforms are not shown", () => {
  const groups = engineGroups([engine({}), engine({ id: "l", label: "uv (Linux, x64), 0.12.17", platform: "linux", arch: "x64", matchesThisMachine: false })]);
  expect(groups).toHaveLength(1);
  expect(groups[0]!.engine.platform).toBe("darwin");
});

test("rows of the same engine collapse to one card, preferring an installed running one, and the others become detail lines", () => {
  const groups = engineGroups([
    engine({ id: "src", name: "comfyui", label: "ComfyUI v0.36.0 source (the same archive on every platform)", installed: false }),
    engine({ id: "env", name: "comfyui", label: "comfyui v0.36.0, an environment the Stack assembles through uv", installed: true, running: "p1" }),
  ]);
  expect(groups).toHaveLength(1);
  expect(groups[0]!.engine.id).toBe("env");
  expect(groups[0]!.variants).toBe(2);
});

test("plain names drop build ids, licences and 'an environment the Stack assembles'", () => {
  expect(enginePlainName("SAM 2.1 source, Apache-2.0")).toBe("SAM 2.1");
  expect(enginePlainName("gguf-parser-go (macOS, Apple Silicon), v0.26.4")).toBe("gguf-parser-go");
  expect(enginePlainName("llama-server (macOS, Apple Silicon, Metal), build b12589")).toBe("llama-server");
  expect(enginePlainName("ComfyUI v0.36.0 source (the same archive on every platform)")).toBe("ComfyUI");
  expect(enginePlainName("beats 1.0.0, an environment the Stack assembles through uv")).toBe("beats");
  expect(enginePlainName("Splash chat (macOS 26.4 or later, Apple silicon M3 or newer), 1.7.5")).toBe("Splash chat");
});
