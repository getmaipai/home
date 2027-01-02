import { z } from "zod";
import type { ToolSpec } from "@/lib/llm";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import type { PersonRow } from "@/types";
import { audienceBand, isAdultBand, isChildBand, isGuestRole, isTeenBand, stricterBand } from "@/lib/audience";
import { effectivePermissions } from "@/lib/permissions";
import { brakeFor, type BrakeMode } from "@/lib/toolBrake";
import { recordToolAudit } from "@/lib/toolAudit";
import { recordUndo, undoPropsFor, type UndoInverse } from "@/lib/toolUndo";
import { blockEnvelope } from "@/lib/packageBlocks";
import { getHouseholdSettingValue } from "@/lib/settings";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { nextHlc } from "@/lib/hlc";
import { houseInstanceLanFetch, houseLanFetch } from "./connection";
import { loadHouseRegistries } from "./cache";
import type { HouseArea, HouseEntity, HouseKind } from "./registry";
import { canRestartServer, houseAccess, visibleEntities, type EffectivePermission, type HouseActor, type HouseBand } from "./access";
import type { HouseDevice } from "./deviceAccess";
import { matchRoom, pickLooseTargets, roomQuestion } from "./looseName";
import { newHouseCallTrace, noteHouseCall, step, type HouseCallTrace } from "./callTrace";
import { parseSentenceWithHomeAssistant, type ParseResult } from "./haParse";
import { botRoomFor } from "./deviceTurn";
import { voiceGuard, type createVoiceGuard } from "./voiceGuard";
import { unlockByVoiceReady } from "./voiceTurn";
import { houseServiceCall, performHouseAction, readHouseState, performHouseServerAction, supportedActions, type HouseActionInput, type HouseActionName, type HouseActionResult, type HouseAddon, type HouseServerAction } from "./act";
import { clearHouseRegistry } from "./cache";
import { fetchEntityHistory, type HouseHistoryResult } from "./history";
import { canUseSchedules, isScheduleAction, planSchedule, runScheduleAction, SCHEDULE_ACTIONS, SCHEDULE_DO, whenShape, type ScheduleArgs } from "./scheduleTool";
import type { ScheduleDeps } from "@/lib/schedules/store";
import { performWithReadBack, type ReadBackEntry } from "./readBack";
import { HOUSE_TOOL_ID } from "./ids";
export { HOUSE_TOOL_ID } from "./ids";

const kinds = ["light", "switch", "scene", "cover", "lock", "fan", "climate", "media_player"] as const;
/** Audit rows take the action name only from this closed list; anything else the model typed is just "invalid". */
export function safeHouseAction(value: unknown): string { return typeof value === "string" && (HOUSE_ACTIONS as readonly string[]).includes(value) ? value : "invalid"; }
export const HOUSE_ACTIONS = ["find", "history", "turn_on", "turn_off", "set_brightness", "set_color", "set_speed", "open", "close", "lock", "unlock", "activate", "set_temperature", "restart_core", "restart_addon", "reboot_host", "set_room", ...SCHEDULE_ACTIONS] as const;
/** Small models often send `target` (one object, or a JSON string of it) or put area, name and kind at the top level instead of a
 * `targets` list, or say "lights" for kind. This reshapes the MODEL'S OWN ARGUMENTS into the one shape; it never reads the person's words. */
export function normalizeHouseArgs(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const input = { ...(raw as Record<string, unknown>) };
  const asObject = (value: unknown): Record<string, unknown> | null => {
    if (typeof value === "string") {
      try { const parsed = JSON.parse(value); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null; } catch { return value.trim() ? { name: value.trim() } : null; }
    }
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  };
  let targets: unknown = input.targets;
  if (typeof targets === "string") { try { targets = JSON.parse(targets); } catch { targets = asObject(targets) ? [asObject(targets)] : undefined; } }
  if (targets && !Array.isArray(targets)) targets = [targets];
  if (targets === undefined && input.target !== undefined) {
    const t = Array.isArray(input.target) ? input.target : [asObject(input.target)];
    targets = t.filter(Boolean);
  }
  if (targets === undefined && (typeof input.area === "string" || typeof input.name === "string" || typeof input.kind === "string")) {
    targets = [{ ...(typeof input.area === "string" ? { area: input.area } : {}), ...(typeof input.name === "string" ? { name: input.name } : {}), ...(typeof input.kind === "string" ? { kind: input.kind } : {}) }];
  }
  const cleaned = (Array.isArray(targets) ? targets : []).map((entry) => {
    const o = asObject(entry);
    if (!o) return entry;
    const out: Record<string, unknown> = {};
    if (typeof o.area === "string" && o.area.trim()) out.area = o.area.trim();
    if (typeof o.name === "string" && o.name.trim()) out.name = o.name.trim();
    if (typeof o.kind === "string") { const k = o.kind.trim().toLowerCase(); out.kind = (kinds as readonly string[]).includes(k.replace(/s$/, "")) ? k.replace(/s$/, "") : k; }
    return out;
  });
  const result: Record<string, unknown> = { action: input.action };
  if (Array.isArray(targets)) result.targets = cleaned;
  if (input.value !== undefined) result.value = input.value;
  if (input.rgb !== undefined) result.rgb = input.rgb;
  if (input.addon !== undefined) result.addon = input.addon;
  if (typeof input.do === "string") result.do = input.do;
  if (input.when && typeof input.when === "object" && !Array.isArray(input.when)) result.when = input.when;
  if (typeof input.instance === "string" && input.instance.trim()) result.instance = input.instance.trim();
  return result;
}

const argsShape = z.object({
  action: z.enum(HOUSE_ACTIONS),
  targets: z.array(z.object({ area: z.string().min(1).optional(), name: z.string().min(1).optional(), kind: z.enum(kinds).optional() }).strict()).max(25).optional(),
  value: z.number().finite().optional(),
  rgb: z.tuple([z.number().int().min(0).max(255), z.number().int().min(0).max(255), z.number().int().min(0).max(255)]).optional(),
  addon: z.string().min(1).max(128).optional(),
  /** SHB-03: on a bot, the person said yes to the question the last call came back with. */
  confirm: z.boolean().optional(),
  instance: z.string().min(1).max(31).optional(),
  do: z.enum(SCHEDULE_DO).optional(),
  when: whenShape.optional(),
}).strict();
const argsSchema = z.preprocess(normalizeHouseArgs, argsShape);
type HouseArgs = z.infer<typeof argsShape>;
export type HouseToolDeps = {
  /** SHB-08: Home Assistant's match-only call for a name Home could not place. Never acts. */
  parseSentence?: (sentence: string) => Promise<ParseResult>;
  /** SHB-08: the room this bot was told it is in (the room's own name), read and stored once. */
  botRoom?: { get: () => string | null; set: (name: string) => void };
  /** SHB-03: the lock guard and whether this bot may unlock by voice. */
  voice?: { guard?: ReturnType<typeof createVoiceGuard>; ready?: () => boolean };
  loadRegistry?: () => Promise<{ ok: true; areas: HouseArea[]; entities: HouseEntity[] } | { ok: false; kind: "unreachable" | "refused" | "timeout" }>;
  permissionsOf?: (personId: string) => EffectivePermission[];
  perform?: (entity: HouseEntity, action: HouseActionInput) => Promise<HouseActionResult>;
  brakeMode?: () => BrakeMode;
  neverMode?: () => boolean;
  /** SCHED-02: seams for the schedule actions (the Home Assistant connection, the zone). */
  schedule?: ScheduleDeps;
  /** INTEG-P3: reads one device's states since a moment in the past (the default goes through the house LAN connection). */
  history?: (entityId: string, since: Date) => Promise<HouseHistoryResult>;
  audit?: (input: { personId: string; tool: string; action: string; decision: string; band: string; count: number }) => void;
  undo?: (input: { personId: string; turnId?: string; tool: string; action: string; inverse: UndoInverse }, now?: Date) => { id: string; expiresAt: string };
  now?: () => Date;
  /** HOME-03: what a device shows now, asked only after a failed read-back so the line can say it. */
  readState?: (entity: HouseEntity) => Promise<import("./act").StateSnapshot | null>;
  addons?: () => Promise<HouseAddon[]>;
  serverAction?: (action: HouseServerAction, addon?: string) => Promise<{ ok: boolean; disconnected?: boolean }>;
};

const defaultLoadRegistry = loadHouseRegistries;
export { defaultLoadRegistry };
/** INTEG-P3: how far back the history action looks, and the states that read as "open" for each kind of device. */
const HISTORY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const OPEN_STATES = new Set(["open", "opening", "on", "unlocked", "unlatched", "playing", "paused", "heat", "cool"]);
const two = (n: number): string => String(n).padStart(2, "0");
const stamp = (date: Date): string => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
const serverCooldowns = new Map<string, number>();
const SERVER_COOLDOWN_MS = 60_000;
const SERVER_COOLDOWN_SCOPE = "system";
function storedCooldown(action: string): number {
  const value = db.select({ value: settingsValues.value }).from(settingsValues).where(and(eq(settingsValues.scope, SERVER_COOLDOWN_SCOPE), eq(settingsValues.key, `house.server.last:${action}`))).get()?.value;
  try { const parsed: unknown = JSON.parse(value ?? "null"); return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : 0; } catch { return 0; }
}
function setStoredCooldown(action: string, at: number): void {
  const key = `house.server.last:${action}`;
  const values = { value: JSON.stringify(at), hlc: nextHlc(), source: "hub" as const, updatedAt: new Date(at).toISOString() };
  const existing = db.select({ key: settingsValues.key }).from(settingsValues).where(and(eq(settingsValues.scope, SERVER_COOLDOWN_SCOPE), eq(settingsValues.key, key))).get();
  if (existing) db.update(settingsValues).set(values).where(and(eq(settingsValues.scope, SERVER_COOLDOWN_SCOPE), eq(settingsValues.key, key))).run();
  else db.insert(settingsValues).values({ scope: SERVER_COOLDOWN_SCOPE, key, ...values }).run();
}
async function availableAddons(deps: HouseToolDeps): Promise<HouseAddon[]> {
  if (deps.addons) return deps.addons();
  const connection = houseLanFetch();
  if (!connection.ok) return [];
  const response = await connection.lanFetch("/api/hassio/addons", { headers: { Authorization: `Bearer ${connection.token}` } });
  if (!response.ok || response.status < 200 || response.status >= 300 || response.truncated) return [];
  try {
    const parsed = JSON.parse(response.text) as { data?: { addons?: Array<{ slug?: unknown; name?: unknown }> } };
    return (parsed.data?.addons ?? []).flatMap((item) => typeof item.slug === "string" && typeof item.name === "string" && /^[a-z0-9_]+$/.test(item.slug) ? [{ id: item.slug, name: item.name }] : []);
  } catch { return []; }
}

export function houseToolSpec(ctx: { visible: HouseEntity[]; areas: HouseArea[]; actor?: HouseActor; addons?: HouseAddon[]; /** SHB-08: the turn is on a bot that holds its own lists. */ bot?: boolean; /** SHB-14: the room this bot was told it is in. */ room?: string | null }): ToolSpec {
  const areaIds = new Set(ctx.visible.flatMap((entity) => entity.area ? [entity.area] : []));
  const areaNames = [...new Set(ctx.areas.filter((area) => areaIds.has(area.id)).map((area) => area.name))].sort((a, b) => a.localeCompare(b)).slice(0, 40);
  // On a bot the speaker's role adds nothing: no server actions and no schedules, and the bot may be told its room.
  const owner = !ctx.bot && canRestartServer(ctx.actor);
  const schedules = !ctx.bot && canUseSchedules(ctx.actor);
  const actions = HOUSE_ACTIONS.filter((action) => (ctx.bot || action !== "set_room") && (owner || (!action.startsWith("restart_") && action !== "reboot_host")) && (schedules || !isScheduleAction(action)));
  // Rule 1: the argument exists only when this speaker can see more than one instance; with one it is implied.
  const instances = visibleInstances(ctx.visible);
  return {
    id: HOUSE_TOOL_ID,
    description: "Find visible home devices and scenes or control devices you are allowed to use. Always pass targets, a list of {area, name, kind}, for example {\"action\":\"turn_on\",\"targets\":[{\"area\":\"Kitchen\",\"name\":\"Ceiling\"}]}. To change a device call the action itself (turn_on, turn_off and so on) with the name the person used: Home matches their words to the device, so do not call find first. Use action find with an area to see what is there, and action history with a device name to ask when it was last opened, on or unlocked."
      + (ctx.bot ? " For a lock or a garage door the call first comes back with a yes or no question: ask it, and after the person says yes call again with the same arguments and confirm true. Never ask anyone to repeat a code and never say one." : "")
      + (ctx.bot ? " Give a room only when the person said that room. With no room said, leave area out: the robot acts in its own room. Never pick a room yourself." : "")
      + (ctx.bot ? (ctx.room ? ` This robot is in the ${ctx.room}; say so when asked which room you are in.` : " This robot has not been told which room it is in. When asked, say you do not know yet and ask which room it is.") : "")
      + (ctx.bot ? " If you asked which room you are in and the person answered, call action set_room with targets [{area: the room they said}]. When a call comes back with a question, ask the person that question in the same words." : "")
      + (schedules ? " For a device or scene at a later time or on a repeat use action schedule with do (turn_on, turn_off, set_brightness or activate) and when ({time:\"HH:MM\", days:[1..7]} or {once_at:ISO time}); list_schedules shows the speaker's own; cancel_schedule takes targets. Reminders and timers use remind and timer." : ""),
    args: { type: "object", required: schedules ? ["action"] : ["action", "targets"], properties: {
      ...(schedules ? { do: { type: "string", enum: [...SCHEDULE_DO] }, when: { type: "object", properties: { time: { type: "string" }, days: { type: "array", items: { type: "integer", minimum: 1, maximum: 7 } }, once_at: { type: "string" } }, additionalProperties: false } } : {}),
      action: { type: "string", enum: actions },
      targets: { type: "array", maxItems: 25, items: { type: "object", properties: { area: { type: "string", ...(areaNames.length && !ctx.bot ? { enum: areaNames } : {}) }, name: { type: "string" }, kind: { type: "string", enum: kinds } }, additionalProperties: false } },
      ...(instances.length > 1 ? { instance: { type: "string", enum: instances.map((item) => item.instance), description: `Which home: ${instances.map((item) => `${item.instance} is ${item.label}`).join("; ")}. Leave out to search all of them.` } } : {}),
      ...(ctx.bot ? { confirm: { type: "boolean" } } : {}),
      value: { type: "number" }, rgb: { type: "array", minItems: 3, maxItems: 3, items: { type: "integer", minimum: 0, maximum: 255 } },
      ...(owner ? { addon: { type: "string", enum: (ctx.addons ?? []).map((addon) => addon.id) } } : {}),
    }, additionalProperties: false },
  };
}

/** The instances this speaker can see anything in, sorted by label; one or none when the household has a single instance. */
export function visibleInstances(entities: readonly HouseEntity[]): Array<{ instance: string; label: string }> {
  const seen = new Map<string, string>();
  for (const entity of entities) if (entity.instance !== undefined && !seen.has(entity.instance)) seen.set(entity.instance, entity.instanceLabel ?? entity.instance);
  return [...seen].map(([instance, label]) => ({ instance, label })).sort((a, b) => a.label.localeCompare(b.label));
}
const keyOf = (entity: Pick<HouseEntity, "id" | "instance">, id: string = entity.id): string => `${entity.instance ?? "default"}/${id}`;

/** Everything this speaker may see, with scenes held to the member rule: a scene is offered only when every entity it sets is
 * one the speaker may control (a scene can set locks, covers and the alarm). A scene whose members are unknown is for adults only. */
export function visibleHouseEntities({ actor, permissions, entities, device }: { actor: HouseActor; permissions: readonly EffectivePermission[]; entities: readonly HouseEntity[]; device?: HouseDevice | null }): HouseEntity[] {
  const byId = new Map(entities.map((entity) => [keyOf(entity), entity]));
  // A bot never runs a scene it cannot fully check: unknown members hold the scene back.
  const sceneOk = (scene: HouseEntity): boolean => {
    if (scene.sceneMembers === null) return device ? false : isAdultBand(actor.band);
    return scene.sceneMembers.every((id) => {
      const member = byId.get(keyOf(scene, id));
      // On a bot a scene that touches anything sensitive is held back: a scene must never be the way around the lock rule.
      if (device && member?.sensitive) return false;
      return member ? houseAccess({ actor, permissions, entity: member, level: "control", ...(device ? { device } : {}) }).allowed : device ? false : isAdultBand(actor.band);
    });
  };
  return visibleEntities({ actor, permissions, entities, level: "see", ...(device ? { device } : {}) }).filter((entity) => entity.kind !== "scene" || sceneOk(entity));
}

export type HouseCallPlan =
  | { kind: "refuse"; reason: string; text: string; count: number; rejected?: boolean }
  | { kind: "ask"; reason: string; action: string; count: number; kinds: string[]; labels: string[]; prompt?: string; pinned?: Record<string, unknown> }
  | { kind: "run"; input: HouseArgs; actor: HouseActor; permissions: EffectivePermission[]; registry: { ok: true; areas: HouseArea[]; entities: HouseEntity[] }; matches: HouseEntity[]; action: HouseActionInput; mode: BrakeMode; count: number };

function canonicalActor(actor: PersonRow | HouseActor, bandIn: HouseBand): HouseActor {
  const roleBand: HouseBand = "band" in actor ? actor.band : audienceBand(actor);
  const band: HouseBand = stricterBand(bandIn, roleBand);
  return { id: actor.id, role: "role" in actor ? String(actor.role) as HouseActor["role"] : "unknown", band };
}

/** Pure call-time access and brake decision shared by policy and execution. */
export function planHouseCall({ actor, band, args, tainted = false, approved = false, registry, permissions, mode, zone, now, device, voiceOk = false, heard, sameAsLast = false }: { /** SHB-27: the targets are the devices this speaker surface changed a moment ago and the words said "it". */ sameAsLast?: boolean; /** SHB-26: the words this turn heard, for the one check of whether the speaker named the action and the device. */ heard?: string; /** SHB-03: the spoken yes or the spoken code for this exact call was already taken. */ voiceOk?: boolean; actor: PersonRow | HouseActor; band: HouseBand; args: Record<string, unknown>; tainted?: boolean; approved?: boolean; registry: { ok: true; areas: HouseArea[]; entities: HouseEntity[] }; permissions: EffectivePermission[]; mode: BrakeMode; zone?: string; now?: Date; device?: HouseDevice | null }): HouseCallPlan {
  const parsed = argsSchema.safeParse(args);
  if (!parsed.success) return { kind: "refuse", reason: "invalid", text: "That home request was invalid. Name an area or device and try again.", count: 0 };
  const houseActor = canonicalActor(actor, band);
  const input = parsed.data;
  // SHB-02 rule 0: on a bot the bot's own lists decide, whoever speaks, so there is no unknown-speaker refusal.
  if (!device && (!houseActor.id || houseActor.role === "unknown" || isGuestRole(houseActor.role))) return { kind: "refuse", reason: "unknown_speaker", text: "Home controls are not available for this speaker.", count: 0, rejected: true };
  if (device && (isScheduleAction(input.action) || input.action.startsWith("restart_") || input.action === "reboot_host")) return { kind: "refuse", reason: "device_not_allowed", text: "That is not something I can do from here. Use the MaiPai app.", count: 0 };
  if (mode === "never") return { kind: "refuse", reason: "mode_never", text: "Home controls are turned off for this household.", count: 0, rejected: true };
  // SHB-08: telling a bot its room changes nothing in the house; the tool runner stores it. Off a bot there is no such action.
  if (input.action === "set_room") return device ? { kind: "run", input, actor: houseActor, permissions, registry, matches: [], action: { name: "find" as HouseActionName }, mode, count: 0 } : { kind: "refuse", reason: "unsupported", text: "That is not available here.", count: 0 };
  const allVisible = visibleHouseEntities({ actor: houseActor, permissions, entities: registry.entities, ...(device ? { device } : {}) });
  // An instance argument narrows to that instance; one the speaker cannot see reads as nothing found there.
  const visible = input.instance === undefined ? allVisible : allVisible.filter((entity) => (entity.instance ?? "default") === input.instance);
  if (input.instance !== undefined && input.action !== "find" && !input.action.startsWith("restart_") && input.action !== "reboot_host" && visible.length === 0) return { kind: "refuse", reason: "missing", text: "I could not find a visible device matching that area or name.", count: 0 };
  if (isScheduleAction(input.action)) {
    const planned = planSchedule({ args: input as unknown as ScheduleArgs, actor: houseActor, registry, permissions, visible, approved, resolve: resolveTargets, label: houseLabel, pin: pinTarget, ...(zone !== undefined ? { zone } : {}), ...(now ? { now } : {}) });
    if (planned.kind === "refuse") return { kind: "refuse", reason: planned.reason, text: planned.text, count: planned.count };
    if (planned.kind === "ask") return { kind: "ask", reason: planned.reason, action: planned.action, count: planned.count, kinds: planned.kinds, labels: planned.labels, prompt: planned.prompt, pinned: planned.pinned };
    return { kind: "run", input, actor: houseActor, permissions: [...permissions], registry, matches: planned.matches, action: { name: "turn_on" }, mode, count: planned.count };
  }
  if (input.action.startsWith("restart_") || input.action === "reboot_host") {
    if (!canRestartServer(houseActor)) return { kind: "refuse", reason: "server_owner_only", text: "That home action is unavailable for this speaker.", count: 0 };
    const action = input.action as HouseServerAction;
    // With several homes a restart is never sent to a guessed one: the speaker must name it, and the card names it too.
    const homes = visibleInstances(registry.entities);
    if (homes.length > 1 && input.instance === undefined) return { kind: "refuse", reason: "ambiguous", text: `Which home? ${homes.map((home) => `the ${home.label} one`).join(" or ")}. Say which one to restart.`, count: homes.length };
    const homeLabel = homes.find((home) => home.instance === input.instance)?.label;
    const where = homeLabel ? ` (${homeLabel})` : "";
    return approved ? { kind: "run", input, actor: houseActor, permissions, registry, matches: [], action: { name: "turn_on" }, mode, count: 0 } : { kind: "ask", reason: "confirmation_required", action, count: 1, kinds: [action], labels: [(action === "restart_core" ? "Home Assistant" : action === "reboot_host" ? "Home Assistant host" : `Home Assistant add-on ${input.addon}`) + where] };
  }
  if (input.action === "find") return { kind: "run", input, actor: houseActor, permissions, registry, matches: [], action: { name: "find" as HouseActionName }, mode, count: 0 };
  // INTEG-P3: history is a read, so it takes the same see permission find takes and never raises a confirm card.
  if (input.action === "history") {
    const resolved = resolveTargets(input.targets ?? [], visible, registry.areas);
    if (resolved.acrossInstances) return { kind: "refuse", reason: "ambiguous", text: `That name matches in more than one home: ${resolved.acrossInstances.map((label) => `the ${label} one`).join(" or ")}. Say which one.`, count: resolved.acrossInstances.length };
    if (resolved.ambiguous) return { kind: "refuse", reason: "ambiguous", text: `That name matches more than one device: ${resolved.ambiguous.join(", ")}. Please be more specific.`, count: resolved.ambiguous.length };
    if (resolved.missing || resolved.matches.length === 0) return { kind: "refuse", reason: "missing", text: "I could not find a visible device matching that area or name.", count: 0 };
    return { kind: "run", input, actor: houseActor, permissions: [...permissions], registry, matches: resolved.matches, action: { name: "turn_on" }, mode, count: resolved.matches.length };
  }
  // On a bot, names resolve only over what the bot was given, so anything else reads as not found and no other name is ever said.
  const resolved = resolveTargets(input.targets ?? [], visible, registry.areas);
  if (resolved.acrossInstances) return { kind: "refuse", reason: "ambiguous", text: `That name matches in more than one home: ${resolved.acrossInstances.map((label) => `the ${label} one`).join(" or ")}. Say which one.`, count: resolved.acrossInstances.length };
  if (resolved.ambiguous) return { kind: "refuse", reason: "ambiguous", text: `That name matches more than one device: ${resolved.ambiguous.join(", ")}. Please be more specific.`, count: resolved.ambiguous.length };
  if (resolved.missing || resolved.matches.length === 0) return { kind: "refuse", reason: "missing", text: "I could not find a visible device matching that area or name.", count: 0 };
  const action: HouseActionInput = { name: input.action as HouseActionName, ...(input.value !== undefined ? { value: input.value } : {}), ...(input.rgb ? { rgb: input.rgb } : {}) };
  if (resolved.matches.length > 12) return { kind: "refuse", reason: "bulk", text: "That would control too many devices at once. Choose a smaller area or name specific devices.", count: resolved.matches.length };
  if (resolved.matches.some((entity) => !supportedActions(entity).includes(action.name))) return { kind: "refuse", reason: "unsupported", text: "That action is not available for the selected device. Choose a supported action and try again.", count: resolved.matches.length };
  const control = resolved.matches.map((entity) => ({ entity, access: houseAccess({ actor: houseActor, permissions, entity, level: "control", ...(device ? { device } : {}) }) }));
  if (control.some((item) => !item.access.allowed)) return { kind: "refuse", reason: "access", text: "You are not set up to control that.", count: control.length };
  if (device && !voiceOk && control.some(({ entity }) => !!entity.sensitive)) return { kind: "refuse", reason: "device_sensitive", text: "I cannot do that by voice yet. Use the MaiPai app.", count: control.length };
  const confirm = control.some(({ entity }) => !!entity.sensitive && houseAccess({ actor: houseActor, permissions, entity, level: "confirm", ...(device ? { device } : {}) }).confirm);
  const byId = new Map(registry.entities.map((entity) => [keyOf(entity), entity]));
  const sceneNeedsAsk = control.some(({ entity }) => entity.kind === "scene" && (entity.sceneMembers === null || entity.sceneMembers.some((id) => !byId.get(keyOf(entity, id)) || !!byId.get(keyOf(entity, id))!.sensitive)));
  const mustAsk = sceneNeedsAsk || confirm || control.some(({ entity }) => !!entity.sensitive && houseAccess({ actor: houseActor, permissions, entity, level: "confirm", ...(device ? { device } : {}) }).reason === "no_grant");
  // approved = the speaker answered yes to exactly this parked call; it lifts the ask, never a never and never a minor's need for a parent.
  // SHB-26 (owner decision 2027-01-01, "Yes, allow spoken requests"): a run that read outside content still does not act on a bot
  // when the model chose the device or the action. It does act when the speaker's own words this turn name both, because then
  // nothing the run read decided what happens. Locks, garages and alarms are never lifted here.
  if (device && tainted && !approved && !(sameAsLast && control.every(({ entity }) => !entity.sensitive)) && !spokenRequestNames(heard, input.action, control.map(({ entity }) => entity), registry.areas)) return { kind: "refuse", reason: "device_not_allowed", text: "I cannot do that right now. Say the device and what to do with it, or use the MaiPai app.", count: control.length };
  const brake = approved || (device && voiceOk) ? { decision: "do" as const, reason: undefined } : /* SHB-02: a bot has no card to show. What an admin put on its list runs at once; a run that read outside content does not act. */ device ? { decision: "do" as const, reason: undefined } : brakeFor({ tool: "house", action: input.action, confirm: mustAsk, targets: control.length, tainted, mode, actor: { id: houseActor.id!, role: houseActor.role, band: houseActor.band }, args });
  if (brake.decision === "never") return { kind: "refuse", reason: brake.reason ?? "never", text: "Home controls are turned off for this household.", count: control.length };
  const kinds = [...new Set(control.map(({ entity }) => entity.kind))];
  if (brake.decision === "ask") return { kind: "ask", reason: brake.reason ?? "confirmation_required", action: input.action, count: control.length, kinds, labels: control.map(({ entity }) => houseLabel(entity, registry.areas)) };
  return { kind: "run", input, actor: houseActor, permissions: [...permissions], registry, matches: control.map(({ entity }) => entity), action, mode, count: control.length };
}

/** Only an exact "do" or "never" is believed; anything else (unset, empty, a typo) is ask. */
function brakeModeOf(value: unknown): BrakeMode { return value === "do" || value === "never" ? value : "ask"; }

/** How a device is named to the person who must approve it: "Wall light in Theater". Shown only in their own confirm card. */
export function houseLabel(entity: HouseEntity, areas: HouseArea[]): string {
  const name = entity.name.trim();
  const hasKind = name.toLocaleLowerCase().includes(entity.kind);
  const place = entity.area ? areaName(entity, areas) : "";
  return `${hasKind ? name : `${name} ${entity.kind}`}${place ? ` in ${place}` : ""}`;
}

/** One explicit target for one device: the exact area, name and kind the card showed. */
function pinTarget(entity: HouseEntity, areas: HouseArea[]): { area?: string; name: string; kind: string } {
  return { ...(entity.area ? { area: areaName(entity, areas) } : {}), name: entity.name, kind: entity.kind };
}
function normalize(value: string): string { return value.trim().replace(/\s+/g, " ").toLocaleLowerCase(); }
function areaName(entity: HouseEntity, areas: HouseArea[]): string { return areas.find((area) => area.id === entity.area && (area.instance ?? "default") === (entity.instance ?? "default"))?.name ?? "the home"; }
function fail(callId: string, raw: Record<string, unknown>, line: string, status: "failed" | "rejected" = "failed", confirmNeeded = false, failureKind: "unavailable" | "bad_arguments" | "found_nothing" = "unavailable"): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: HOUSE_TOOL_ID, status, via: "tool_call", args: raw, durationMs: 0, errorCode: "house_tool", failureKind, userMessage: line, ...(confirmNeeded ? { confirmNeeded: true } as object : {}) } as Parameters<typeof outcomeOf>[0]);
}
function reply(callId: string, raw: Record<string, unknown>, text: string, blocks: Record<string, unknown>[] = []): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: HOUSE_TOOL_ID, status: "succeeded", via: "tool_call", args: raw, durationMs: 0, result: { reply: { text }, data: blocks.length ? { blocks } : {}, actions: [] } });
}
const failureCopy: Record<string, string> = {
  unreachable: "Home Assistant did not answer. Check that it is on and try again.", timeout: "Home Assistant took too long to answer. Try again.",
  refused: "Home Assistant could not complete that request. Check the device and try again.", not_confirmed: "The device did not confirm the change. Check its state and try again.",
};

/** SHB-27: what each bot or person changed last, kept in memory for ten minutes, so "it" and "that" mean the device just changed.
 * Ids only; nothing is written to disk. */
const LAST_CHANGED_MS = 10 * 60_000;
const LAST_CHANGED_ACTIONS = new Set(["turn_on", "turn_off", "toggle", "set_brightness", "set_color"]);
const POINTS_BACK = /\b(it|that|them|those|this|these|back)\b/i;
const lastChangedStore = new Map<string, { ids: string[]; at: number }>();
const lastChangedKey = (device: HouseDevice | null | undefined, personId: string): string => (device ? `bot:${device.id ?? "unknown"}` : `person:${personId}`);
function noteLastChanged(key: string, entities: HouseEntity[], now: Date): void {
  if (entities.length >= 1 && entities.length <= 12 && entities.every((entity) => !entity.sensitive)) lastChangedStore.set(key, { ids: entities.map((entity) => `${entity.instance ?? "default"}:${entity.id}`), at: now.getTime() });
}
/** SHB-28 (owner decision 2027-01-01: "yes, it should carry across surfaces"): the speaker's own last change first, then the
 * newest change anywhere in the household, so a light a bot switched can be turned off from the app and the other way round.
 * The caller still filters the ids by what this speaker or bot may control. */
function lastChanged(key: string, now: Date): string[] | null {
  const fresh = (row: { ids: string[]; at: number } | undefined) => !!row && now.getTime() - row.at <= LAST_CHANGED_MS;
  const own = lastChangedStore.get(key);
  if (fresh(own)) return own!.ids;
  const newest = [...lastChangedStore.values()].filter(fresh).sort((a, b) => b.at - a.at)[0];
  return newest ? newest.ids : null;
}
export function __resetLastChangedForTests(): void { lastChangedStore.clear(); }

/** SHB-32: a whole request that is only "turn it off", "switch that back on" and the like, while a device was changed in the last ten
 * minutes. Seen on a robot on 2027-01-02: the model answered "Turned off the ceiling light" to "turn it off" and made no house call, and a
 * spoken reply cannot be taken back. For these few exact shapes the code makes the house call itself (turnMachine/nodes/model.ts) and the
 * model only words the result. Anything longer or differently worded is left to the model as before. */
export const POINT_BACK_TARGET = "it";
const POINT_BACK_COMMAND = /^(?:hey\s+[\p{L}]+[\s,]+)?(?:(?:ok|okay|please|now|and|then|can you|could you|would you|will you)[\s,]+)*(?:(?:turn|switch|shut|flip|put)\s+(?:it|that|them|those|this|these)\s+(?:back\s+)?(on|off)|(?:turn|switch|shut|flip)\s+(on|off)\s+(?:it|that|them|those|this|these))(?:[\s,]+(?:again|now|please|too|back|for me))*$/iu; // rule: closed vocabulary, SHB-32 exact command shapes
export function pointBackCommand(heard: string | undefined, now: Date = new Date()): { action: "turn_on" | "turn_off" } | null {
  const said = (heard ?? "").trim().replace(/[.!?]+$/u, "").replace(/\s+/gu, " ");
  const match = POINT_BACK_COMMAND.exec(said);
  if (!match) return null;
  const fresh = [...lastChangedStore.values()].some((row) => now.getTime() - row.at <= LAST_CHANGED_MS);
  if (!fresh) return null;
  return { action: (match[1] ?? match[2])!.toLowerCase() === "on" ? "turn_on" : "turn_off" };
}

/** SHB-26: the words a person says for each action a bot may run on their spoken word alone. An action not listed is never lifted. */
const SPOKEN_ACTION_WORDS: Record<string, string[]> = {
  turn_on: ["on"], turn_off: ["off"], toggle: ["toggle", "switch", "flip"],
  set_brightness: ["dim", "dimmer", "bright", "brighter", "brightness", "percent"], set_color: ["color", "colour", "red", "green", "blue", "white", "yellow", "orange", "purple", "pink", "warm", "cool"],
};
/** SHB-26: true when the heard words say the action and, for every device that would change, one of that device's own words (its
 * name or Home Assistant id, not its room or kind) or its whole room name. Never true for a lock, a garage or an alarm. */
export function spokenRequestNames(heard: string | undefined, action: string, changing: HouseEntity[], areas: HouseArea[]): boolean {
  const tokens = (text: string): string[] => text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const said = new Set(tokens(heard ?? ""));
  const verbs = SPOKEN_ACTION_WORDS[action];
  if (said.size === 0 || !verbs || !verbs.some((word) => said.has(word)) || changing.length === 0) return false;
  const fits = (word: string): boolean => [...said].some((token) => token === word || (Math.min(token.length, word.length) >= 4 && (token.startsWith(word) || word.startsWith(token))));
  return changing.every((entity) => {
    if (entity.sensitive) return false;
    const room = tokens(areaName(entity, areas));
    const general = new Set([...room, entity.kind, `${entity.kind}s`, "light", "lights", "lamp", "lamps", "switch", "the", "a"]);
    const own = [...tokens(entity.name), ...tokens(entity.id.replace(/^[a-z_]+\./, ""))].filter((word) => !general.has(word));
    return own.some(fits) || (room.length > 0 && room.every(fits));
  });
}

/** SHB-21: found on the live hub. "Upstairs hallway light" found nothing for a wall switch in the Upstairs room, because every word
 * had to match and a switch did not count as a light. This ranks the devices by how many of the asked words appear in the device's
 * room, its name or its Home Assistant id (a switch or a light both answer to "light" and "lamp"). At least one word must be the
 * device's own (its name or id), and most of the words must fit. One best device is the answer; several equal ones are offered as a
 * choice. It reads the tool's arguments only, never the person's sentence. */
const SAME_KIND: Record<string, string[]> = { light: ["light", "switch"], switch: ["switch", "light"] };
export function bestNameMatches(target: { area?: string; name?: string; kind?: string }, entities: HouseEntity[], areas: HouseArea[]): HouseEntity[] {
  const tokens = (text: string): string[] => text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word && !["the", "a", "an", "in", "on", "of", "my"].includes(word));
  const words = [...new Set(tokens(`${target.area ?? ""} ${target.name ?? ""}`))];
  if (words.length === 0) return [];
  const fits = (word: string, token: string): boolean => word === token || (Math.min(word.length, token.length) >= 4 && (token.startsWith(word) || word.startsWith(token)));
  const need = words.length <= 2 ? words.length : Math.ceil((words.length * 2) / 3);
  const ranked = entities.filter((entity) => !target.kind || entity.kind === target.kind || (SAME_KIND[target.kind] ?? []).includes(entity.kind)).map((entity) => {
    const own = [...tokens(entity.name), ...tokens(entity.id.replace(/^[a-z_]+\./, ""))];
    const lamp = entity.kind === "light" || entity.kind === "switch" ? ["light", "lights", "lamp", "lamps"] : [];
    // A room word or a kind word ("upstairs", "light") is never the device's own, even when its id repeats the room.
    const general = [...tokens(areaName(entity, areas)), entity.kind, `${entity.kind}s`, ...lamp];
    const all = [...own, ...general];
    return { entity, score: words.filter((word) => all.some((token) => fits(word, token))).length, own: words.filter((word) => own.some((token) => fits(word, token)) && !general.some((token) => fits(word, token))).length };
  }).filter((row) => row.own >= 1 && row.score >= need);
  if (ranked.length === 0) return [];
  const top = Math.max(...ranked.map((row) => row.score));
  const first = ranked.filter((row) => row.score === top);
  const ownTop = Math.max(...first.map((row) => row.own));
  return first.filter((row) => row.own === ownTop).map((row) => row.entity);
}

function resolveTargets(targets: NonNullable<HouseArgs["targets"]>, entities: HouseEntity[], areas: HouseArea[]): { matches: HouseEntity[]; ambiguous?: string[]; acrossInstances?: string[]; missing?: boolean } {
  const selected: HouseEntity[] = [];
  for (const target of targets) {
    const filtered = entities.filter((entity) => (!target.kind || entity.kind === target.kind) && (!target.area || normalize(areaName(entity, areas)) === normalize(target.area)));
    if (target.name) {
      let matches = filtered.filter((entity) => normalize(entity.name) === normalize(target.name!));
      // The model often says "Wall light" for a device named "Wall": if nothing matches exactly, accept the one device whose
      // area, name and kind words together contain every word the model gave. Arguments only, never the person's sentence.
      if (matches.length === 0) {
        const words = normalize(target.name).split(" ").filter((w) => w && !["the", "a", "an"].includes(w));
        const hay = (entity: HouseEntity): string[] => [...normalize(`${areaName(entity, areas)} ${entity.name} ${entity.kind}`).split(" "), entity.kind + "s", "lamp", "lights"].filter((w) => w !== "lamp" || entity.kind === "light" || entity.kind === "switch");
        const loose = words.length ? filtered.filter((entity) => { const h = new Set(hay(entity)); return words.every((w) => h.has(w)); }) : [];
        if (loose.length === 1) matches = loose;
        // SHB-14: a name made only of the room and the kind ("dining room lights") means every one of that kind in that room.
        else if (loose.length > 1 && target.area) {
          const generic = new Set([...normalize(target.area).split(" "), ...loose.flatMap((entity) => [entity.kind, entity.kind + "s"]), "lamp", "lamps", "lights", "room"]);
          if (words.every((w) => generic.has(w))) { selected.push(...loose); continue; }
        }
      }
      // SHB-21: still nothing. Pick the device whose room, name and Home Assistant id share the most words with what was asked.
      if (matches.length === 0) {
        const best = bestNameMatches(target, entities, areas);
        if (best.length > 1 && visibleInstances(best).length <= 1) return { matches: [], ambiguous: best.slice(0, 8).map((entity) => `${entity.name} in ${areaName(entity, areas) || "no room"}`) };
        matches = best;
      }
      // The same name in two instances is never guessed: name the instances so the speaker can pick one.
      const homes = visibleInstances(matches);
      if (matches.length > 1 && homes.length > 1) return { matches: [], acrossInstances: homes.map((home) => home.label) };
      if (matches.length > 1) return { matches: [], ambiguous: matches.slice(0, 8).map((entity) => entity.name) };
      if (matches.length === 0) return { matches: [], missing: true };
      selected.push(matches[0]!);
    } else if (target.area) selected.push(...filtered);
    else return { matches: [], missing: true };
  }
  return { matches: [...new Map(selected.map((entity) => [keyOf(entity), entity])).values()] };
}

/** HOME-03: the only actions an unattended step may run, and only on devices that are not locks, doors, alarms or cameras. Everything else keeps the card. */
export const UNATTENDED_ACTIONS: readonly string[] = ["find", "history", "turn_on", "turn_off", "set_brightness", "set_color", "activate"];
const UNATTENDED_NEEDS_YOU = "That needs your okay, so I left it for you. Ask me in Chat and I will confirm it with you.";
export type HouseUnattended = { sleep?: (ms: number) => Promise<void> };

function highRiskForUnattended(plan: HouseCallPlan, registry: { entities: HouseEntity[] }): boolean {
  if (plan.kind !== "run") return false;
  if (!UNATTENDED_ACTIONS.includes(plan.input.action)) return true;
  return plan.matches.some((entity) => !!entity.sensitive || ["lock", "alarm", "cover", "camera"].includes(entity.kind)
    || (entity.kind === "scene" && (entity.sceneMembers === null || entity.sceneMembers.some((id) => registry.entities.some((item) => item.id === id && (item.instance ?? "default") === (entity.instance ?? "default") && (!!item.sensitive || ["lock", "alarm", "cover", "camera"].includes(item.kind)))))));
}

/** SHB-13: the actions that change a device. On a bot these stay in the room the person named or the bot's own room. */
const BOT_ROOM_ACTIONS = new Set(["turn_on", "turn_off", "set_brightness", "set_color", "set_speed", "set_temperature", "open", "close", "lock", "unlock"]);
/** SHB-20: every call leaves one line of fixed codes in the diagnostics folder (see callTrace.ts). */
export async function runHouseTool(input: Omit<Parameters<typeof runHouseToolInner>[0], "trace">): Promise<ToolExecutionOutcome> {
  const trace = newHouseCallTrace(input.device ? "bot" : "person", String(input.args.action ?? ""));
  try {
    const outcome = await runHouseToolInner({ ...input, trace });
    step(trace, `result_${outcome.status}`);
    if (outcome.failureKind) step(trace, `kind_${outcome.failureKind}`);
    return outcome;
  } catch (error) { step(trace, "threw"); throw error; } finally { noteHouseCall(trace); }
}
async function runHouseToolInner({ actor, band: bandIn, args, callId, tainted = false, approved = false, unattended, deps = {}, device, turnId, heard, trace }: { trace?: HouseCallTrace; /** SHB-13: the words this turn heard. On a bot they are used for one check only: whether the room in the call was really said. Never stored or logged. */ heard?: string; /** SHB-03: the turn this call belongs to; a spoken yes only counts in a later turn than its question. */ turnId?: string; actor: PersonRow | HouseActor; band: HouseBand; args: Record<string, unknown>; callId: string; tainted?: boolean; approved?: boolean; unattended?: HouseUnattended; deps?: HouseToolDeps; device?: HouseDevice | null }): Promise<ToolExecutionOutcome> {
  // On a bot an unrecognized speaker has no id: the audit row and the undo receipt go to the person the bot is assigned to.
  const personId = actor.id ?? device?.ownerId ?? "";
  // Rule 6a: a schedule action records its name only. The device names, instance and time stay out of every outcome, refusal and trace.
  const recorded: Record<string, unknown> = isScheduleAction(String(args.action)) ? { action: args.action } : args;
  const serverKind = typeof args.action === "string" && ["restart_core", "restart_addon", "reboot_host"].includes(args.action) ? args.action as HouseServerAction : null;
  const callActor = canonicalActor(actor, bandIn);
  if (unattended && (!isAdultBand(bandIn) || !isAdultBand(callActor.band))) return fail(callId, recorded, "Only an adult can have a task act on the house.", "rejected", false, "unavailable");
  if (serverKind && !canRestartServer(callActor)) return fail(callId, recorded, "That server action is not available.", "failed", false, "found_nothing");
  const registry = await (deps.loadRegistry ?? defaultLoadRegistry)();
  if (!registry.ok) { step(trace, `registry_${registry.kind}`); return fail(callId, {}, failureCopy[registry.kind] ?? failureCopy.unreachable!); }
  step(trace, `registry_ok devices=${registry.entities.length}`.replace(" ", "_"));
  step(trace, heard?.trim() ? "heard_yes" : "heard_no");
  if (serverKind === "restart_addon" && !(await availableAddons(deps)).some((addon) => addon.id === args.addon)) return fail(callId, recorded, "Choose a Home Assistant add-on from the available list.", "failed", false, "bad_arguments");
  const permissions = (deps.permissionsOf ?? effectivePermissions)(personId);
  const mode = brakeModeOf((deps.brakeMode ?? (() => getHouseholdSettingValue("tools.house.mode")))());
  const planFor = (callArgs: Record<string, unknown>, voiceOk = false, sameAsLast = false) => planHouseCall({ actor, band: bandIn, args: callArgs, tainted, voiceOk, sameAsLast, ...(heard ? { heard } : {}), registry, permissions, mode, ...(deps.schedule?.zoneOf ? { zone: deps.schedule.zoneOf(personId) } : {}), ...(device ? { device } : {}) });
  // SHB-15 (owner, 2027-01-01): on a bot the words heard go to Home Assistant's own matcher first, so it decides which devices
  // the sentence means. Home only keeps the ones this bot may control, adds the bot's room when no room was said, and acts.
  // The words go only to the household's Home Assistant and are never stored or logged. No match falls through to the path below.
  let matchedByHome = false;
  // SHB-18 (owner, 2027-01-01): the same in written chat, with the person's own permissions and no room added. "Turn off the upstairs
  // hallway light" found nothing by Home's own lookup on the live hub while Home Assistant knew the device. A `find` the model makes
  // first to locate the device is answered the same way.
  if (heard?.trim() && args.confirm !== true && (BOT_ROOM_ACTIONS.has(String(args.action)) || args.action === "find")) {
    const own = device ? matchRoom((deps.botRoom ?? botRoomFor(device.id)).get() ?? "", registry.areas) : null;
    const roomSaid = registry.areas.some((area) => matchRoom(heard, [area]) !== null);
    const sentence = `${heard.trim().replace(/[.!?]+$/, "")}${!roomSaid && own ? ` in the ${own.name}` : ""}`;
    const parsed: ParseResult = await (deps.parseSentence ?? parseSentenceWithHomeAssistant)(sentence).catch(() => ({ ok: false as const, why: "threw" }));
    step(trace, parsed.ok ? `match_ok_intent=${parsed.intent ? "yes" : "no"}_matched=${parsed.matched.length}` : `match_failed_${parsed.why ?? "unknown"}`);
    if (parsed.ok && parsed.detail) step(trace, parsed.detail);
    if (parsed.ok && parsed.intent && parsed.matched.length) {
      const wanted = new Set(parsed.matched);
      const hits = visibleHouseEntities({ actor: callActor, permissions, entities: registry.entities, device }).filter((entity) => wanted.has(entity.id) && houseAccess({ actor: callActor, permissions, entity, level: "control", device }).allowed);
      step(trace, `allowed=${hits.length}`);
      const severalRooms = hits.length > 1 && !roomSaid && !own && new Set(hits.map((entity) => entity.area)).size > 1;
      if (severalRooms && device && args.action !== "find") return fail(callId, recorded, roomQuestion(), "failed", false, "found_nothing");
      if (hits.length >= 1 && hits.length <= 12 && !severalRooms) {
        const roomOf = (entity: HouseEntity) => registry.areas.find((area) => area.id === entity.area && (area.instance ?? "default") === (entity.instance ?? "default"))?.name;
        args = { ...args, targets: hits.map((entity) => ({ name: entity.name, kind: entity.kind, ...(roomOf(entity) ? { area: roomOf(entity) } : {}) })) };
        matchedByHome = true;
      }
    }
  }
  if (!matchedByHome && device && heard !== undefined && args.confirm !== true && BOT_ROOM_ACTIONS.has(String(args.action)) && Array.isArray(args.targets)) {
    // SHB-13 (found on the live hub): a bot changes things only in the room the person named, or else in its own room. The model
    // sometimes fills in a room nobody said, and the same name ("ceiling light") is in many rooms. A room in the call counts only
    // when its name is in the words heard; a device whose name is the only one of its kind in the house needs no room at all.
    const own = matchRoom((deps.botRoom ?? botRoomFor(device.id)).get() ?? "", registry.areas);
    const said = ` ${normalize(heard.replace(/[^\p{L}\p{N}\s]/gu, " "))} `;
    const wasSaid = (area: string): boolean => { const found = matchRoom(area, registry.areas); return [area, found?.name ?? "", ...((found as { aliases?: string[] } | null)?.aliases ?? [])].some((label) => label.trim() !== "" && said.includes(` ${normalize(label.replace(/[^\p{L}\p{N}\s]/gu, " "))} `)); };
    const usable = visibleHouseEntities({ actor: callActor, permissions, entities: registry.entities, device });
    // SHB-14: the rooms the person named, wherever the model put them ("dining room lights" often arrives as a name with no area).
    const saidRooms = registry.areas.filter((area) => wasSaid(area.name));
    const next: Array<Record<string, unknown>> = [];
    for (const target of args.targets as Array<Record<string, unknown>>) {
      const area = typeof target.area === "string" ? target.area.trim() : "";
      const name = typeof target.name === "string" ? target.name.trim() : "";
      if (area && wasSaid(area)) { next.push(target); continue; }
      const { area: _unsaid, ...rest } = target;
      if (saidRooms.length === 1) { next.push({ ...rest, area: saidRooms[0]!.name }); continue; }
      if (saidRooms.length > 1) { next.push(rest); continue; }
      if (name && usable.filter((entity) => normalize(entity.name) === normalize(name)).length === 1) { next.push(rest); continue; }
      if (!own) return fail(callId, recorded, roomQuestion(), "failed", false, "found_nothing");
      next.push({ ...rest, area: own.name });
    }
    args = { ...args, targets: next };
  }
  let plan = planFor(args);
  step(trace, plan.kind === "refuse" ? `plan_refuse_${plan.reason}` : `plan_${plan.kind}`);
  // SHB-29: which of the two reasons behind device_not_allowed it was, and whether the words pointed back.
  if (device) step(trace, `bot_outside_content=${tainted ? "yes" : "no"}_points_back=${heard !== undefined && POINTS_BACK.test(heard) ? "yes" : "no"}_targets=${Array.isArray(args.targets) ? args.targets.length : 0}`);
  // SHB-27: "turn it off" right after "turn on the hallway light". The words name no device, so the lookup finds none or several.
  // The devices this bot (or this person) changed in the last ten minutes are what "it" means.
  // SHB-32: a call the code made for "turn it off" carries the one target "it": it always means the last changed devices, whatever a device is named.
  const onlyIt = Array.isArray(args.targets) && args.targets.length === 1 && String((args.targets[0] as { name?: unknown } | null)?.name ?? "").toLowerCase() === POINT_BACK_TARGET && Object.keys(args.targets[0] as object).length === 1;
  if ((onlyIt || (plan.kind === "refuse" && (plan.reason === "ambiguous" || plan.reason === "missing"))) && LAST_CHANGED_ACTIONS.has(String(args.action)) && heard !== undefined && POINTS_BACK.test(heard)) {
    const last = lastChanged(lastChangedKey(device, personId), (deps.now ?? (() => new Date()))());
    const again = last ? visibleHouseEntities({ actor: callActor, permissions, entities: registry.entities, device }).filter((entity) => last.includes(`${entity.instance ?? "default"}:${entity.id}`)) : [];
    if (again.length >= 1) {
      const roomOf = (entity: HouseEntity) => registry.areas.find((area) => area.id === entity.area && (area.instance ?? "default") === (entity.instance ?? "default"))?.name;
      const sameArgs = { ...args, targets: again.map((entity) => ({ name: entity.name, kind: entity.kind, ...(roomOf(entity) ? { area: roomOf(entity) } : {}) })) };
      const samePlan = planFor(sameArgs, false, true);
      if (samePlan.kind !== "refuse" || (samePlan.reason !== "ambiguous" && samePlan.reason !== "missing")) { args = sameArgs; plan = samePlan; step(trace, `used_last_changed=${again.length}`); step(trace, plan.kind === "refuse" ? `plan_refuse_${plan.reason}` : `plan_${plan.kind}`); }
    }
  }
  if (device) {
    // SHB-08 (docs/design/smart-home-bots-and-cameras-2026-12-31.md, "Loose names"). The sentence is built from the tool's own arguments,
    // goes only to the household's Home Assistant, and is never logged or recorded.
    const room = deps.botRoom ?? botRoomFor(device.id);
    const targets = Array.isArray(args.targets) ? args.targets as Array<{ area?: unknown; name?: unknown }> : [];
    if (args.action === "set_room") {
      const said = targets.map((target) => (typeof target.area === "string" ? target.area : typeof target.name === "string" ? target.name : "")).find((value) => value.trim()) ?? "";
      const found = matchRoom(said, registry.areas);
      if (!found) return fail(callId, { action: "set_room" }, `I do not know a room by that name. The rooms I know are ${registry.areas.map((area) => area.name).slice(0, 12).join(", ")}.`, "failed", false, "found_nothing");
      room.set(found.name);
      return reply(callId, { action: "set_room" }, `Okay, I am in the ${found.name}.`);
    }
    const name = targets.length === 1 && typeof targets[0]!.name === "string" ? targets[0]!.name.trim() : "";
    if (name && plan.kind === "refuse" && (plan.reason === "missing" || plan.reason === "ambiguous")) {
      const here = matchRoom(room.get() ?? "", registry.areas);
      const verb = String(args.action).replaceAll("_", " ");
      const parsed: ParseResult = await (deps.parseSentence ?? parseSentenceWithHomeAssistant)(`${verb} the ${name}${here ? ` in the ${here.name}` : ""}`).catch(() => ({ ok: false as const }));
      if (parsed.ok) {
        const usable = visibleHouseEntities({ actor: canonicalActor(actor, bandIn), permissions, entities: registry.entities, device }).filter((entity) => houseAccess({ actor: canonicalActor(actor, bandIn), permissions, entity, level: "control", device }).allowed);
        const pick = pickLooseTargets({ matched: parsed.matched, usable, botArea: here?.id ?? null, lookedFor: name, areas: registry.areas });
        if (pick.kind !== "match") return fail(callId, recorded, pick.say, "failed", false, "found_nothing");
        const areaNameOf = (entity: HouseEntity) => registry.areas.find((area) => area.id === entity.area && (area.instance ?? "default") === (entity.instance ?? "default"))?.name;
        plan = planFor({ ...args, targets: pick.entities.map((entity) => ({ name: entity.name, ...(areaNameOf(entity) ? { area: areaNameOf(entity) } : {}) })) });
      }
    }
  }
  // A malformed call is a tool error, not an answer, so the reply cannot claim it worked.
  if (device && plan.kind === "refuse" && plan.reason === "device_sensitive") {
    // SHB-03 (RULES.md rule 0): locking and closing take a spoken yes in a later turn; anything else on a lock, garage or alarm takes
    // this bot's spoken code, which was checked and masked before the model saw the words. The code is never an argument.
    const guard = deps.voice?.guard ?? voiceGuard;
    const botId = device.id ?? "";
    const named = (Array.isArray(args.targets) ? args.targets as Array<{ name?: unknown; area?: unknown }> : []).map((target) => [target.area, target.name].filter((part) => typeof part === "string" && part.trim()).join(" ")).filter(Boolean).join(" and ") || "that";
    const key = `${String(args.action)}|${JSON.stringify(args.targets ?? [])}`;
    const turn = turnId ?? callId;
    if (args.action === "lock" || args.action === "close") {
      const yes = args.confirm === true ? guard.takeYes(botId, key, turn) : "none";
      if (yes !== "ok") {
        guard.askYes(botId, key, turn);
        return fail(callId, { action: args.action }, `Do you want me to ${String(args.action)} the ${named}? Say yes and I will.`, "failed", true, "unavailable");
      }
    } else {
      if (!(deps.voice?.ready ?? (() => unlockByVoiceReady(device.id)))()) return fail(callId, { action: args.action }, "I cannot do that by voice. Use the MaiPai app.", "failed", false, "unavailable");
      const verdict = guard.takeCode(botId);
      if (verdict !== "ok") return fail(callId, { action: args.action }, verdict === "paused" ? "Too many wrong codes. Wait five minutes or use the MaiPai app." : verdict === "wrong" ? "That code is not right." : "Say my unlock code along with what to do.", "failed", false, "unavailable");
    }
    plan = planFor(args, true);
  }
  if (plan.kind === "refuse" && ["invalid", "missing", "ambiguous", "bulk", "unsupported"].includes(plan.reason)) return fail(callId, recorded, plan.text, "failed", false, plan.reason === "missing" ? "found_nothing" : "bad_arguments");
  if (plan.kind === "refuse") return plan.rejected ? outcomeOf({ callId, packageId: HOUSE_TOOL_ID, status: "rejected", via: "tool_call", args: recorded, durationMs: 0, reason: "unconfirmed", userMessage: plan.text } as Parameters<typeof outcomeOf>[0]) : reply(callId, recorded, plan.text);
  // HOME-03: an unattended step is a grant at work, so it is never a minor's call, and anything riskier than a light, switch or scene keeps the card.
  if (unattended && (plan.kind === "ask" || highRiskForUnattended(plan, registry)) && !(plan.kind === "run" && ["find", "history"].includes(plan.input.action))) {
    return outcomeOf({ callId, packageId: HOUSE_TOOL_ID, status: "rejected", via: "tool_call", args: recorded, durationMs: 0, reason: "blocked_by_confirmation", userMessage: UNATTENDED_NEEDS_YOU, ...({ confirmNeeded: true } as object) } as Parameters<typeof outcomeOf>[0]);
  }
  if (plan.kind === "ask" && !approved) {
    const homeLabel = typeof args.instance === "string" ? visibleInstances(registry.entities).find((home) => home.instance === args.instance)?.label : undefined;
    const inHome = homeLabel ? ` in the ${homeLabel} home` : "";
    const copy = plan.prompt ? plan.prompt : serverKind ? `This cannot be undone. Confirm ${serverKind === "restart_core" ? "restarting Home Assistant" : serverKind === "reboot_host" ? "rebooting the Home Assistant host" : `restarting the Home Assistant add-on ${String(args.addon)}`}${inHome}?` : `Please confirm ${plan.action.replaceAll("_", " ")} for ${plan.count} ${plan.count === 1 ? "device" : "devices"}.`;
    return outcomeOf({ callId, packageId: HOUSE_TOOL_ID, status: "rejected", via: "tool_call", args: recorded, durationMs: 0, reason: "blocked_by_confirmation", userMessage: copy, ...({ confirmNeeded: true } as object) } as Parameters<typeof outcomeOf>[0]);
  }
  if (approved && callId.startsWith("resumed:")) {
    const currentMode = brakeModeOf((deps.brakeMode ?? (() => getHouseholdSettingValue("tools.house.mode")))());
    if (currentMode === "never") return outcomeOf({ callId, packageId: HOUSE_TOOL_ID, status: "rejected", via: "tool_call", args: recorded, durationMs: 0, reason: "unconfirmed", userMessage: "Home controls are turned off for this household." } as Parameters<typeof outcomeOf>[0]);
    const parsed = argsSchema.safeParse(args);
    if (!parsed.success) return reply(callId, recorded, "That home request was invalid. Name an area or device and try again.");
    const retryPlan = planHouseCall({ actor, band: bandIn, args, tainted: false, approved: true, registry, permissions, mode, ...(deps.schedule?.zoneOf ? { zone: deps.schedule.zoneOf(personId) } : {}), ...(device ? { device } : {}) });
    if (retryPlan.kind === "refuse") return reply(callId, recorded, retryPlan.text);
    if (retryPlan.kind === "run" && (isChildBand(retryPlan.actor.band) || isTeenBand(retryPlan.actor.band))) {
      const requiresAdult = retryPlan.matches.some((entity) => !!entity.sensitive || entity.kind === "scene" && (entity.sceneMembers === null || entity.sceneMembers.some((id) => registry.entities.find((item) => item.id === id && (item.instance ?? "default") === (entity.instance ?? "default"))?.sensitive)));
      if (requiresAdult) return outcomeOf({ callId, packageId: HOUSE_TOOL_ID, status: "rejected", via: "tool_call", args: recorded, durationMs: 0, reason: "unconfirmed", userMessage: "A parent needs to approve that home action." } as Parameters<typeof outcomeOf>[0]);
    }
    if (retryPlan.kind === "ask") return reply(callId, recorded, "That home action could not be confirmed.");
    if (retryPlan.kind === "run") return executeHousePlan({ plan: { ...retryPlan, mode: "do" }, actor, personId, args, callId, band: bandIn, deps, ...(unattended ? { unattended } : {}), ...(device ? { device } : {}) });
  }
  if (mode === "never") return outcomeOf({ callId, packageId: HOUSE_TOOL_ID, status: "rejected", via: "tool_call", args: recorded, durationMs: 0, reason: "unconfirmed", userMessage: "Home controls are turned off for this household." } as Parameters<typeof outcomeOf>[0]);
  if (plan.kind !== "run") return fail(callId, {}, "That home request was invalid.");
  return executeHousePlan({ plan, actor, personId, args, callId, band: bandIn, deps, ...(unattended ? { unattended } : {}), ...(device ? { device } : {}) });
}

async function executeHousePlan({ plan, actor, personId, args, callId, band, deps, unattended, device }: { device?: HouseDevice | null; plan: Extract<HouseCallPlan, { kind: "run" }>; actor: PersonRow | HouseActor; personId: string; args: Record<string, unknown>; callId: string; band: HouseBand; deps: HouseToolDeps; unattended?: HouseUnattended }): Promise<ToolExecutionOutcome> {
  const { actor: houseActor, input, registry } = plan;
  if (input.action === "restart_core" || input.action === "restart_addon" || input.action === "reboot_host") {
    const action = input.action as HouseServerAction;
    if (!canRestartServer(houseActor)) return fail(callId, args, "That server action is not available.", "failed", false, "found_nothing");
    const nowMs = (deps.now ?? (() => new Date()))().getTime();
    const cooldownKey = `${action}@${input.instance ?? "default"}`;
    const last = Math.max(serverCooldowns.get(cooldownKey) ?? 0, storedCooldown(cooldownKey));
    if (last && nowMs - last < SERVER_COOLDOWN_MS) return fail(callId, args, "Home Assistant server controls are cooling down. Try again in a minute.", "failed", false, "unavailable");
    const result = deps.serverAction ? await deps.serverAction(action, input.addon) : await (() => {
      const connection = houseInstanceLanFetch(input.instance ?? "default");
      return connection.ok ? performHouseServerAction({ lanFetch: connection.lanFetch, token: connection.token, action, addon: input.addon }) : Promise.resolve({ ok: false as const, kind: "unreachable" as const });
    })();
    const ok = result.ok || ("disconnected" in result && result.disconnected === true);
    if (ok) { serverCooldowns.set(cooldownKey, nowMs); setStoredCooldown(cooldownKey, nowMs); clearHouseRegistry(); }
    (deps.audit ?? recordToolAudit)({ personId, tool: HOUSE_TOOL_ID, action, decision: ok ? "do" : "never", band, count: 1 });
    return ok ? reply(callId, args, "Restart sent; Home Assistant will be back in a minute") : fail(callId, args, failureCopy.unreachable!, "failed", false, "unavailable");
  }
  if (isScheduleAction(input.action)) {
    const outcome = await runScheduleAction({ args: input as unknown as ScheduleArgs, actor: houseActor, role: String(houseActor.role), matches: plan.matches, registry, permissions: plan.permissions, ...(deps.schedule ? { deps: deps.schedule } : {}) });
    // The audit row holds the action name and the result only; the recorded args are just the action.
    (deps.audit ?? recordToolAudit)({ personId, tool: HOUSE_TOOL_ID, action: input.action, decision: outcome.ok ? "do" : "never", band, count: input.action === "schedule" ? plan.count : 1 });
    const minimal = { action: input.action };
    return outcome.ok ? reply(callId, minimal, outcome.text) : fail(callId, minimal, outcome.text, "failed", false, outcome.kind);
  }
  const mode = plan.mode;
  const permissions = plan.permissions;
  const visible = visibleHouseEntities({ actor: houseActor, permissions, entities: registry.entities, ...(device ? { device } : {}) }).filter((entity) => input.instance === undefined || (entity.instance ?? "default") === input.instance);
  if (input.action === "find") {
    const filtered = visible.filter((entity) => (input.targets ?? []).every((target) => (!target.area || normalize(areaName(entity, registry.areas)) === normalize(target.area)) && (!target.kind || target.kind === entity.kind))).slice(0, 26);
    const shown = filtered.slice(0, 25);
    const several = visibleInstances(registry.entities).length > 1;
    const list = shown.map((entity) => `${entity.name} (${areaName(entity, registry.areas)}, ${entity.kind}, ${entity.state}${several && entity.instanceLabel ? `, ${entity.instanceLabel}` : ""})`).join("; ");
    return reply(callId, args, shown.length ? `Found ${shown.length} visible home ${shown.length === 1 ? "device" : "devices"}${filtered.length > 25 ? "; there are more" : ""}: ${list}.` : "I did not find any visible device there.");
  }
  const matches = plan.matches;
  const action = plan.action;
  // INTEG-P3: one line per device, from the newest change into an open state, or the plain "nothing in a week" answer.
  if (input.action === "history") {
    const now = (deps.now ?? (() => new Date()))();
    const since = new Date(now.getTime() - HISTORY_WINDOW_MS);
    const lines: string[] = [];
    let down = false;
    for (const entity of matches) {
      const result = await (deps.history ?? fetchEntityHistory)(entity.id, since);
      if (!result.ok) { down = true; continue; }
      const opened = result.changes.filter((change) => OPEN_STATES.has(change.state.trim().toLowerCase())).map((change) => new Date(change.at)).filter((when) => !Number.isNaN(when.getTime())).sort((a, b) => b.getTime() - a.getTime())[0];
      lines.push(opened ? `${entity.name} last opened at ${stamp(opened)}.` : matches.length > 1 ? `${entity.name}: no open in the last 7 days.` : "No open in the last 7 days.");
    }
    (deps.audit ?? recordToolAudit)({ personId, tool: HOUSE_TOOL_ID, action: input.action, decision: lines.length ? "do" : "never", band, count: matches.length });
    if (!lines.length) return fail(callId, args, failureCopy.unreachable!, "failed", false, "unavailable");
    return reply(callId, args, lines.join(" ") + (down ? " Some devices could not be read." : ""));
  }
  const control = matches.map((entity) => ({ entity }));
  const performed: Array<{ entity: HouseEntity; result: Extract<HouseActionResult, { ok: true }> }> = [];
  const failedKinds: string[] = [];
  const performOne = deps.perform ?? (async (target, act) => {
    const connection = houseInstanceLanFetch(target.instance ?? "default");
    return connection.ok ? performHouseAction({ lanFetch: connection.lanFetch, token: connection.token, entity: target, action: act }) : { ok: false as const, kind: "unreachable" as const };
  });
  const readBack: ReadBackEntry[] = [];
  for (const { entity } of control) {
    if (unattended) {
      const checked = await performWithReadBack(entity, action, {
        perform: performOne, sleep: unattended.sleep,
        readState: deps.readState ?? (async (target) => { const connection = houseInstanceLanFetch(target.instance ?? "default"); return connection.ok ? readHouseState({ lanFetch: connection.lanFetch, token: connection.token, entity: target }) : null; }),
      });
      readBack.push(checked.entry);
      if (checked.result.ok) performed.push({ entity, result: checked.result }); else failedKinds.push(entity.kind);
      continue;
    }
    const result = await performOne(entity, action);
    if (result.ok) performed.push({ entity, result }); else failedKinds.push(entity.kind);
  }
  const now = (deps.now ?? (() => new Date()))();
  if (LAST_CHANGED_ACTIONS.has(input.action)) noteLastChanged(lastChangedKey(device, personId), performed.map(({ entity }) => entity), now);
  (deps.audit ?? recordToolAudit)({ personId, tool: HOUSE_TOOL_ID, action: input.action, decision: performed.length ? "do" : "never", band, count: control.length });
  // An Undo skips the confirm step, so it never opens or unlocks a sensitive item: only a safer inverse (lock, close) is kept.
  const inverseCalls = performed.flatMap(({ entity, result }) => result.undo && (!entity.sensitive || result.undo.name === "lock" || result.undo.name === "close") ? [houseServiceCall(entity, result.undo)] : []);
  const undoReceipt = inverseCalls.length ? (deps.undo ?? recordUndo)({ personId, turnId: callId, tool: HOUSE_TOOL_ID, action: input.action, inverse: { kind: "house_restore", calls: inverseCalls } }, now) : undefined;
  const goodKinds = [...new Set(performed.map(({ entity }) => entity.kind))];
  // SHB-12, SHB-21: one changed device is named ("the Ceiling light") on every surface, so the person knows which one it was.
  const noun = performed.length === 1 ? `the ${performed[0]!.entity.name}` : goodKinds.length === 1 ? `${performed.length} ${goodKinds[0]}${performed.length === 1 ? "" : "s"}` : `${performed.length} devices`;
  const place = new Set(performed.map(({ entity }) => areaName(entity, registry.areas))).size === 1 ? areaName(performed[0]!.entity, registry.areas) : "the selected areas";
  const sentence = performed.length ? `${input.action === "turn_on" ? "Turned on" : input.action === "turn_off" ? "Turned off" : input.action.replaceAll("_", " ")} ${noun} in ${place}.` : failureCopy["unreachable"]!;
  // HL-01: a device run through its maker's cloud sends the command off the home network; say so, so "nothing leaves the home" is never claimed for it.
  const cloudNote = performed.some(({ entity }) => entity.cloud === true) ? " That device is controlled through its maker's cloud service, so the command left your home network." : "";
  const fullText = `${failedKinds.length ? `${sentence} Some ${[...new Set(failedKinds)].join(" and ")} devices could not be changed.` : sentence}${cloudNote}`;
  // HOME-03: any device that did not read back as intended ends the step "needs you", in the words of the check, not a generic failure.
  const unmet = readBack.filter((entry) => entry.status === "mismatch" || entry.status === "unreachable");
  if (unmet.length) return fail(callId, args, unmet.map((entry) => entry.line).join(" "), "failed", false, "unavailable");
  let blocks: Record<string, unknown>[] = [];
  if (undoReceipt) {
    const undo = undoPropsFor(undoReceipt.id) ?? { label: "Undo", action: "undo" };
    const confirmation = blockEnvelope("confirmation", HOUSE_TOOL_ID, sentence, `house result in turn ${callId}`, { icon: performed.some(({ entity }) => entity.kind === "lock") ? "lock" : "lightbulb", sentence, undo });
    confirmation.id = undoReceipt.id;
    blocks = [confirmation];
  }
  const skipped = readBack.filter((entry) => entry.status === "skipped").map((entry) => entry.line);
  const data: Record<string, unknown> = { ...(blocks.length ? { blocks } : {}), ...(readBack.length ? { read_back: readBack } : {}) };
  return outcomeOf({ callId, packageId: HOUSE_TOOL_ID, status: "succeeded", via: "tool_call", args, durationMs: 0, result: { reply: { text: skipped.length ? `${fullText} ${skipped.join(" ")}` : fullText }, data, actions: [] } });
}
