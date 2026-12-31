// RECOG-05: the doors to recognize() for robots, the app and outside agents on the home network
// (docs/design/recognition-service-2026-12-22.md section 1). Pictures stay in memory; nothing here is stored or logged.
import { robotMuted } from "@/lib/robotQuiet";
import { createRoute, z } from "@hono/zod-openapi";
import { createMiddleware } from "hono/factory";
import { bodyLimit } from "hono/body-limit";
import { getCookie } from "hono/cookie";
import type { Context } from "hono";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { RecognitionRequest } from "@maipai/spec/gen/ts/recognition-request.js";
import type { RecognitionRequest as Request } from "@maipai/spec/gen/ts/recognition-request.js";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireApiKey, requireAuth, resolveSessionDeviceId } from "@/middleware/auth";
import { getDeviceById } from "@/lib/devices";
import { keyOriginOf } from "@/lib/apiKeys";
import { getClientIp } from "@/lib/secretThrottle";
import { audienceBand, isAdultRole, isGuestRole } from "@/lib/audience";
import { recognize } from "@/lib/perception/recognize";
import { robotSource } from "@/lib/perception/intake";
import { recentFrigateRecognitions } from "@/lib/perception/frigateMqtt";
import type { AppEnv, PersonRow } from "@/types";

type Deps = { recognize: typeof recognize; recent: typeof recentFrigateRecognitions };
let deps: Partial<Deps> = {};
/** Test hook: stand in for recognize() and the recent ring. */
export function __setPerceptionDepsForTests(next: Partial<Deps> | null): void { deps = next ?? {}; }
const runRecognize = (...args: Parameters<typeof recognize>) => (deps.recognize ?? recognize)(...args);
const recent = () => (deps.recent ?? recentFrigateRecognitions)().slice(-50).reverse();

export const MAX_PICTURE_BYTES = 4 * 1024 * 1024;
const WANT = ["objects", "people", "vehicles", "plates", "packages", "carriers"] as const;
const isAdult = (person: PersonRow) => !isGuestRole(person.role) && isAdultRole(person.role) && audienceBand(person) === "adult";
/** Refuses an oversized body before it is buffered: the picture limit plus room for the form and the request JSON. */
const capBody = bodyLimit({ maxSize: MAX_PICTURE_BYTES + 256 * 1024, onError: (c) => c.json({ error: "The picture is over 4 MB. Send a smaller JPEG." }, 413) });
const isJpeg = (b: Uint8Array) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

type Caller = { surface: "chat" | "robot" | "agent"; person: PersonRow; deviceId?: string };

/** Who is calling: a perception API key (agent), a paired robot's device session (robot) or a signed-in adult (chat). */
function callerOf(c: Context<AppEnv>): Caller | { refuse: string } {
  const person = c.get("person");
  if (c.get("apiKey")) return isAdult(person) ? { surface: "agent", person } : { refuse: "A perception key must belong to an adult. Make the key as an adult in Settings." };
  const token = getCookie(c, "session");
  const deviceId = token ? resolveSessionDeviceId(token) : null;
  if (deviceId && getDeviceById(deviceId)?.kind === "robot") return robotMuted(deviceId) ? { refuse: "This robot is muted, so Home takes no pictures from it. Turn Muted off in the robot's settings." } : { surface: "robot", person, deviceId };
  return isAdult(person) ? { surface: "chat", person } : { refuse: "Picture recognition is for adults. Ask an adult in the household to check the picture." };
}

/** Bearer means a perception API key; otherwise the ordinary signed-in session (a person or a paired robot). */
const door = createMiddleware<AppEnv>(async (c, next) =>
  c.req.header("authorization")?.startsWith("Bearer ") ? requireApiKey("perception")(c, next) : requireAuth(c, next));

/** Fixes what the caller may not choose: the surface, the asker, a robot's own source, and learn (rule I8: never from an upload). */
export function forcedRequest(parsed: Request, caller: Caller): Request {
  const source_id = caller.deviceId ? robotSource(caller.deviceId).id : parsed.source_id;
  const asker_id = caller.surface === "agent" ? null : caller.person.id;
  return { ...parsed, source_id, context: { ...parsed.context, surface: caller.surface, asker_id, learn: false } } as Request;
}

async function recognizeFor(caller: Caller, parsed: Request, bytes: Uint8Array) {
  const request = forcedRequest(parsed, caller);
  const deviceId = caller.deviceId;
  return runRecognize(request, bytes, deviceId ? { deviceIdOf: (source: string) => (source === request.source_id ? deviceId : null) } : {});
}

export const perceptionRoutes = apiRouter();
const Failure = z.object({ error: z.string() });
const fail = (description: string) => ({ content: { "application/json": { schema: Failure } }, description });

perceptionRoutes.openapi(createRoute({
  method: "post", path: "/recognize", tags: ["Perception"], summary: "Recognize one JPEG picture with the household's recognition service",
  description: "Multipart: `request` (RecognitionRequest JSON, media.kind inline) and `picture` (one JPEG, at most 4 MB). A signed-in adult, a paired robot, or a `perception` API key. Answers a RecognitionResult; the picture is kept in memory only.",
  middleware: [capBody, door] as const,
  request: { body: { required: true, content: { "multipart/form-data": { schema: z.object({ request: z.string(), picture: z.any().openapi({ type: "string", format: "binary" }) }) } } } },
  responses: { 200: { content: { "application/json": { schema: z.record(z.string(), z.unknown()) } }, description: "The RecognitionResult." }, 400: fail("The request field is missing or not a RecognitionRequest."), 403: fail("This person or key may not use recognition."), 413: fail("The picture is over 4 MB."), 415: fail("The picture is not a JPEG."), ...errorResponses({ 401: "Sign in, or send a perception API key." }) },
}), async (c) => {
  const caller = callerOf(c);
  if ("refuse" in caller) return c.json({ error: caller.refuse }, 403);
  let form: FormData;
  try { form = await c.req.formData(); } catch { return c.json({ error: "Send the request and the picture as multipart form fields named request and picture." }, 400); }
  const file = form.get("picture"), raw = form.get("request");
  if (!(file instanceof File) || typeof raw !== "string") return c.json({ error: "Include a request field (JSON) and a picture field (a JPEG)." }, 400);
  if (file.size > MAX_PICTURE_BYTES) return c.json({ error: "The picture is over 4 MB. Send a smaller JPEG." }, 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isJpeg(bytes)) return c.json({ error: "The picture is not a JPEG. Convert it to JPEG and send it again." }, 415);
  let parsed: Request;
  try { parsed = RecognitionRequest.parse(JSON.parse(raw)); } catch { return c.json({ error: "The request field is not a valid recognition request. Check it against the RecognitionRequest shape." }, 400); }
  if (parsed.media.kind !== "inline") return c.json({ error: "Only media.kind inline is accepted here. Send the picture itself in the picture field." }, 400);
  return c.json(await recognizeFor(caller, parsed, bytes) as unknown as Record<string, unknown>, 200);
});

perceptionRoutes.openapi(createRoute({
  method: "get", path: "/recent", tags: ["Perception"], summary: "The newest camera recognitions, held in memory (at most 50)",
  middleware: [door] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(z.record(z.string(), z.unknown())) } }, description: "Newest first." }, 403: fail("Only adults and perception keys may read camera results."), ...errorResponses({ 401: "Sign in, or send a perception API key." }) },
}), (c) => {
  const caller = callerOf(c);
  if ("refuse" in caller || caller.surface === "robot") return c.json({ error: "Camera results are for adults. Ask an adult in the household to check them." }, 403);
  return c.json(recent() as unknown as Record<string, unknown>[], 200);
});

/** The MCP server: two tools over the same code, for agents holding a perception key on the home network. */
function mcpServerFor(caller: Caller): McpServer {
  const server = new McpServer({ name: "maipai-home-perception", version: "1.0.0" });
  server.registerTool("recognize", {
    description: "Recognize one JPEG picture: people (never named for an agent), vehicles and plates, packages, delivery carriers, and a one-line narration.",
    inputSchema: { image_base64: z.string().min(4).max(Math.ceil(MAX_PICTURE_BYTES / 3) * 4 + 4), want: z.array(z.enum(WANT)).optional(), zone: z.string().max(80).optional() },
  }, async ({ image_base64, want, zone }) => {
    const bytes = new Uint8Array(Buffer.from(image_base64, "base64"));
    if (bytes.length > MAX_PICTURE_BYTES || !isJpeg(bytes)) return { isError: true, content: [{ type: "text", text: "Send one JPEG picture of at most 4 MB, base64 encoded." }] };
    const parsed = RecognitionRequest.safeParse({ source_id: "source-agent", media: { kind: "inline" }, context: { surface: "agent", asker_id: null, learn: false, ...(want ? { want } : {}) }, ...(zone ? { hints: { zones: [zone] } } : {}) });
    if (!parsed.success) return { isError: true, content: [{ type: "text", text: "The want list or zone is not valid. Use the listed want values and a short zone name." }] };
    return { content: [{ type: "text", text: JSON.stringify(await recognizeFor(caller, parsed.data, bytes)) }] };
  });
  server.registerTool("recent_camera_events", { description: "The newest camera recognitions held in memory, newest first (at most 50)." },
    async () => ({ content: [{ type: "text", text: JSON.stringify(recent()) }] }));
  return server;
}

export const perceptionMcpRoutes = apiRouter();
perceptionMcpRoutes.all("/", bodyLimit({ maxSize: 8 * 1024 * 1024, onError: (c) => c.json({ error: "The request is over 8 MB. Send a picture of at most 4 MB." }, 413) }), requireApiKey("perception"), async (c) => {
  if (keyOriginOf(getClientIp(c))?.place !== "home_network") return c.json({ error: "The MCP door answers on the home network only. Connect from inside the home." }, 403);
  const caller = callerOf(c);
  if ("refuse" in caller) return c.json({ error: caller.refuse }, 403);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await mcpServerFor(caller).connect(transport);
  return transport.handleRequest(c.req.raw);
});
