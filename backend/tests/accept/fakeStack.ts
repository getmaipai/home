// A stand-in MaiPai Stack: a real HTTP server the hub is pointed at with engines.stack.url. It reports chat as ready and forwards chat
// completions to the spec's stub llama server, which records every request. Any other path is recorded and answered 404, so a new gate
// learns from `unknown()` which Stack calls its flow makes and adds a canned answer for each.
import { startStubLlmServer, type StubLlmServerHandle } from "@maipai/spec/llm/ts/stubServer.js";

export class FakeStack {
  readonly paths: string[] = [];
  private server: ReturnType<typeof Bun.serve>;
  private llm: StubLlmServerHandle;
  readonly url: string;

  constructor(reply: () => string = () => "I can tell you about myself.", extra: (path: string, req: Request) => Response | undefined = () => undefined) {
    this.llm = startStubLlmServer(0, { scriptedChatReply: () => reply() });
    const llm = this.llm;
    this.server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        this.paths.push(`${req.method} ${path}`);
        const made = extra(path, req);
        if (made) return made;
        if (path.endsWith("/roles")) return Response.json({ roles: [{ id: "chat", label: "Chat", state: { state: "ready" } }] });
        if (path.endsWith("/chat/completions")) return fetch(llm.url + "/v1/chat/completions", { method: "POST", headers: req.headers, body: await req.text() });
        return Response.json({ error: "the stand-in Stack has no answer for " + path }, { status: 404 });
      },
    });
    this.url = `http://127.0.0.1:${this.server.port}`;
  }

  /** Every request the model got, as the model's server saw it. */
  requests() { return this.llm.requests(); }
  unknown() { return this.paths.filter((p) => !/\/roles$|chat\/completions$/.test(p)); }
  async stop() { this.server.stop(true); await this.llm.stop(); }
}
