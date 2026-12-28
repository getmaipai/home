// The helper starts Pi from piArgv; the hub's sandbox starts it from a shell script. Same flags in both, or a paired computer behaves differently.
import { expect, test } from "bun:test";
import { piCommand } from "@/lib/codingPi";
import { piArgv } from "@/lib/codingPiLaunch";

test("every flag piArgv passes is in the hub's launch script", () => {
  const script = piCommand("m", false, []).join(" ");
  const argv = piArgv({ extensions: ["/x/guards.mjs"], codingTools: "/x/c.mjs", todo: "/x/todo.mjs", sessionDir: "/s", continued: true, tools: "read", systemPrompt: "p", message: "m" });
  for (const flag of argv.filter((a) => a.startsWith("--") && a !== "--")) if (flag !== "--continue") expect(script).toContain(flag);
  // The script takes `--continue` through $PI_CONTINUE.
  expect(script).toContain("$PI_CONTINUE");
  expect(argv.slice(-2)).toEqual(["--", "m"]);
});
