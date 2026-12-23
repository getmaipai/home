// HL-04 (rule 1, 2026-12-07 amendment): the `camera_events` tool, a read-only list of what Frigate detected (who or what was at
// which camera, and when). Adults only: a teen or a child never gets the tool, and a guest never does. Frigate has no sign-in,
// so the household address is a LAN-only numeric address that Home's server alone uses; the model never sees the address, a
// stream, a clip or a picture, only short text rows. Camera and label arguments are matched against a strict pattern before
// they reach the query string.
import { z } from "zod";
import type { ToolSpec } from "@/lib/llm";
import { recordToolAudit } from "@/lib/toolAudit";
import { addressLanFetch } from "@/lib/connectors/instances";
import { getHouseholdSettingValue } from "@/lib/settings";
import { FRIGATE_LOGIN_KEY, FRIGATE_URL_KEY } from "@/settings/householdServiceKeys";
import { createFrigateSession } from "@/lib/perception/frigateSession";
import { runTaint } from "@/lib/accounts/taint";
import { householdCell, householdFail, householdOk, householdSurfaceOk, spendHouseholdCall, type HouseholdGateInput, type HouseholdRun, type HouseholdRunInput, type HouseholdTool } from "./registry";
import { isAdultBand } from "@/lib/audience";

export const CAMERA_TOOL_ID = "camera_events";
export const CAMERA_ACTIONS = ["cameras", "events"] as const;
export const CAMERA_QUERY_BUDGET = 4;
const ROWS = 20;
const NAME = /^[A-Za-z0-9_-]{1,40}$/;
const ADULT_ROLES = new Set(["owner", "admin", "adult"]);

export type CameraDeps = {
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
  url?: () => unknown;
  audit?: typeof recordToolAudit;
  now?: () => number;
};
let deps: CameraDeps = {};
/** Test hook: replace the network, the address setting, the audit writer and the clock. Pass null to restore. */
export function __setCameraDepsForTests(next: CameraDeps | null): void { deps = next ?? {}; }
const address = (): unknown => (deps.url ?? (() => getHouseholdSettingValue(FRIGATE_URL_KEY)))();
const lanDeps = () => (deps.fetch === undefined ? {} : { fetch: deps.fetch });

/** The offer gate: an adult (owner, admin or adult role AND the adult band) on a written turn, with the Frigate address set. */
export function cameraEventsAllowed(input: HouseholdGateInput): boolean {
  if (!householdSurfaceOk(input) || !isAdultBand(input.band) || !ADULT_ROLES.has(input.actor.role)) return false;
  return addressLanFetch("frigate", address(), lanDeps()).ok;
}

const Args = z.object({
  action: z.enum(CAMERA_ACTIONS),
  camera: z.string().max(40).optional(),
  label: z.string().max(20).optional(),
  from: z.string().max(25).optional(),
  to: z.string().max(25).optional(),
}).strict();

export function cameraEventsToolSpec(): ToolSpec {
  return {
    id: CAMERA_TOOL_ID,
    description: "List what the home cameras detected (who or what was where, and when). Text only: no live view, clips or pictures. For adults.",
    args: { type: "object", required: ["action"], properties: {
      action: { type: "string", enum: [...CAMERA_ACTIONS] },
      camera: { type: "string", maxLength: 40, description: "a camera name from the cameras list" },
      label: { type: "string", maxLength: 20, description: "person, car, dog, package" },
      from: { type: "string", maxLength: 25, description: "ISO date or date-time, default 24 hours ago" },
      to: { type: "string", maxLength: 25, description: "ISO date or date-time, default now" },
    }, additionalProperties: false },
  };
}

type FrigateEvent = { camera?: unknown; label?: unknown; sub_label?: unknown; start_time?: unknown; end_time?: unknown; top_score?: unknown; zones?: unknown; has_snapshot?: unknown };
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
  if (!cameraEventsAllowed({ actor: input.actor, band: input.band, surfaceClass: "written", spoken: false, bare: false })) return refuse("Camera events are not available for this speaker.", "found_nothing");
  if ((args.camera !== undefined && !NAME.test(args.camera)) || (args.label !== undefined && !NAME.test(args.label))) return refuse("I do not know that camera or label. Ask for the cameras first.", "bad_arguments");
  if (!spendHouseholdCall(input.run, CAMERA_TOOL_ID, CAMERA_QUERY_BUDGET)) return refuse("I have used my camera lookups for this question. Ask again to look further.", "unavailable", "failed");

  const session = createFrigateSession({ url: () => String(address() ?? ""), login: () => String(getHouseholdSettingValue(FRIGATE_LOGIN_KEY) ?? ""), http: deps.fetch ? async (path, init) => { const conn = addressLanFetch("frigate", address(), { ...lanDeps(), withHeaders: true }); if (!conn.ok) return { ok: false, status: 0 }; const r = await conn.lanFetch(path, init); return r.ok ? { ...r, headers: r.headers } : r; } : undefined });
  const conn = addressLanFetch("frigate", address(), lanDeps());
  if (!conn.ok) return refuse("I could not reach the camera server. Check its address in Settings.", "unavailable", "failed");
  const down = () => refuse("I could not read the camera server.", "unavailable", "failed");
  const getJson = async (path: string): Promise<unknown | null> => {
    const result = await session.request(path, { headers: { accept: "application/json" } });
    const status = result.status ?? 0;
    if (!result.ok || status < 200 || status >= 300 || result.truncated) return null;
    try { return JSON.parse(result.text ?? ""); } catch { return null; }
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
  const events = await getJson(`/api/events?${query}`);
  if (!Array.isArray(events)) return down();
  const rows = (events as FrigateEvent[]).slice(0, ROWS).map((event, index) => ({
    n: `e${index + 1}`, at: typeof event.start_time === "number" ? stamp(event.start_time) : "", camera: householdCell(typeof event.camera === "string" && NAME.test(event.camera) ? pretty(event.camera) : "camera", 40),
    what: householdCell(typeof event.sub_label === "string" && event.sub_label !== "" ? `${event.label} (${event.sub_label})` : event.label, 40),
    score: typeof event.top_score === "number" ? Math.round(event.top_score * 100) : null,
    zones: Array.isArray(event.zones) ? event.zones.filter((zone): zone is string => typeof zone === "string" && NAME.test(zone)).map(pretty).slice(0, 3) : [],
  }));
  if (rows.length === 0) return done({ outcome: householdOk(CAMERA_TOOL_ID, input.callId, "No events in that time.", safeAction, { rows: [], taint }) }, true, 0);
  const lines = rows.map((row) => `${row.n} ${row.at} ${row.camera}: ${row.what}${row.score === null ? "" : ` ${row.score}%`}${row.zones.length ? ` in ${row.zones.join(", ")}` : ""}`);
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
