import { afterEach, describe, expect, test } from "bun:test";
import { createCodingSession } from "@/lib/codingSessions";
import { __resetCodingTurnsForTests, setCodingRuntime, submitTurn, turnFinished, turnState } from "@/lib/codingTurns";
import { fakeAgent } from "./codingFakes";
import { startRig, input, owner, settled } from "./codingRig";
import type { ExecChunk, ExecInput } from "@/lib/codingSandbox";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

// A repository inside the sandbox that outlives the hub: its branches live here, not in the hub's memory.
function repoSandbox() {
  const branches = new Set<string>(["main"]); let current = "main"; const log: string[] = [];
  const exec = (i: ExecInput): AsyncIterable<ExecChunk> => (async function* () {
    const a = i.argv; log.push(a.join(" "));
    if (a[0] === "git" && a[1] === "switch" && a[2] === "-c") { if (branches.has(a[3]!)) { yield { stream: "stderr", text: "fatal: a branch named already exists" }; yield { exit: 128 }; return; } branches.add(a[3]!); current = a[3]!; }
    else if (a[0] === "git" && a[1] === "switch") { if (!branches.has(a[2]!)) { yield { stream: "stderr", text: "fatal: invalid reference" }; yield { exit: 128 }; return; } current = a[2]!; }
    else if (a[0] === "git" && a[1] === "branch") { for (const b of [...branches].sort()) yield { stream: "stdout", text: `${b === current ? "*" : " "} ${b}\n` }; }
    else if (a[0] === "git" && a[1] === "rev-parse") yield { stream: "stdout", text: `${current}\n` };
    yield { exit: 0 };
  })();
  const sandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, restoreCheckpoint: async () => undefined, exec } as never;
  return { sandbox, branches, log, get current() { return current; } };
}

describe("an unattended run after the hub restarted", () => {
  test("keeps working on its branch instead of failing at git switch -c", async () => {
    rig = startRig(); const repo = repoSandbox();
    const agent = fakeAgent(); agent.autoFinish();
    setCodingRuntime({ agent: agent.agent, sandbox: repo.sandbox });
    const who = owner(); const session = createCodingSession(who, input({ mode: "unattended", confirm: "allow" }) as never);
    const first = submitTurn(who, session.id, "first"); await turnFinished(first.turn_id); await settled();
    expect(turnState(first.turn_id)).toBe("done");
    const made = [...repo.branches].filter((b) => b.startsWith("code/unattended-"));
    expect(made).toHaveLength(1);
    // The hub restarts: everything held in memory is gone, the repository inside the sandbox is not.
    __resetCodingTurnsForTests(); setCodingRuntime({ agent: agent.agent, sandbox: repo.sandbox });
    const second = submitTurn(who, session.id, "second"); await turnFinished(second.turn_id); await settled();
    expect(turnState(second.turn_id)).toBe("done");
    expect([...repo.branches].filter((b) => b.startsWith("code/unattended-"))).toEqual(made);
    expect(repo.current).toBe(made[0]!);
  });
});
