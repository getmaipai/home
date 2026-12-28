// A stand-in for the pinned agent, Pi in `--mode json`: one process per round that prints JSON lines and exits. It records how it was started
// (argv and the environment it saw) in argv.json beside the project. The message "blocked" prints a blocked bash result, as the code agent's approval
// extension does, and exits 0. "fail" exits 3. Any other message writes into the folder, leaves a child running and waits to be stopped.
import { writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const message = argv[argv.lastIndexOf("--") + 1] ?? "";
writeFileSync("argv.json", JSON.stringify({ argv, env: process.env }));
const line = (value: unknown): void => { process.stdout.write(`${JSON.stringify(value)}\n`); };
if (message.includes("blocked")) {
  const command = "echo one && echo two";
  line({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", args: { command }, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool: "bash", command })}` }] } });
  process.exit(0);
}
if (message.includes("fail")) process.exit(3);
writeFileSync("ran.txt", "ran\n");
const child = Bun.spawn(["/bin/sleep", "60"]);
writeFileSync("child.pid", `${child.pid}\n`);
line({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "working" } });
setInterval(() => {}, 1000);
