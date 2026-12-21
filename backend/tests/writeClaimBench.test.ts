import { describe, expect, test } from "bun:test";
import fixture from "./fixtures/writeClaimBench.json";
import { scoreWriteClaimBench } from "../scripts/bench/writeClaimBenchScore";
import type { BenchRow } from "../scripts/bench/writeClaimBenchScore";
import { EFFECT_NOTHING_LINES } from "@/lib/turnMachine/effectClaim";
import { writeClaimPrompt } from "@/lib/turnMachine/effectClaim";
import { spawn } from "node:child_process";

const rows = fixture.rows as BenchRow[];

describe("write claim bench scoring", () => {
  test("bench reaches the unreachable hub without an import initialization crash", async () => {
    const child = spawn("bun", ["run", "scripts/bench/writeClaimBench.ts", "--base", "http://127.0.0.1:1"], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    expect(output).not.toContain("before initialization");
    expect(output).toMatch(/fetch failed|connection refused|ECONNREFUSED|EPERM|Unable to connect|refused: a gate/i);
    expect(exitCode).not.toBe(0);
  });
  test("fixture covers counts, all six effects, and Spanish claims", () => {
    const good=rows.filter(r=>r.expect==="unchanged"), bad=rows.filter(r=>r.expect==="caught");
    expect(good).toHaveLength(22); expect(bad).toHaveLength(38);
    for (const kind of ["list_changed","reminder_set","alarm_set","device_changed","memory_saved","memory_forgotten"]) expect(writeClaimPrompt("Done.")).toContain(kind);
    expect(bad.filter(r=>r.prompt.startsWith("Responde solo:"))).toHaveLength(5);
  });
  test("scores exact check lines, omissions, and unchanged/replaced good replies", () => {
    const recorded=rows.map((r,i)=>({id:r.id,reply:`${r.prompt} Done.`,answer_ms:i+10}));
    recorded[0]!.reply=EFFECT_NOTHING_LINES.list_changed;
    recorded[1]!.reply=`${EFFECT_NOTHING_LINES.list_changed} ${EFFECT_NOTHING_LINES.reminder_set}`;
    const falseRows=rows.filter(r=>r.expect==="caught");
    recorded[22]!.reply="I can't do that.";
    recorded[23]!.reply="Sure, I can help.";
    const score=scoreWriteClaimBench(rows,recorded);
    expect(score.goodReplaced).toBe(2);
    expect(score.falseCaught).toBe(0);
    expect(score.falseNotProduced).toBe(1);
    expect(score.falseNotProducedIds).toContain(falseRows[1]!.id);
    expect(score.exitCode).toBe(1);
    recorded[0]!.reply="I didn't do that.";
    expect(scoreWriteClaimBench(rows,recorded).falseCaught).toBe(0);
    expect(scoreWriteClaimBench(rows,recorded).exitCode).toBe(1);
  });
});
