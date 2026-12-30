import { mayConnectAgents } from "@/lib/codingAccounts";
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, refuseWith } from "@/lib/openapi";
import { listPlayableVoices, isPlayableVoiceId } from "@/lib/voiceList";
import { requireAuth, requireRole } from "@/middleware/auth";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { PersonRow } from "@/types";
import { getHouseholdSettingValue, listValues, setValue, resetValue, parseScope, assertCanAccessScope, SHARE_FREE_BUSY_KEY, mayShareFreeBusy } from "@/lib/settings";
import { getRegistry } from "@/lib/settingsRegistry";
import { ensureCodingPiecesFresh } from "@/lib/stackCodingPieces";
import { isCodingStackKey, pushCodingSettings } from "@/lib/stackCodingSync";
import { syncStackDiskConfig } from "@/lib/storage";
import { issueApiToken, revokeApiToken, listApiKeys, listApiKeysForAdmin, createApiKey, renameApiKey, revokeApiKey, codeAdmission, CreateApiKeyInput } from "@/lib/apiKeys";
import { createGitConnection, listGitConnections, listGitConnectionsForAdmin, revokeGitConnection, CreateGitConnectionInput, GitConnectionError } from "@/lib/gitConnections";
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import { SettingsChange } from "@maipai/spec/gen/ts/settings-change.js";
import { listSettingsChanges } from "@/lib/settingsAudit";
import { closeRobotDeviceCommandChannels, listRobotsPairedUnderPerson, publishSettingsChanged } from "@/lib/deviceCommands";
import { listDevicesByKind } from "@/lib/devices";
import { renderClipBundle } from "@/lib/robotClips";
import { personaWriteRefusal } from "@/lib/companionsApp";
import { robotLinkProblem } from "@/lib/robotLinkChoices";
import { ROBOT_COMPANION_KEY, ROBOT_CONTROLS_KEY, ROBOT_GUISE_KEY, robotAssignmentRefusal } from "@/lib/robotCompanion";
import { refreshHomeAssistantEvents } from "@/lib/integrations/homeAssistant";
import { refreshSafetyAlarmSensors } from "@/lib/safetyAlarm";
import { validateWebSources } from "@/lib/retrieval/webSources";
import { validateCustomHosts } from "@/lib/blocklists/customHosts";
import { checkSearchInstance } from "@/lib/searchInstanceCheck";
import { applyEngineWhere, validateRemoteEngineSetting, ENGINE_WHERE_KEY, refreshConfiguredEngineLink } from "@/lib/remoteStackSettings";
import { canBindHubPort, configuredHubPort, configuredLanExposure, HUB_PORT_IN_USE_MESSAGE, HUB_PORT_SETTING } from "@/lib/networkSettings";
import { packagesLosingCapability, reconcileCapabilities, removalConfirmation } from "@/lib/capabilityReconcile";
import { detectLanIps } from "@/lib/hubEndpoints";
import { scheduleHubRestart } from "@/lib/hubRestart";
import { turnOnTailscaleAccess, setTailscaleRenewalActive } from "@/lib/tailscale";
import { closeRobotSttSockets } from "@/routes/stt";
import { startRobotHosts, stopRobotHosts } from "@/lib/robotHost";
import { getStackClient } from "@/lib/stackEngine";
import { StackError } from "@/lib/stack/errors";
import { raiseIssue } from "@/lib/issues";
import { isHostGuardSetting, writeHostGuardTuning } from "@/lib/hostGuardTuning";
import { apiError } from "@/lib/apiErrorCopy";
import { isOwnerOrAdmin } from "@/lib/access";
import { listIssues, resolveIssue } from "@/lib/issues";
import { cachedInstallStatus } from "@/lib/installStatus";
import { cachedRoleHealth } from "@/lib/roleHealth";
import { listBackups } from "@/lib/backup";
import { backupCardState } from "@/lib/backupFreshness";
import { restoreCheckConcern } from "@/lib/restoreCheck";
import { SetupState } from "@maipai/spec/gen/ts/setup-state.js";
import { setupState as setupStateTable } from "@/db/schema";
import { speakerAgeBand } from "@/lib/ageBand";
import { effectiveMode } from "@/lib/retrieval/sourceMode";
import { getSettingsAreas } from "@/lib/settingsAreas";
import { formatMessage, type MessageDescriptor } from "@/lib/failureCopy";
import { issueStillTrue } from "@/lib/issueStillTrue";
import { barkConfigured, sendBarkMessage } from "@/lib/barkChannel";
import { addConnector, approveConnector, connectorView, listConnectorRows, reviewConnector, setConnectorToken } from "@/lib/mcp/registry";
import { CONNECTOR_PRESETS, presetInstalled } from "@/lib/mcp/presets";
export const settingsRoutes = apiRouter();

const ConnectorInput = z.object({
  name: z.string().trim().min(1).max(100), enabled: z.boolean().optional(), toolAllowlist: z.array(z.string().min(1).max(200)).max(100),
  transport: z.discriminatedUnion("kind", [z.object({ kind: z.literal("http"), url: z.string().url() }), z.object({ kind: z.literal("stdio"), command: z.string().min(1).max(500), args: z.array(z.string().max(1000)).max(100), env: z.record(z.string(), z.string()).optional() })]).optional(),
  callTimeoutMs: z.number().int().min(100).max(120000).optional(), maxResultBytes: z.number().int().min(256).max(1048576).optional(), token: z.string().min(1).max(4096).optional(), preset: z.string().optional(), address: z.string().max(2000).optional(), tokenHeader: z.string().min(1).max(100).optional(),
}).refine((value) => value.transport !== undefined || value.preset !== undefined, { message: "Provide either a transport or a preset" });
const ConnectorView = z.object({ id: z.string(), name: z.string(), enabled: z.boolean(), transport: z.unknown(), pins: z.record(z.string(), z.unknown()), has_token: z.boolean(), preset: z.string().nullable(), installed: z.boolean().nullable(), tools: z.array(z.object({ name: z.string(), description: z.string(), changed: z.boolean(), approved: z.boolean(), read_only: z.boolean() })).optional() });
settingsRoutes.openapi(createRoute({ method: "get", path: "/connectors", tags: ["Settings"], summary: "List MCP connectors", middleware: [requireRole("owner", "admin")] as const, responses: { 200: { content: { "application/json": { schema: z.object({ connectors: z.array(ConnectorView) }) } }, description: "Configured connectors." }, ...errorResponses({ 403: "Admin only" }) } }), async (c) => {
  const connectors = listConnectorRows().map(connectorView);
  return c.json({ connectors }, 200);
});
settingsRoutes.openapi(createRoute({ method: "post", path: "/connectors", tags: ["Settings"], summary: "Add MCP connector", middleware: [requireRole("owner", "admin")] as const, request: { body: { content: { "application/json": { schema: ConnectorInput } } } }, responses: { 201: { content: { "application/json": { schema: ConnectorView } }, description: "Connector added." }, ...errorResponses({ 400: "Invalid connector" }) } }), async (c) => {
  const body = c.req.valid("json"); let row; try { row = addConnector(body); } catch (e) { return c.json({ error: e instanceof Error ? e.message : "The connector could not be added. Check the details and try again." }, 400); }
  return c.json(connectorView(row), 201);
});
settingsRoutes.openapi(createRoute({ method: "get", path: "/connectors/{id}/review", tags: ["Settings"], summary: "Review MCP tools", middleware: [requireRole("owner", "admin")] as const, request: { params: z.object({ id: z.string() }) }, responses: { 200: { content: { "application/json": { schema: z.object({ tools: ConnectorView.shape.tools }) } }, description: "Current tool definitions." }, ...errorResponses({ 404: "Connector not found" }) } }), async (c) => {
  const tools = await reviewConnector(c.req.valid("param").id); return tools ? c.json({ tools }, 200) : c.json({ error: "Connector not found" }, 404);
});
settingsRoutes.openapi(createRoute({ method: "post", path: "/connectors/{id}/approve", tags: ["Settings"], summary: "Approve MCP tool definitions", middleware: [requireRole("owner", "admin")] as const, request: { params: z.object({ id: z.string() }), body: { content: { "application/json": { schema: z.object({ read_only: z.record(z.string(), z.boolean()).optional() }).optional() } } } }, responses: { 200: { content: { "application/json": { schema: z.object({ tools: ConnectorView.shape.tools }) } }, description: "Tool definitions pinned." }, ...errorResponses({ 404: "Connector not found" }) } }), async (c) => {
  const tools = await approveConnector(c.req.valid("param").id, c.req.valid("json")?.read_only); return tools ? c.json({ tools }, 200) : c.json({ error: "Connector not found" }, 404);
});

settingsRoutes.openapi(createRoute({
  method: "post", path: "/bark/test", tags: ["Settings"], summary: "Send an encrypted Bark test to the signed-in person",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ sent: z.boolean() }) } }, description: "Test push result." }, ...errorResponses({ 401: "Not signed in", 403: "Bark is not configured for this person" }) },
}), async (c) => {
  const actor = c.get("person");
  if (!barkConfigured(actor.id)) return c.json({ error: "Set up Bark on your own profile first." }, 403);
  return c.json({ sent: await sendBarkMessage(actor.id, "MaiPai test", "Your encrypted Bark test arrived.", "active") }, 200);
});

const AttentionItemSchema = z.object({
  id: z.string(), kind: z.enum(["problem", "missing", "not_set_up"]), area: z.string(), title: z.string(), line: z.string(),
  since: z.string().nullable().optional(), action: z.object({ label: z.string(), href: z.string() }),
});
const AttentionStateSchema = z.object({ state: z.enum(["ok", "missing", "problem", "off", "not_set_up"]), summary: z.string() });
const AttentionSchema = z.object({ items: z.array(AttentionItemSchema), areas: z.record(z.string(), AttentionStateSchema) });
type AttentionItem = z.infer<typeof AttentionItemSchema>;
const ATTENTION_COPY = {
  personal: /*i18n*/ { id: "settings.attention.personal.summary", message: "Your settings" },
  repairsOne: /*i18n*/ { id: "settings.attention.repairs.one", message: "1 repair needs attention" },
  repairsMany: /*i18n*/ { id: "settings.attention.repairs.many", message: "{count} repairs need attention" },
  backupKeyTitle: /*i18n*/ { id: "settings.attention.backup_key.title", message: "No backup key saved." },
  backupKeyLine: /*i18n*/ { id: "settings.attention.backup_key.line", message: "If this computer breaks, nothing comes back." },
  backupKeyAction: /*i18n*/ { id: "settings.attention.backup_key.action", message: "Save backup key" },
  setupComplete: /*i18n*/ { id: "settings.attention.setup.complete", message: "Setup complete" },
  setupTodo: /*i18n*/ { id: "settings.attention.setup.todo", message: "Finish setting up" },
  installTitle: /*i18n*/ { id: "settings.attention.install.title", message: "AI setup needs attention." },
  installFailed: /*i18n*/ { id: "settings.attention.install.failed", message: "The AI setup did not finish." },
  installRunningTitle: /*i18n*/ { id: "settings.attention.install.running.title", message: "AI setup is still running." },
  installRunningLine: /*i18n*/ { id: "settings.attention.install.running.line", message: "Home will finish setting up when it can." },
  aiOpen: /*i18n*/ { id: "settings.attention.ai.open", message: "Open AI and models" },
  aiReady: /*i18n*/ { id: "settings.attention.ai.ready", message: "Ready" },
  aiNoInstall: /*i18n*/ { id: "settings.attention.ai.no_install", message: "No install in progress" },
  aiSetup: /*i18n*/ { id: "settings.attention.ai.setup", message: "AI setup" },
  healthTitle: /*i18n*/ { id: "settings.attention.health.title", message: "Chat is not ready." },
  healthLine: /*i18n*/ { id: "settings.attention.health.line", message: "The AI service needs attention before it can answer." },
  repairsOpen: /*i18n*/ { id: "settings.attention.repairs.open", message: "Open Repairs" },
  backupsEmptyTitle: /*i18n*/ { id: "settings.attention.backups.empty.title", message: "No backups yet." },
  backupsEmptyLine: /*i18n*/ { id: "settings.attention.backups.empty.line", message: "If this computer breaks, your family has nothing to restore." },
  backupCardNoneTitle: /*i18n*/ { id: "settings.attention.backup_card.none.title", message: "Your backups are only on this computer." },
  backupCardNoneLine: /*i18n*/ { id: "settings.attention.backup_card.none.line", message: "If this computer is lost, your people, chats and memories are lost too. Add a drive or another computer to keep a copy." },
  backupCardNoneAction: /*i18n*/ { id: "settings.attention.backup_card.none.action", message: "Add a backup place" },
  backupCardOldTitle: /*i18n*/ { id: "settings.attention.backup_card.old.title", message: "Your newest backup that is not on this computer is {days} days old." },
  backupCardOldLine: /*i18n*/ { id: "settings.attention.backup_card.old.line", message: "Run a backup now so a recent copy is safe away from this computer." },
  backupCardOldAction: /*i18n*/ { id: "settings.attention.backup_card.old.action", message: "Run a backup now" },
  restoreCheckFailedTitle: /*i18n*/ { id: "settings.attention.restore_check.failed.title", message: "The last restore check failed." },
  restoreCheckFailedLine: /*i18n*/ { id: "settings.attention.restore_check.failed.line", message: "{reason} Run a backup now so the next check has a good copy." },
  restoreCheckStaleTitle: /*i18n*/ { id: "settings.attention.restore_check.stale.title", message: "Your backups have not been test-restored in {days} days." },
  restoreCheckNeverTitle: /*i18n*/ { id: "settings.attention.restore_check.never.title", message: "Your backups have not been test-restored yet." },
  restoreCheckStaleLine: /*i18n*/ { id: "settings.attention.restore_check.stale.line", message: "Home checks this once a week while nobody is using it. If it keeps missing, run a backup now." },
  restoreCheckAction: /*i18n*/ { id: "settings.attention.restore_check.action", message: "Open backups" },
  backupsOpen: /*i18n*/ { id: "settings.attention.backups.open", message: "Set up backups" },
  backupsOne: /*i18n*/ { id: "settings.attention.backups.one", message: "1 backup" },
  backupsMany: /*i18n*/ { id: "settings.attention.backups.many", message: "{count} backups" },
  backupsKeySaved: /*i18n*/ { id: "settings.attention.backups.key_saved", message: " · key saved" },
  backupsKeyMissing: /*i18n*/ { id: "settings.attention.backups.key_missing", message: " · key not saved" },
  backupsEmptySummary: /*i18n*/ { id: "settings.attention.backups.empty.summary", message: "No backups yet" },
  robotsTitle: /*i18n*/ { id: "settings.attention.robots.title", message: "No robots connected yet." },
  robotsLine: /*i18n*/ { id: "settings.attention.robots.line", message: "Your robots have not checked in with this home." },
  appsOpen: /*i18n*/ { id: "settings.attention.apps.open", message: "Open apps and devices" },
  robotsOff: /*i18n*/ { id: "settings.attention.robots.off", message: "Robots off" },
  robotsOne: /*i18n*/ { id: "settings.attention.robots.one", message: "1 robot" },
  robotsMany: /*i18n*/ { id: "settings.attention.robots.many", message: "{count} robots" },
  robotsConnected: /*i18n*/ { id: "settings.attention.robots.connected", message: " connected" },
  robotsWaiting: /*i18n*/ { id: "settings.attention.robots.waiting", message: " waiting" },
  robotsEmpty: /*i18n*/ { id: "settings.attention.robots.empty", message: "No robots yet" },
  searchTitle: /*i18n*/ { id: "settings.attention.search.title", message: "Web search has no address." },
  searchLine: /*i18n*/ { id: "settings.attention.search.line", message: "Home cannot reach your search service yet." },
  searchOpen: /*i18n*/ { id: "settings.attention.search.open", message: "Set up web search" },
  searchOff: /*i18n*/ { id: "settings.attention.search.off", message: "Web search off" },
  searchSetup: /*i18n*/ { id: "settings.attention.search.setup", message: "Set up web search" },
  searchReady: /*i18n*/ { id: "settings.attention.search.ready", message: "Web search ready" },
};
const attentionCopy = (key: keyof typeof ATTENTION_COPY, values?: Record<string, string | number>) => formatMessage(ATTENTION_COPY[key], values);

const attentionRoute = createRoute({
  method: "get", path: "/attention", tags: ["Settings"], summary: "Settings status summary",
  description: "A read-only view of existing setup, repair, install, health, backup, robot, and search state.",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: AttentionSchema } }, description: "Settings items needing attention and area summaries." }, ...errorResponses({ 401: "Not signed in" }) },
});

settingsRoutes.openapi(attentionRoute, async (c) => {
  const actor = c.get("person");
  const band = speakerAgeBand(actor, new Date());
  // Apply the age and role gates before touching any household source.
  if (band === "child") return c.json({ items: [], areas: {} }, 200);
  const personalAreas = () => {
    const settings = getSettingsAreas().areas.find((area) => area.id === "settings");
    const personalIds = settings?.groups.find((group) => group.label === "You")?.sections ?? [];
    return Object.fromEntries(personalIds.map((id) => [id, { state: "ok" as const, summary: attentionCopy("personal") }]));
  };
  if (band === "teen" || actor.role === "guest") return c.json({ items: [], areas: personalAreas() }, 200);
  if (!isOwnerOrAdmin(actor)) return c.json({ items: [], areas: personalAreas() }, 200);

  const items: AttentionItem[] = [];
  const areas: Record<string, { state: "ok" | "missing" | "problem" | "off" | "not_set_up"; summary: string }> = {};
  const source = async <T,>(read: () => T | Promise<T>, apply: (value: T) => void) => { try { apply(await read()); } catch { /* A failed source has no item and cannot fail the page. */ } };

  await source(async () => {
    const issues = await Promise.all(listIssues().map(async (issue) => ({ issue, stillTrue: await issueStillTrue(issue) })));
    for (const { issue, stillTrue } of issues) if (!stillTrue) resolveIssue(issue.source, issue.key, { suppressNotification: true });
    return issues.filter((row) => row.stillTrue).map((row) => row.issue);
  }, (issues) => {
    if (issues.length) {
      for (const issue of issues.filter((row) => !(row.source === "backup" && row.key === "freshness"))) items.push({ id: `repair-${issue.id}`, kind: "problem", area: "advanced", title: issue.title, line: issue.detail, since: issue.created_at ?? null, action: { label: attentionCopy("repairsOpen"), href: "/repairs" } });
      areas.advanced = { state: "problem", summary: issues.length === 1 ? attentionCopy("repairsOne") : attentionCopy("repairsMany", { count: issues.length }) };
    }
  });
  await source(() => {
    const row = db.select({ value: setupStateTable.value }).from(setupStateTable).limit(1).get();
    return row ? SetupState.parse(JSON.parse(row.value)) : null;
  }, (setup) => {
    const step = setup?.steps.find((row) => row.id === "backup_key");
    if (step && step.status !== "done") items.push({ id: "backup-key", kind: "not_set_up", area: "backups", title: attentionCopy("backupKeyTitle"), line: attentionCopy("backupKeyLine"), action: { label: attentionCopy("backupKeyAction"), href: "/settings/system/storage" } });
    areas.household = { state: step?.status === "done" ? "ok" : "not_set_up", summary: step?.status === "done" ? attentionCopy("setupComplete") : attentionCopy("setupTodo") };
  });
  await source(() => cachedInstallStatus(), (install) => {
    if (!install) return;
    if (["engine_failed", "failed", "stalled", "out_of_space"].includes(install.state)) items.push({ id: "install", kind: "problem", area: "ai", title: attentionCopy("installTitle"), line: install.problem ?? attentionCopy("installFailed"), action: { label: attentionCopy("aiOpen"), href: "/settings/ai-media/models" } });
    else if (install.state === "installing_engine" || install.state === "downloading") items.push({ id: "install-progress", kind: "not_set_up", area: "ai", title: attentionCopy("installRunningTitle"), line: attentionCopy("installRunningLine"), action: { label: attentionCopy("aiOpen"), href: "/settings/ai-media/models" } });
    areas.ai = { state: install.state === "failed" || install.state === "engine_failed" || install.state === "stalled" || install.state === "out_of_space" ? "problem" : install.state === "none" || install.state === "ready" ? "ok" : "not_set_up", summary: install.state === "ready" ? attentionCopy("aiReady") : install.state === "none" ? attentionCopy("aiNoInstall") : attentionCopy("aiSetup") };
  });
  await source(() => cachedRoleHealth("chat"), (health) => {
    if (health?.availability === "unavailable") items.push({ id: "engine-health", kind: "problem", area: "ai", title: attentionCopy("healthTitle"), line: attentionCopy("healthLine"), action: { label: attentionCopy("repairsOpen"), href: "/repairs" } });
  });
  await source(() => backupCardState(), (card) => {
    if (card?.state === "none") items.push({ id: "backup-offmachine", kind: "missing", area: "backups", title: attentionCopy("backupCardNoneTitle"), line: attentionCopy("backupCardNoneLine"), action: { label: attentionCopy("backupCardNoneAction"), href: "/settings/system/storage" } });
    if (card?.state === "overdue") items.push({ id: "backup-offmachine", kind: "problem", area: "backups", title: attentionCopy("backupCardOldTitle", { days: card.days }), line: attentionCopy("backupCardOldLine"), action: { label: attentionCopy("backupCardOldAction"), href: "/settings/system/storage" } });
  });
  await source(() => ({ backups: listBackups(), saved: getHouseholdSettingValue("backups.emergency_kit_saved_at") }), ({ backups, saved }) => {
    // SAFE-04: one backup card. The off-machine card already says there is nothing safe to restore from.
    if (backups.length === 0 && !items.some((item) => item.id === "backup-offmachine")) items.push({ id: "backups-empty", kind: "missing", area: "backups", title: attentionCopy("backupsEmptyTitle"), line: attentionCopy("backupsEmptyLine"), action: { label: attentionCopy("backupsOpen"), href: "/settings/system/storage" } });
    areas.backups = { state: backups.length ? "ok" : "missing", summary: backups.length ? `${backups.length === 1 ? attentionCopy("backupsOne") : attentionCopy("backupsMany", { count: backups.length })}${saved ? attentionCopy("backupsKeySaved") : attentionCopy("backupsKeyMissing")}` : attentionCopy("backupsEmptySummary") };
  });
  await source(() => restoreCheckConcern(), (concern) => {
    if (!concern) return;
    const href = "/settings/system/storage";
    if (concern.kind === "failed") items.push({ id: "restore-check", kind: "problem", area: "backups", title: attentionCopy("restoreCheckFailedTitle"), line: attentionCopy("restoreCheckFailedLine", { reason: concern.reason }), action: { label: attentionCopy("restoreCheckAction"), href } });
    else items.push({ id: "restore-check", kind: "problem", area: "backups", title: concern.days === null ? attentionCopy("restoreCheckNeverTitle") : attentionCopy("restoreCheckStaleTitle", { days: concern.days }), line: attentionCopy("restoreCheckStaleLine"), action: { label: attentionCopy("restoreCheckAction"), href } });
  });
  await source(() => ({ robots: listDevicesByKind("robot"), enabled: getHouseholdSettingValue("home.robots.enabled") === true }), ({ robots, enabled }) => {
    const connected = robots.filter((robot) => Boolean(robot.lastSeenAt));
    if (enabled && robots.length && !connected.length) items.push({ id: "robots-never-connected", kind: "not_set_up", area: "apps", title: attentionCopy("robotsTitle"), line: attentionCopy("robotsLine"), action: { label: attentionCopy("appsOpen"), href: "/settings/devices/robots" } });
    areas.apps = { state: !enabled ? "off" : robots.length && !connected.length ? "not_set_up" : "ok", summary: !enabled ? attentionCopy("robotsOff") : robots.length ? `${robots.length === 1 ? attentionCopy("robotsOne") : attentionCopy("robotsMany", { count: robots.length })}${connected.length ? attentionCopy("robotsConnected") : attentionCopy("robotsWaiting")}` : attentionCopy("robotsEmpty") };
  });
  await source(() => ({ address: String(getHouseholdSettingValue("search.searxng_url") ?? "").trim(), enabled: effectiveMode("web", "adult") !== "offline" }), ({ address, enabled }) => {
    if (!address && enabled) items.push({ id: "search-address", kind: "missing", area: "search", title: attentionCopy("searchTitle"), line: attentionCopy("searchLine"), action: { label: attentionCopy("searchOpen"), href: "/settings/ai-media/search" } });
    areas.search = { state: !enabled ? "off" : !address ? "missing" : "ok", summary: !enabled ? attentionCopy("searchOff") : !address ? attentionCopy("searchSetup") : attentionCopy("searchReady") };
  });
  return c.json({ items, areas }, 200);
});

async function applySettingSideEffects(scope: string, key: string, value: unknown, actor: PersonRow, preflight = false): Promise<{ status: 400 | 409; error: string } | null> {
  // Only a household owner or admin reaches the checks that touch the machine; anyone else falls through to setValue's own 403.
  const mayCheck = preflight && scope === "household" && isOwnerOrAdminActor(actor);
  if (mayCheck && key === "network.tailnet_access" && value === true) {
    try { await turnOnTailscaleAccess(actor, true); }
    catch { return { status: 400, error: "Could not enable away access. Check the connection and try again." }; }
  }
  if (mayCheck && isHostGuardSetting(key)) {
    try { writeHostGuardTuning((candidate) => candidate === key ? value : getHouseholdSettingValue(candidate)); }
    catch { return { status: 409, error: "Home could not update the Mac self-check settings. Check Repairs and try again." }; }
  }
  if (!preflight && scope === "household" && key === "home.robots.enabled" && value === false) {
    await stopRobotHosts(); closeRobotDeviceCommandChannels(); closeRobotSttSockets();
  }
  if (!preflight) {
    if (scope === "household" && key === "home.robots.enabled" && value === true) await startRobotHosts();
    if (scope === "household" && key === "search.searxng_url") await checkSearchInstance({ force: true });
    if (scope === "household" && key === "network.tailnet_access" && value !== true) setTailscaleRenewalActive(false);
    if (scope === "household" && key === ENGINE_WHERE_KEY) await applyEngineWhere(value);
    else if (scope === "household" && ["engines.stack.remote.host", "engines.stack.remote.ssh_port", "engines.stack.remote.local_port", "engines.stack.remote.allow_tailnet"].includes(key)) refreshConfiguredEngineLink();
    publishSettingsChanged(scope, key, value);
    if (scope === "household" && isCodingStackKey(key)) await pushCodingSettings([key]);
    if (scope === "household" && ["storage.warn_free_gb", "storage.critical_free_gb"].includes(key)) await syncStackDiskConfig();
    if (scope === "household" && ["home.base_url", "home.access_token"].includes(key)) refreshHomeAssistantEvents();
    if (scope === "household" && key === "safety.alarm.sensors") refreshSafetyAlarmSensors();
    if (scope === "household" && ["network.lan_exposure", "network.hub_port"].includes(key)) scheduleHubRestart();
  }
  return null;
}

export function refreshRobotClips(deviceIds: string[]): void {
  for (const deviceId of deviceIds) {
    void renderClipBundle(deviceId).catch(() => {
      console.error("[robot-clips] settings render failed; check Repairs to retry the bundle");
    });
  }
}

// `value` is genuinely arbitrary JSON (its real shape depends on the
// key's selector in the registry, validated at the lib layer, not by
// this schema) - `z.unknown()` documents that honestly rather than
// pretending a narrower type.
export const ResolvedSettingSchema = z.object({
  key: z.string(),
  value: z.unknown(),
  source: z.enum(["user", "default", "package", "sync"]),
  label: z.string(),
  help: z.string().optional(),
  level: z.enum(["basic", "advanced", "expert"]),
  secret: z.boolean(),
  isSet: z.boolean().optional(),
  does: z.string().optional(),
  state: z.string().optional(),
  reason: z.string().optional(),
  layer: z.enum(["person", "household", "band", "default"]).optional(),
  locked: z.boolean().optional(),
});

// The registry itself: declarative metadata (labels, defaults, help), not
// a person's data. Gated behind sign-in for consistency with the rest of
// the API rather than any real sensitivity concern.
const registryRoute = createRoute({
  method: "get",
  path: "/registry",
  tags: ["Settings"],
  summary: "Every declared settings key's metadata",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.array(SettingsKey) } }, description: "The full registry." },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
settingsRoutes.openapi(registryRoute, (c) => c.json(getRegistry(), 200));

const capabilitiesRoute = createRoute({
  method: "get",
  path: "/capabilities",
  tags: ["Settings"],
  summary: "Settings capabilities the signed-in viewer may need to draw their pages",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ robotsEnabled: z.boolean(), familyCalendar: z.boolean().describe("The signed-in person may use the family calendar") }) } }, description: "Boolean capabilities derived from household settings." },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
settingsRoutes.openapi(capabilitiesRoute, (c) => c.json({ robotsEnabled: getHouseholdSettingValue("home.robots.enabled") === true, familyCalendar: mayShareFreeBusy(c.get("person")) }, 200));

// SETTINGS-AUDIT-01: recent owner and admin changes to safety-relevant settings, by role only (rule 6a).
settingsRoutes.openapi(createRoute({
  method: "get", path: "/changes", tags: ["Settings"],
  summary: "Recent changes to safety settings",
  description: "Owner and admin only. Each row names the setting, the layer, the actor's role and the new value, never a person.",
  middleware: [requireRole("owner", "admin")] as const,
  request: { query: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50).optional() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ changes: z.array(SettingsChange) }) } }, description: "Newest first." }, ...errorResponses({ 401: "Not signed in", 403: "Only an owner or admin can see this" }) },
}), (c) => {
  const { limit } = c.req.valid("query");
  return c.json({ changes: listSettingsChanges(limit ?? 50) }, 200);
});

const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Settings"],
  summary: "Resolved settings values for a scope",
  middleware: [requireAuth] as const,
  request: {
    query: z.object({
      scope: z.string().openapi({ param: { name: "scope", in: "query" }, example: "household" }),
      key: z.string().optional(),
    }),
  },
  responses: {
    200: { content: { "application/json": { schema: z.array(ResolvedSettingSchema) } }, description: "Every key resolved for this scope." },
    ...errorResponses({ 400: "Invalid scope, or scope is missing", 401: "Not signed in", 403: "Not allowed to read this scope" }),
  },
});
settingsRoutes.openapi(listRoute, (c) => {
  const actor = c.get("person");
  const query = c.req.valid("query");
  const result = listValues(actor, query.scope, query.key);
  // A code review (2026-09-06) found a "settingsErrorResponse(result)"
  // helper here that every call site immediately destructured back into
  // an identical c.json(...) call - pure indirection removed in favor of
  // this direct ternary, which type-checks the same way
  // lib/openapi.ts's errorResponses() comment already explains (the
  // literal status resolves per-branch either way).
  if (!result.ok) {
    return result.status === 400 ? c.json({ error: result.error }, 400) : c.json({ error: result.error }, 403);
  }
  return c.json(result.value, 200);
});

const putRoute = createRoute({
  method: "put",
  path: "/",
  tags: ["Settings"],
  summary: "Set one settings value",
  middleware: [requireAuth] as const,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ scope: z.string(), key: z.string(), value: z.unknown(), confirmRemoval: z.boolean().optional() }),
        },
      },
    },
  },
  responses: {
    200: { content: { "application/json": { schema: ResolvedSettingSchema } }, description: "The value as stored." },
    409: { content: { "application/json": { schema: z.object({ error: z.string(), readiness: z.unknown().optional() }) } }, description: "Coding mode is not ready or the Stack could not start the switch; the host guard file could not be updated." },
    ...errorResponses({ 400: "Invalid scope/key/value, or a newer value already exists", 401: "Not signed in", 403: "A child needs a parent to choose a voice, or only the person may change their own voice" }),
  },
});
settingsRoutes.openapi(putRoute, async (c) => {
  const actor = c.get("person");
  const body = c.req.valid("json");
  if (body.value === undefined) return c.json({ error: "scope, key, and value are required" }, 400);
  if (body.scope === "household") {
    if (body.key === HUB_PORT_SETTING && typeof body.value === "number" && body.value !== configuredHubPort()) {
      const exposure = configuredLanExposure();
      if (!canBindHubPort(body.value, exposure, detectLanIps())) return c.json({ error: HUB_PORT_IN_USE_MESSAGE }, 400);
    }
    const refusal = await validateRemoteEngineSetting(body.key, body.value);
    if (refusal) return c.json({ error: refusal }, 400);
    const sourcesRefusal = validateWebSources(body.key, body.value);
    if (sourcesRefusal) return c.json({ error: sourcesRefusal }, 400);
    const hostsRefusal = validateCustomHosts(body.key, body.value);
    if (hostsRefusal) return c.json({ error: hostsRefusal }, 400);
  }
  // ROBOT-VOICE-01: authorization decides first; only an allowed writer learns whether a voice is on this hub.
  const voiceDefinition = getRegistry().find((entry) => entry.key === body.key);
  const voiceScope = parseScope(body.scope);
  if (voiceDefinition?.range?.options_from === "voices.tts" && body.value !== voiceDefinition.default && voiceScope?.kind === voiceDefinition.scope && assertCanAccessScope(actor, voiceScope, "write").ok) {
    const available = await listPlayableVoices();
    if (typeof body.value !== "string" || !isPlayableVoiceId(available, body.value)) return c.json(apiError("voice_not_on_hub"), 400);
  }
  // CAP-GATE-01: packages that require what is being turned off are named
  // first; nothing is saved or removed until the person confirms.
  const roleOff = body.scope === "household" && body.value === "off" ? /^engines\.([a-z]+)\.choice$/.exec(body.key)?.[1] : undefined;
  const warning = roleOff ? removalConfirmation(packagesLosingCapability([roleOff])) : null;
  if (warning && body.confirmRemoval !== true) return c.json({ error: warning }, 400);
  // ROBOT-COMPANION-01: a robot's controls and companion must agree; only an admin reaches this (anyone else gets setValue's 403 below).
  const assignScope = /^device:([a-z0-9-]+)$/.exec(body.scope);
  if (assignScope && (body.key === ROBOT_CONTROLS_KEY || body.key === ROBOT_COMPANION_KEY) && isOwnerOrAdminActor(actor)) {
    const refusal = robotAssignmentRefusal(assignScope[1]!, body.key, body.value) ?? (body.key === ROBOT_COMPANION_KEY && typeof body.value === "string" ? robotLinkProblem(actor, body.value) : null);
    if (refusal) return c.json({ error: refusal }, 400);
  }
  if (assignScope && body.key === ROBOT_GUISE_KEY && isOwnerOrAdminActor(actor) && typeof body.value === "string" && body.value) {
    const refusal = robotAssignmentRefusal(assignScope[1]!, ROBOT_COMPANION_KEY, body.value);
    if (refusal) return c.json({ error: refusal }, 400);
  }
  // COMPANIONS-APP-01: a person's companion must fit their own type (a child's list holds child companions only).
  if (body.key === "persona.active_id") {
    const personaRefusal = personaWriteRefusal(body.scope, body.value);
    if (personaRefusal) return c.json({ error: personaRefusal }, 400);
  }
  // FAMILY-CAL-01: a paired device may be shared, so it can switch free/busy sharing off but never on.
  if (body.key === SHARE_FREE_BUSY_KEY && body.value !== false && c.get("deviceId")) {
    return c.json({ error: "Turn on sharing from your own sign-in on your own browser, not on a paired device." }, 403);
  }
  const refusal = await applySettingSideEffects(body.scope, body.key, body.value, actor, true);
  if (refusal) return refuseWith(c, refusal);
  const result = await setValue(actor, body.scope, body.key, body.value);
  if (!result.ok) {
    return result.status === 400 ? c.json({ error: result.error }, 400) : c.json({ error: result.error }, 403);
  }
  if (warning) await reconcileCapabilities();
  // Repeat the shared effects with the committed value; the first pass was
  // the refusal check and did not change persisted settings.
  await applySettingSideEffects(body.scope, body.key, result.value.value, actor);
  const personScope = /^person:([a-z0-9-]+)$/.exec(body.scope);
  if (personScope && body.key === "tts.voice_id") refreshRobotClips(listRobotsPairedUnderPerson(personScope[1]!));
  const robotVoiceScope = /^device:([a-z0-9-]+)$/.exec(body.scope);
  if (robotVoiceScope && (body.key === "robot.voice.id" || body.key === ROBOT_CONTROLS_KEY || body.key === ROBOT_COMPANION_KEY || body.key === ROBOT_GUISE_KEY)) refreshRobotClips([robotVoiceScope[1]!]);
  if (body.scope === "household" && body.key === "safety.alarm.sensors") {
    refreshRobotClips(listDevicesByKind("robot").map((device) => device.id));
  }
  return c.json(result.value, 200);
});

const resetRoute = createRoute({
  method: "post",
  path: "/reset",
  tags: ["Settings"],
  summary: "Reset one settings value to its default",
  middleware: [requireAuth] as const,
  request: {
    body: { content: { "application/json": { schema: z.object({ scope: z.string(), key: z.string() }) } } },
  },
  responses: {
    // `success: true` was this route's whole response body before the
    // richer ResolvedSetting body landed; a code review (2026-09-04)
    // flagged replacing it outright as a repurposed field under
    // CLAUDE.md > Compatibility's "API changes are additive" rule (no
    // current caller reads it, but the rule exists for the clients that
    // will) - kept alongside the richer body rather than dropped, so the
    // schema below is the ResolvedSetting shape plus that one extra field.
    200: {
      content: { "application/json": { schema: ResolvedSettingSchema.extend({ success: z.literal(true) }) } },
      description: "Reset to default.",
    },
    409: { content: { "application/json": { schema: z.object({ error: z.string() }) } }, description: "The Mac self-check settings file could not be updated." },
    ...errorResponses({ 400: "Invalid scope/key", 401: "Not signed in", 403: "Not allowed to write this scope" }),
  },
});
settingsRoutes.openapi(resetRoute, async (c) => {
  const actor = c.get("person");
  const body = c.req.valid("json");
  if (body.scope === "household" && body.key === HUB_PORT_SETTING) {
    const defaultPort = Number(getRegistry().find((key) => key.key === HUB_PORT_SETTING)?.default);
    if (defaultPort !== configuredHubPort() && !canBindHubPort(defaultPort, configuredLanExposure(), detectLanIps())) {
      return c.json({ error: HUB_PORT_IN_USE_MESSAGE }, 400);
    }
  }
  const resetAssignScope = /^device:([a-z0-9-]+)$/.exec(body.scope);
  if (resetAssignScope && body.key === ROBOT_CONTROLS_KEY && isOwnerOrAdminActor(actor)) {
    const refusal = robotAssignmentRefusal(resetAssignScope[1]!, body.key, "child");
    if (refusal) return c.json({ error: refusal }, 400);
  }
  const refusal = await applySettingSideEffects(body.scope, body.key, getRegistry().find((key) => key.key === body.key)?.default, actor, true);
  if (refusal) return refuseWith(c, refusal);
  const result = resetValue(actor, body.scope, body.key);
  if (!result.ok) {
    return result.status === 400 ? c.json({ error: result.error }, 400) : c.json({ error: result.error }, 403);
  }
  await applySettingSideEffects(body.scope, body.key, result.value.value, actor);
  const resetRobotVoiceScope = /^device:([a-z0-9-]+)$/.exec(body.scope);
  if (resetRobotVoiceScope && (body.key === "robot.voice.id" || body.key === ROBOT_CONTROLS_KEY || body.key === ROBOT_COMPANION_KEY)) refreshRobotClips([resetRobotVoiceScope[1]!]);
  return c.json({ ...result.value, success: true as const }, 200);
});

// Session C step 8 (session-c-brain-and-voice.md): the interim per-person
// API token (lib/apiKeys.ts keeps it as a compatibility key) that
// authenticates POST /v1/chat/completions and the Wyoming satellite
// server until F's real device tokens (session-f-platform-and-trust.md
// step 6) land. Not modeled as a settings key despite the plan's own
// "API token setting" phrasing: a settings value round-trips (readable
// back through GET), which is exactly wrong for a bearer credential -
// this generates and returns the raw token EXACTLY ONCE, the same
// personal-access-token UX every service with this kind of credential
// uses, and never again after that.
const apiTokenGenerateRoute = createRoute({
  method: "post",
  path: "/api-token",
  tags: ["Settings"],
  summary: "Generate a new API token for the signed-in person, replacing any existing one",
  middleware: [requireAuth] as const,
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ token: z.string() }) } },
      description: "The raw token - shown exactly once. It cannot be retrieved again; generate a new one to rotate.",
    },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
settingsRoutes.openapi(apiTokenGenerateRoute, (c) => {
  const actor = c.get("person");
  return c.json({ token: issueApiToken(actor.id) }, 200);
});

const apiTokenRevokeRoute = createRoute({
  method: "delete",
  path: "/api-token",
  tags: ["Settings"],
  summary: "Revoke the signed-in person's API token, if one exists",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Revoked (or there was none)." },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
settingsRoutes.openapi(apiTokenRevokeRoute, (c) => {
  const actor = c.get("person");
  revokeApiToken(actor.id);
  return c.json({ success: true as const }, 200);
});

// CODE-KEYS-01: the personal key store (lib/apiKeys.ts). The secret is in the create response only, once.
const ApiKeySchema = z.object({
  id: z.string(), person_id: z.string(), name: z.string(), scopes: z.array(z.enum(["turn", "code", "settings", "diagnose", "engine", "perception", "notes"])),
  created_at: z.string(), expires_at: z.string(), revoked_at: z.string().nullable(),
  status: z.enum(["active", "expired", "revoked", "suspended"]),
  suspended_reason: z.string().nullable(),
  last_used_at: z.string().nullable(), last_used_from: z.object({ place: z.enum(["home_network", "away"]), address: z.string() }).nullable(),
  limits: z.object({ requests_per_minute: z.number().int().min(1) }), hint: z.string(), provenance: z.string(), hlc: z.string(),
});
const AdminApiKeyPersonParam = z.object({ personId: z.string(), id: z.string().regex(/^key_[a-z0-9]{6,}$/) });
const AdminApiKeySchema = ApiKeySchema.pick({ id: true, person_id: true, scopes: true, status: true, created_at: true, expires_at: true, revoked_at: true, hint: true });
const keyIdParam = z.object({ id: z.string().regex(/^key_[a-z0-9]{6,}$/) });

settingsRoutes.openapi(createRoute({
  method: "get", path: "/coding-access", tags: ["Settings"],
  summary: "Whether the signed-in person may open their Coding key settings",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ allowed: z.boolean(), can_create: z.boolean(), accounts: z.boolean() }) } }, description: "Access to the person's own Coding keys and whether a new key may be made now." }, ...errorResponses({ 401: "Not signed in" }) },
}), (c) => {
  const actor = c.get("person");
  const admission = codeAdmission(actor);
  const hasUsableCodeKey = listApiKeys(actor).some((key) => key.scopes.includes("code") && key.status !== "revoked" && key.status !== "expired");
  return c.json({ allowed: admission === "ok" || hasUsableCodeKey, can_create: admission === "ok", accounts: mayConnectAgents(actor) }, 200);
});

settingsRoutes.openapi(createRoute({
  method: "get", path: "/api-keys", tags: ["Settings"],
  summary: "List the signed-in person's keys (never a secret)",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ keys: z.array(ApiKeySchema) }) } }, description: "The person's keys." }, ...errorResponses({ 401: "Not signed in" }) },
}), async (c) => {
  await ensureCodingPiecesFresh();
  return c.json({ keys: listApiKeys(c.get("person")) }, 200);
});

settingsRoutes.openapi(createRoute({
  method: "post", path: "/api-keys", tags: ["Settings"],
  summary: "Make a key. The secret is returned in this response only.",
  middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: CreateApiKeyInput } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ key: ApiKeySchema, secret: z.string() }) } }, description: "The new key and its secret, shown once." },
    ...errorResponses({ 400: "The key details or the person's access do not allow this key", 401: "Not signed in" }) },
}), (c) => {
  try { return c.json(createApiKey(c.get("person"), c.req.valid("json")), 200); }
  catch (e) { return c.json({ error: e instanceof Error ? e.message : "The key could not be made. Check the details and try again." }, 400); }
});

settingsRoutes.openapi(createRoute({
  method: "patch", path: "/api-keys/{id}", tags: ["Settings"],
  summary: "Rename one of the signed-in person's keys",
  middleware: [requireAuth] as const,
  request: { params: keyIdParam, body: { content: { "application/json": { schema: z.object({ name: z.string().trim().min(1).max(60) }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Renamed." },
    ...errorResponses({ 401: "Not signed in", 404: "No such key" }) },
}), (c) => {
  const found = renameApiKey(c.get("person").id, c.req.valid("param").id, c.req.valid("json").name);
  return found ? c.json({ success: true as const }, 200) : c.json(apiError("setting_key_gone"), 404);
});

settingsRoutes.openapi(createRoute({
  method: "delete", path: "/api-keys/{id}", tags: ["Settings"],
  summary: "Revoke one of the signed-in person's keys",
  middleware: [requireAuth] as const,
  request: { params: keyIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Revoked." },
    ...errorResponses({ 401: "Not signed in", 404: "No such key" }) },
}), (c) => {
  const found = revokeApiKey(c.get("person").id, c.req.valid("param").id);
  return found ? c.json({ success: true as const }, 200) : c.json(apiError("setting_key_gone"), 404);
});

settingsRoutes.openapi(createRoute({
  method: "get", path: "/api-keys/people/{personId}", tags: ["Settings"],
  summary: "Admin read of a person's keys: scopes, status, dates and key hints (no names, hosts or use)",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: z.object({ personId: z.string() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ keys: z.array(AdminApiKeySchema) }) } }, description: "The person's keys, without names, addresses or use details." },
    ...errorResponses({ 401: "Not signed in", 403: "Not allowed", 404: "No such person" }) },
}), async (c) => {
  const target = db.select().from(people).where(eq(people.id, c.req.valid("param").personId)).get() as PersonRow | undefined;
  if (!target || target.deletedAt) return c.json(apiError("setting_person_gone"), 404);
  await ensureCodingPiecesFresh();
  return c.json({ keys: listApiKeysForAdmin(target) }, 200);
});

settingsRoutes.openapi(createRoute({
  method: "delete", path: "/api-keys/people/{personId}/{id}", tags: ["Settings"],
  summary: "Admin revoke of one coding key for a person",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: AdminApiKeyPersonParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Revoked." }, ...errorResponses({ 401: "Not signed in", 403: "Not allowed", 404: "No such person or key" }) },
}), (c) => {
  const { personId, id } = c.req.valid("param");
  const target = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  if (!target || target.deletedAt || !listApiKeys(target).some((key) => key.id === id && key.scopes.includes("code"))) return c.json(apiError("coding_key_gone"), 404);
  revokeApiKey(personId, id);
  return c.json({ success: true as const }, 200);
});

settingsRoutes.openapi(createRoute({
  method: "delete", path: "/api-keys/people/{personId}", tags: ["Settings"],
  summary: "Admin revoke all coding keys for a person",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: z.object({ personId: z.string() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ revoked: z.number().int().nonnegative() }) } }, description: "All coding keys were revoked." }, ...errorResponses({ 401: "Not signed in", 403: "Not allowed", 404: "No such person" }) },
}), (c) => {
  const { personId } = c.req.valid("param");
  const target = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  if (!target || target.deletedAt) return c.json(apiError("setting_person_gone"), 404);
  const ids = listApiKeys(target).filter((key) => key.scopes.includes("code") && key.status !== "revoked").map((key) => key.id);
  for (const id of ids) revokeApiKey(personId, id);
  return c.json({ revoked: ids.length }, 200);
});

// CODE-GIT-01: git host connections. The token goes in on create and never comes back out of any route.
const GitConnectionSchema = z.object({
  id: z.string(), person_id: z.string(), kind: z.enum(["github", "gitea"]), host: z.string(), account: z.string(),
  status: z.enum(["active", "expired", "revoked", "failing"]), expires_at: z.string().nullable(), created_at: z.string(), provenance: z.string(), hlc: z.string(),
});
const AdminGitConnectionSchema = GitConnectionSchema.pick({ id: true, person_id: true, kind: true, status: true, created_at: true, expires_at: true });
const gitIdParam = z.object({ id: z.string().regex(/^gitc-[a-z0-9]{6,}$/) });
const AdminGitParam = z.object({ personId: z.string(), id: z.string().regex(/^gitc-[a-z0-9]{6,}$/) });

settingsRoutes.openapi(createRoute({
  method: "get", path: "/git-connections", tags: ["Settings"],
  summary: "List the signed-in person's git connections (never a token)",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ connections: z.array(GitConnectionSchema) }) } }, description: "The person's git connections." }, ...errorResponses({ 401: "Not signed in" }) },
}), (c) => c.json({ connections: listGitConnections(c.get("person")) }, 200));

settingsRoutes.openapi(createRoute({
  method: "post", path: "/git-connections", tags: ["Settings"],
  summary: "Connect GitHub or Gitea with an access token. The token is checked once, stored encrypted and never returned.",
  middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: CreateGitConnectionInput } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ connection: GitConnectionSchema }) } }, description: "The new connection." },
    ...errorResponses({ 400: "The details, the token or the person's access do not allow this connection", 401: "Not signed in" }) },
}), async (c) => {
  try { return c.json({ connection: await createGitConnection(c.get("person"), c.req.valid("json")) }, 200); }
  catch (e) { return c.json({ error: e instanceof GitConnectionError ? e.message : "The connection could not be made. Check the details and try again." }, 400); }
});

settingsRoutes.openapi(createRoute({
  method: "delete", path: "/git-connections/{id}", tags: ["Settings"],
  summary: "Revoke one of the signed-in person's git connections and wipe its token",
  middleware: [requireAuth] as const,
  request: { params: gitIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Revoked." }, ...errorResponses({ 401: "Not signed in", 404: "No such connection" }) },
}), (c) => revokeGitConnection(c.get("person").id, c.req.valid("param").id)
  ? c.json({ success: true as const }, 200)
  : c.json({ error: "No such git connection. Reload the list and try again." }, 404));

settingsRoutes.openapi(createRoute({
  method: "get", path: "/git-connections/people/{personId}", tags: ["Settings"],
  summary: "Admin read of a person's git connections: kind, status and dates only (no host, account or repository names)",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: z.object({ personId: z.string() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ connections: z.array(AdminGitConnectionSchema) }) } }, description: "The person's connections, without names." }, ...errorResponses({ 401: "Not signed in", 403: "Not allowed", 404: "No such person" }) },
}), (c) => {
  const target = db.select().from(people).where(eq(people.id, c.req.valid("param").personId)).get() as PersonRow | undefined;
  if (!target || target.deletedAt) return c.json(apiError("setting_person_gone"), 404);
  return c.json({ connections: listGitConnectionsForAdmin(target) }, 200);
});

settingsRoutes.openapi(createRoute({
  method: "delete", path: "/git-connections/people/{personId}/{id}", tags: ["Settings"],
  summary: "Admin revoke of one git connection for a person",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: AdminGitParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Revoked." }, ...errorResponses({ 401: "Not signed in", 403: "Not allowed", 404: "No such person or connection" }) },
}), (c) => {
  const { personId, id } = c.req.valid("param");
  const target = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  if (!target || target.deletedAt || !revokeGitConnection(personId, id)) return c.json({ error: "No such git connection. Reload the list and try again." }, 404);
  return c.json({ success: true as const }, 200);
});

function isOwnerOrAdminActor(actor: { role: string }): boolean {
  return isOwnerOrAdmin(actor);
}
// INTEG-P6: the preset catalog and per-connector tokens (kept at the end so the settings copy references above keep their lines).
settingsRoutes.openapi(createRoute({ method: "get", path: "/connectors/presets", tags: ["Settings"], summary: "List MCP connector presets", middleware: [requireRole("owner", "admin")] as const, responses: { 200: { content: { "application/json": { schema: z.object({ presets: z.array(z.object({ key: z.string(), name: z.string(), launch: z.enum(["supervised_stdio", "http"]), read_only: z.boolean(), advanced: z.boolean(), admin_only: z.boolean(), installed: z.boolean(), tool_allowlist: z.array(z.string()) })) }) } }, description: "The preset catalog and whether each can run on this hub." }, ...errorResponses({ 403: "Admin only" }) } }), (c) => {
  const presets = CONNECTOR_PRESETS.map((preset) => ({ key: preset.key, name: preset.name, launch: preset.launch, read_only: preset.readOnly, advanced: preset.advanced, admin_only: preset.adminOnly, installed: presetInstalled(preset), tool_allowlist: preset.toolAllowlist }));
  return c.json({ presets }, 200);
});
settingsRoutes.openapi(createRoute({ method: "put", path: "/connectors/{id}/token", tags: ["Settings"], summary: "Set or clear a connector's token", middleware: [requireRole("owner", "admin")] as const, request: { params: z.object({ id: z.string() }), body: { content: { "application/json": { schema: z.object({ token: z.string().min(1).max(4096).nullable() }) } } } }, responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true), has_token: z.boolean() }) } }, description: "Token stored (or cleared when null)." }, ...errorResponses({ 404: "Connector not found" }) } }), (c) => {
  const { token } = c.req.valid("json");
  if (!setConnectorToken(c.req.valid("param").id, token)) return c.json({ error: "Connector not found" }, 404);
  return c.json({ ok: true as const, has_token: token !== null }, 200);
});
