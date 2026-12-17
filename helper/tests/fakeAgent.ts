// A stand-in for the pinned agent's server (`opencode serve`), shaped as the real one answers (checked against 1.19.3). The message "two" makes it ask
// to run two commands and record what it was told; any other message makes it write into the folder, leave a child running and wait.
import { appendFileSync, writeFileSync } from "node:fs";

const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
const password = `Basic ${btoa(`opencode:${process.env.OPENCODE_SERVER_PASSWORD}`)}`;
let out: ReadableStreamDefaultController<Uint8Array> | null = null;
const event = (type: string, properties: unknown): void => out?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type, properties })}\n\n`));
const commands = ["echo one && echo two", "ls -la"];
let answered = 0;

Bun.serve({
  port, hostname: "127.0.0.1", idleTimeout: 0,
  async fetch(req) {
    if (req.headers.get("authorization") !== password) return new Response("no", { status: 401 });
    const path = new URL(req.url).pathname;
    if (path === "/event") return new Response(new ReadableStream<Uint8Array>({ start(c) { out = c; c.enqueue(new TextEncoder().encode(": up\n\n")); } }), { headers: { "content-type": "text/event-stream" } });
    if (path === "/session") return Response.json(req.method === "GET" ? [] : { id: "ses_1" });
    if (path.endsWith("/prompt_async")) {
      const body = (await req.json()) as { parts: { text: string }[] };
      if (body.parts[0]!.text.includes("two")) commands.forEach((command, i) => event("permission.asked", { id: `per_${i + 1}`, sessionID: "ses_1", permission: "bash", patterns: command.split(" && "), metadata: { command }, always: ["echo *"] }));
      else {
        writeFileSync("ran.txt", "ran\n");
        const child = Bun.spawn(["/bin/sleep", "60"]);
        writeFileSync("child.pid", `${child.pid}\n`);
        event("message.part.updated", { part: { id: "prt_1", type: "text", messageID: "m", text: "working", time: { end: 1 } } });
      }
      return new Response(null, { status: 204 });
    }
    const reply = path.match(/^\/permission\/(\w+)\/reply$/);
    if (reply) {
      appendFileSync("replies.txt", `${reply[1]} ${((await req.json()) as { reply: string }).reply}\n`);
      if (++answered === commands.length) event("session.idle", { sessionID: "ses_1" });
      return Response.json(true);
    }
    return new Response("not found", { status: 404 });
  },
});
