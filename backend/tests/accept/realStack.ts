// The Stack's own picture, video and language code, run from source in its own process, for the routes no stand-in can prove. Only these routes
// answer; nothing here touches an installed Stack. The picture model is read from the scratch weights folder, as the face tests do.
import { rmSync, writeFileSync, mkdtempSync, existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const STACK = process.env.STACK_DIR ?? join(homedir(), "Developer/github.com/getmaipai/stack");
const MODEL = process.env.PICTURE_MODEL ?? join(homedir(), "scratch/maipai-weights/live-logo/stackdata/models/hub/models--onnx-community--dinov2-base/snapshots/31ef06cac16d5d301c5930d147002a058c85a5e4/onnx/model.onnx");

const SERVER = `
import { OpenAPIHono } from "@hono/zod-openapi";
import { placeRoutes } from "@/routes/place";
import { readTextRoutes } from "@/routes/readText";
import { videoSplitRoutes } from "@/routes/videoSplit";
import { withDetectedLanguage } from "@/routes/v1";
import { placeService } from "@/place/place";
(placeService as any).deps.modelPath = () => process.env.SLICE_MODEL!;
const app = new OpenAPIHono();
app.route("/v1", placeRoutes as never); app.route("/v1", readTextRoutes as never); app.route("/v1", videoSplitRoutes as never);
// The words come from the caller (no speech model here); which language they are in is the Stack's own code.
app.post("/v1/audio/transcriptions", (c) => withDetectedLanguage(Response.json({ text: c.req.query("text") ?? "" }), true));
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 120, fetch: app.fetch });
console.log("ready " + server.port);
`;

export async function startRealStack(): Promise<{ url: string; stop(): void }> {
  const backend = join(STACK, "backend");
  if (!existsSync(backend)) throw new Error(`No Stack source at ${backend}. Set STACK_DIR to a Stack checkout.`);
  if (!existsSync(MODEL)) throw new Error(`No picture model at ${MODEL}. Set PICTURE_MODEL to a dinov2-base model.onnx.`);
  const script = join(backend, `.accept-slice-${process.pid}.tmp.ts`);
  writeFileSync(script, SERVER);
  const data = mkdtempSync(join(tmpdir(), "stack-slice-"));
  const child = Bun.spawn(["bun", script], { cwd: backend, env: { ...process.env, STACK_DATA_DIR: data, SLICE_MODEL: MODEL }, stdout: "pipe", stderr: "inherit" });
  const reader = child.stdout.getReader();
  let out = "";
  while (!/ready \d+/.test(out)) {
    const { value, done } = await reader.read();
    if (done) throw new Error("The Stack source server stopped before it was ready. Its error is above.");
    out += new TextDecoder().decode(value);
  }
  return {
    url: `http://127.0.0.1:${/ready (\d+)/.exec(out)![1]}`,
    stop() { child.kill(); rmSync(script, { force: true }); rmSync(data, { recursive: true, force: true }); },
  };
}

/** Sends a request on to the real Stack and keeps what came back, so a test can say what the route itself answered. */
export async function forward(url: string, path: string, req: Request, seen: Array<{ path: string; status: number; body: any }>): Promise<Response> {
  const res = await fetch(url + path, { method: "POST", headers: { "content-type": req.headers.get("content-type") ?? "" }, body: await req.arrayBuffer() });
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  seen.push({ path, status: res.status, body });
  return new Response(text, { status: res.status, headers: { "content-type": "application/json" } });
}
