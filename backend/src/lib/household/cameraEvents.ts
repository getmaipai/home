// HL-04 (rule 1, 2026-12-07 amendment): the `camera_events` tool, a read-only list of what Frigate detected (who or what was at
// which camera, and when). Adults only: a teen or a child never gets the tool, and a guest never does. Frigate has no sign-in,
// so the household address is a LAN-only numeric address that Home's server alone uses; the model never sees the address, a
// stream, a clip or a picture, only short text rows. Camera and label arguments are matched against a strict pattern before
// they reach the query string.
import { z } from "zod";
import type { ToolSpec } from "@/lib/llm";
import { recordToolAudit } from "@/lib/toolAudit";
import { addressLanFetch } from "@/lib/connectors/instances";
import { frigateDefinition } from "@/lib/connectors/definitions/frigate";
import type { Connection, TestResult } from "@/lib/connectors/definitions/types";
import { getHouseholdSettingValue } from "@/lib/settings";
import { FRIGATE_LOGIN_KEY, FRIGATE_TLS_PIN_KEY, FRIGATE_URL_KEY } from "@/settings/householdServiceKeys";
import { createFrigateSession } from "@/lib/perception/frigateSession";
import { runTaint } from "@/lib/accounts/taint";
import { householdCell, householdFail, householdOk, householdSurfaceOk, spendHouseholdCall, type HouseholdGateInput, type HouseholdRun, type HouseholdRunInput, type HouseholdTool } from "./registry";
import { isAdultBand } from "@/lib/audience";

export const CAMERA_TOOL_ID = "camera_events";
export const CAMERA_ACTIONS = ["cameras", "events", "who", "describe", "search", "summary"] as const;
export const CAMERA_QUERY_BUDGET = 4;
const ROWS = 20;
const NAME = /^[A-Za-z0-9_-]{1,40}$/;
const ADULT_ROLES = new Set(["owner", "admin", "adult"]);

export type CameraDeps = {
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
  url?: () => unknown;
  audit?: typeof recordToolAudit;
  now?: () => number;
  /** Test seam: skip the LAN guard and call `fetch` with the raw address. */
  allowAnyAddress?: boolean;
  /** Frigate features the household has ("search", "summary", ...). Default none. */
  features?: () => string[];
};
let deps: CameraDeps = {};
/** Test hook: replace the network, the address setting, the audit writer and the clock. Pass null to restore. */
export function __setCameraDepsForTests(next: CameraDeps | null): void { deps = next ?? {}; }
const address = (): unknown => (deps.url ?? (() => getHouseholdSettingValue(FRIGATE_URL_KEY)))();
// INTEG-P2: the default features come from the Frigate definition's Test (what its config has turned on), cached ten minutes.
const FEATURE_TTL_MS = 600_000;
let featureCache: { at: number; list: string[] } | null = null;
let featureRefresh: Promise<string[]> | null = null;
export function __resetCameraFeaturesForTests(): void { featureCache = null; featureRefresh = null; }
/** Runs Test once against the household's Frigate and caches its features; a failed Test caches none. */
export function refreshCameraFeatures(test: (conn: Connection) => Promise<TestResult> = (conn) => frigateDefinition.test(conn)): Promise<string[]> {
  if (featureRefresh) return featureRefresh;
  const conn: Connection = { address: String(address() ?? "").replace(/\/+$/, ""), token: String(getHouseholdSettingValue(FRIGATE_LOGIN_KEY) ?? ""), pin: String(getHouseholdSettingValue(FRIGATE_TLS_PIN_KEY) ?? "") };
  featureRefresh = test(conn).then((r) => (r.ok ? r.features : [])).catch(() => []).then((list) => { featureCache = { at: (deps.now ?? Date.now)(), list }; return list; }).finally(() => { featureRefresh = null; });
  return featureRefresh;
}
const featureList = (): string[] => {
  if (deps.features) return deps.features();
  if (String(address() ?? "") === "") return [];
  if (featureCache === null || (deps.now ?? Date.now)() - featureCache.at > FEATURE_TTL_MS) void refreshCameraFeatures();
  return featureCache?.list ?? [];
};
const actionsOffered = (): string[] => CAMERA_ACTIONS.filter((a) => (a !== "search" && a !== "summary") || featureList().includes(a));
const lanDeps = () => (deps.fetch === undefined ? {} : { fetch: deps.fetch });

/** The offer gate: an adult (owner, admin or adult role AND the adult band) on a written turn, with the Frigate address set. */
export function cameraEventsAllowed(input: HouseholdGateInput): boolean {
  if (!householdSurfaceOk(input) || !isAdultBand(input.band) || !ADULT_ROLES.has(input.actor.role)) return false;
  if (deps.allowAnyAddress === true) return true;
  return addressLanFetch("frigate", address(), lanDeps()).ok;
}

const Args = z.object({
  action: z.enum(CAMERA_ACTIONS),
  camera: z.string().max(40).optional(),
  label: z.string().max(20).optional(),
  from: z.string().max(25).optional(),
  to: z.string().max(25).optional(),
  query: z.string().max(100).optional(),
}).strict();

export function cameraEventsToolSpec(): ToolSpec {
  return {
    id: CAMERA_TOOL_ID,
    description: "Answer questions about the home cameras: who was at a camera, what happened, was there a delivery, a summary of a period. Text only: no live view, clips or pictures. For adults.",
    args: { type: "object", required: ["action"], properties: {
      action: { type: "string", enum: actionsOffered() },
      camera: { type: "string", maxLength: 40, description: "a camera name from the cameras list" },
      label: { type: "string", maxLength: 20, description: "person, car, dog, package" },
      from: { type: "string", maxLength: 25, description: "ISO date or date-time, default 24 hours ago" },
      to: { type: "string", maxLength: 25, description: "ISO date or date-time, default now" },
      query: { type: "string", maxLength: 100, description: "words to search for, for the search action" },
    }, additionalProperties: false },
  };
}

type FrigateEvent = { data?: unknown; camera?: unknown; label?: unknown; sub_label?: unknown; start_time?: unknown; end_time?: unknown; top_score?: unknown; zones?: unknown; has_snapshot?: unknown };
const two = (n: number) => String(n).padStart(2, "0");
const stamp = (epochSeconds: number) => { const d = new Date(epochSeconds * 1000); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const pretty = (name: string) => name.replace(/[_-]+/g, " ");

export async function runCameraEventsTool(input: HouseholdRunInput): Promise<HouseholdRun> {
  const audit = deps.audit ?? recordToolAudit;
  const now = deps.now ?? (() => Date.now());
  const safeAction = typeof input.args.action === "string" && (CAMERA_ACTIONS as readonly string[]).includes(input.args.action) ? input.args.action : "invalid";
  const done = (run: HouseholdRun, ok: boolean, count: number): HouseholdRun => {
    audit({ personId: input.actor.id, tool: CAMERA_TOOL_ID, action: safeAction, decision: ok ? "do" : "never", band: input.band, count });
    return run;
  };
  const refuse = (line: string, kind: "bad_arguments" | "found_nothing" | "unavailable", status: "failed" | "rejected" = "rejected") =>
    done({ outcome: householdFail(CAMERA_TOOL_ID, input.callId, line, kind, status, safeAction) }, false, 0);

  const parsed = Args.safeParse(input.args);
  if (!parsed.success) return refuse("That camera request was not valid. Ask for the cameras, or for events from one.", "bad_arguments");
  const args = parsed.data;
  if ((args.action === "search" || args.action === "summary") && !featureList().includes(args.action)) return refuse("Frigate does not have that feature turned on.", "bad_arguments");
  if (!cameraEventsAllowed({ actor: input.actor, band: input.band, surfaceClass: "written", spoken: false, bare: false })) return refuse("Camera events are not available for this speaker.", "found_nothing");
  if ((args.camera !== undefined && !NAME.test(args.camera)) || (args.label !== undefined && !NAME.test(args.label))) return refuse("I do not know that camera or label. Ask for the cameras first.", "bad_arguments");
  if (!spendHouseholdCall(input.run, CAMERA_TOOL_ID, CAMERA_QUERY_BUDGET)) return refuse("I have used my camera lookups for this question. Ask again to look further.", "unavailable", "failed");

  const session = createFrigateSession({ url: () => String(address() ?? ""), login: () => String(getHouseholdSettingValue(FRIGATE_LOGIN_KEY) ?? ""), http: deps.fetch ? async (path, init) => { const conn = addressLanFetch("frigate", address(), { ...lanDeps(), withHeaders: true }); if (!conn.ok) return { ok: false, status: 0 }; const r = await conn.lanFetch(path, init); return r.ok ? { ...r, headers: r.headers } : r; } : undefined });
  const conn = addressLanFetch("frigate", address(), lanDeps());
  if (!conn.ok && deps.allowAnyAddress !== true) return refuse("I could not reach the camera server. Check its address in Settings.", "unavailable", "failed");
  const down = () => refuse("I could not read the camera server.", "unavailable", "failed");
  const call = async (path: string, init: { method?: "GET" | "POST" } = {}): Promise<{ status: number; text: string } | null> => {
    if (deps.allowAnyAddress === true && deps.fetch) {
      const r = await deps.fetch(`${String(address() ?? "").replace(/\/+$/, "")}${path}`, { ...init, headers: { accept: "application/json" } });
      return { status: r.status, text: await r.text() };
    }
    const result = await session.request(path, { ...init, headers: { accept: "application/json" } });
    if (!result.ok || result.truncated) return null;
    return { status: result.status ?? 0, text: result.text ?? "" };
  };
  const getJson = async (path: string): Promise<unknown | null> => {
    const result = await call(path);
    if (result === null || result.status < 200 || result.status >= 300) return null;
    try { return JSON.parse(result.text); } catch { return null; }
  };
  const taint = runTaint([{ source: "account" }], input.conversationTaint);

  if (args.action === "cameras") {
    const stats = await getJson("/api/stats") as { cameras?: Record<string, unknown> } | null;
    if (stats === null) return down();
    const names = Object.keys(stats.cameras ?? {}).filter((name) => NAME.test(name)).sort().slice(0, 40);
    if (names.length === 0) return done({ outcome: householdOk(CAMERA_TOOL_ID, input.callId, "No cameras are reporting.", safeAction, { rows: [], taint }) }, true, 0);
    return done({ outcome: householdOk(CAMERA_TOOL_ID, input.callId, names.map((name) => `${name} (${pretty(name)})`).join("\n"), safeAction, { rows: names.map((name) => ({ camera: name })), taint }) }, true, names.length);
  }
  const toEpoch = (value: string | undefined, fallbackMs: number): number | null => {
    if (value === undefined) return fallbackMs / 1000;
    const ms = Date.parse(value.length === 10 ? `${value}T00:00:00` : value);
    return Number.isNaN(ms) ? null : ms / 1000;
  };
  const after = toEpoch(args.from, now() - 86_400_000);
  const before = toEpoch(args.to, now());
  if (after === null || before === null || before < after) return refuse("That time range was not valid. Use dates like 2026-12-07.", "bad_arguments");
  const query = [`limit=${ROWS}`, `after=${Math.floor(after)}`, `before=${Math.ceil(before)}`, ...(args.camera ? [`cameras=${encodeURIComponent(args.camera)}`] : []), ...(args.label ? [`labels=${encodeURIComponent(args.label)}`] : [])].join("&");
  if (args.action === "summary") {
    const result = await call(`/api/review/summarize/start/${Math.floor(after)}/end/${Math.ceil(before)}`, { method: "POST" });
    if (result === null) return down();
    if (result.status === 400) return refuse("Frigate's summaries are turned off.", "unavailable");
    if (result.status < 200 || result.status >= 300) return down();
    let body: unknown = result.text;
    try { body = JSON.parse(result.text); } catch { /* plain text */ }
    const picked = typeof body === "string" ? body : typeof body === "object" && body !== null ? ["summary", "text", "content", "message"].map((k) => (body as Record<string, unknown>)[k]).find((v) => typeof v === "string") : undefined;
    const summary = householdCell(picked ?? "", 1500);
    if (summary === "") return done({ outcome: householdOk(CAMERA_TOOL_ID, input.callId, "Frigate had no summary for that time.", safeAction, { rows: [], taint }) }, true, 0);
    return done({ outcome: householdOk(CAMERA_TOOL_ID, input.callId, `Frigate's summary: ${summary}`, safeAction, { rows: [{ summary }], taint }) }, true, 1);
  }
  if (args.action === "search" && (args.query === undefined || args.query.trim() === "")) return refuse("Say what to search for.", "bad_arguments");
  const events = await getJson(args.action === "search"
    ? `/api/events/search?query=${encodeURIComponent(args.query!.trim())}&search_type=description,thumbnail${args.camera ? `&cameras=${encodeURIComponent(args.camera)}` : ""}&limit=${ROWS}`
    : `/api/events?${query}`);
  if (!Array.isArray(events)) return down();
  if (args.action === "who") {
    const named = (events as FrigateEvent[]).filter((e) => typeof e.sub_label === "string" && e.sub_label.trim() !== "" && typeof e.start_time === "number")
      .sort((a, b) => (b.start_time as number) - (a.start_time as number)).slice(0, ROWS);
    if (named.length === 0) return done({ outcome: householdOk(CAMERA_TOOL_ID, input.callId, "Frigate matched no one there in that time.", safeAction, { rows: [], taint }) }, true, 0);
    const whoRows = named.map((e, i) => ({ n: `e${i + 1}`, who: householdCell(e.sub_label, 40), at: stamp(e.start_time as number), camera: householdCell(typeof e.camera === "string" && NAME.test(e.camera) ? pretty(e.camera) : "camera", 40) }));
    return done({ outcome: householdOk(CAMERA_TOOL_ID, input.callId, whoRows.map((r) => `Frigate matched: ${r.who} at ${r.camera}, ${r.at}`).join("\n"), safeAction, { rows: whoRows, taint }) }, true, whoRows.length);
  }
  const rows = (events as FrigateEvent[]).slice(0, ROWS).map((event, index) => ({
    n: `e${index + 1}`, at: typeof event.start_time === "number" ? stamp(event.start_time) : "", camera: householdCell(typeof event.camera === "string" && NAME.test(event.camera) ? pretty(event.camera) : "camera", 40),
    what: householdCell(typeof event.sub_label === "string" && event.sub_label !== "" ? `${event.label} (${event.sub_label})` : event.label, 40),
    score: typeof event.top_score === "number" ? Math.round(event.top_score * 100) : null,
    note: args.action === "describe" && typeof event.data === "object" && event.data !== null && typeof (event.data as { description?: unknown }).description === "string" ? householdCell((event.data as { description: string }).description, 300) : "",
    zones: Array.isArray(event.zones) ? event.zones.filter((zone): zone is string => typeof zone === "string" && NAME.test(zone)).map(pretty).slice(0, 3) : [],
  }));
  if (rows.length === 0) return done({ outcome: householdOk(CAMERA_TOOL_ID, input.callId, "No events in that time.", safeAction, { rows: [], taint }) }, true, 0);
  const lines = rows.map((row) => `${row.n} ${row.at} ${row.camera}: ${row.what}${row.score === null ? "" : ` ${row.score}%`}${row.zones.length ? ` in ${row.zones.join(", ")}` : ""}${row.note ? ` Frigate's note: ${row.note}` : ""}`);
  return done({ outcome: householdOk(CAMERA_TOOL_ID, input.callId, lines.join("\n"), safeAction, { rows, taint }) }, true, rows.length);
}

export const cameraEventsTool: HouseholdTool = {
  id: CAMERA_TOOL_ID,
  benchRow: "camera-events-tool",
  actions: CAMERA_ACTIONS,
  readActions: CAMERA_ACTIONS,
  allowed: cameraEventsAllowed,
  spec: cameraEventsToolSpec,
  run: runCameraEventsTool,
};
