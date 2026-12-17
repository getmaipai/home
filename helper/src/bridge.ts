// The two loopback doors across bubblewrap's private network (--unshare-all): inside, a small program listens on the hub door's port and forwards to a
// bound socket, and takes connections from a second socket to the agent's port. Only node built-ins, so it is all the sandbox needs bound.
import { spawn } from "node:child_process";
import { connect, createServer, type NetConnectOpts, type Server } from "node:net";

export function forward(listen: { path: string } | { port: number }, to: NetConnectOpts): Promise<Server> {
  const server = createServer((from) => {
    const out = connect(to);
    const drop = (): void => { from.destroy(); out.destroy(); };
    from.on("error", drop); out.on("error", drop);
    from.pipe(out).pipe(from);
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen("path" in listen ? { path: listen.path } : { port: listen.port, host: "127.0.0.1" }, () => done(server));
  });
}

/** `bridge-in <hubPort> <hubSocket> <serverPort> <serverSocket> -- argv`: runs argv inside the sandbox and ends with its code. */
export async function bridgeIn(args: string[]): Promise<number> {
  const [hubPort, hubSocket, serverPort, serverSocket, dash, program, ...rest] = args;
  if (dash !== "--" || !program) return 2;
  await forward({ port: Number(hubPort) }, { path: hubSocket! });
  if (Number(serverPort)) await forward({ path: serverSocket! }, { port: Number(serverPort), host: "127.0.0.1" });
  const child = spawn(program, rest, { stdio: "inherit" });
  return new Promise((done) => { child.on("error", () => done(127)); child.on("close", (code) => done(code ?? 137)); });
}

/** The probe's question, asked from inside: does this port answer with the door's word. */
export function probeConnect(port: number): Promise<number> {
  return new Promise((done) => {
    const socket = connect({ port, host: "127.0.0.1" });
    let heard = "";
    const end = (code: number): void => { socket.destroy(); done(code); };
    socket.on("data", (data) => { heard += data; if (heard.startsWith("mph")) end(0); });
    socket.on("error", () => end(1));
    socket.on("close", () => end(heard.startsWith("mph") ? 0 : 1));
    socket.setTimeout(2000, () => end(1));
  });
}

export async function bridgeCommand(command: string | undefined, args: string[]): Promise<boolean> {
  if (command === "bridge-in") process.exit(await bridgeIn(args));
  if (command === "probe-connect") process.exit(await probeConnect(Number(args[0])));
  return false;
}

if (import.meta.main) await bridgeCommand(process.argv[2], process.argv.slice(3));
