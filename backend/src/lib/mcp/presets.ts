// P6 (#1366): the connector preset catalog for Settings > Connectors. A preset fills in the
// transport, the read-only tool allowlist and the secret's place; the person adds an address and a key.
// Write tools stay off: an allowlist keeps them out of the list, and nothing is usable until an admin
// approves each pinned tool definition. Allowlists ported from the homelab probe branch (read tools only).
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ConnectorConfig } from "./connector";
import { stackDataDir } from "@/lib/localStackService";
import { PROXMOX_MCP_PIN } from "./proxmoxPin";

export type PresetKey = "proxmox" | "homeassistant" | "other";
export type ConnectorPreset = {
  key: PresetKey;
  name: string;
  /** Home runs the server itself as a supervised stdio process, or reaches one the person already runs. */
  launch: "supervised_stdio" | "http";
  readOnly: boolean;
  advanced: boolean;
  adminOnly: boolean;
  toolAllowlist: string[];
  /** Env var that carries the key for a stdio server; an http server gets it as a header instead. */
  tokenEnv?: string;
  addressEnv?: string;
  fixedEnv?: Record<string, string>;
  /** The server program Home launches, found on PATH or at the env override. */
  binary?: { command: string; args: string[]; envOverride: string };
  /** A read tool and a write tool for the probe script (a write tool must be refused). */
  probe?: { tool: string; args: Record<string, unknown>; writeTool: string };
};

export const PROXMOX_READ_TOOLS = [
  "list_nodes", "get_node_status", "get_node_version", "get_node_apt_update", "list_vms", "get_vm_status", "get_vm_config",
  "list_containers", "get_container_status", "get_container_config", "list_storage", "get_node_storage_status", "get_cluster_status",
  "get_cluster_resources", "list_cluster_tasks", "get_task_status", "get_task_log", "list_backup_jobs", "get_ha_status",
  "list_ha_resources", "list_node_disks", "get_disk_smart",
];
// ha-mcp in read-only mode. Left out: ha_manage_* (writes), ha_get_logs (untrusted text), ha_get_camera_image (binary),
// ha_eval_template, ha_report_issue.
export const HOME_ASSISTANT_READ_TOOLS = [
  "ha_get_overview", "ha_search", "ha_get_state", "ha_get_entity", "ha_get_history", "ha_get_device", "ha_list_floors_areas",
  "ha_list_services", "ha_get_system_health", "ha_config_get_automation", "ha_config_get_script", "ha_config_get_scene",
  "ha_config_list_helpers", "ha_config_get_calendar_events", "ha_get_todo", "ha_get_zone", "ha_get_integration", "ha_get_automation_traces",
];

export const CONNECTOR_PRESETS: ConnectorPreset[] = [
  {
    key: "proxmox", name: "Proxmox (read-only)", launch: "supervised_stdio", readOnly: true, advanced: false, adminOnly: false,
    toolAllowlist: PROXMOX_READ_TOOLS, tokenEnv: "PROXMOX_TOKEN_VALUE", addressEnv: "PROXMOX_HOST", fixedEnv: { PROXMOX_READ_ONLY: "true" },
    binary: { command: "proxmox-mcp-server", args: [], envOverride: "MAIPAI_PROXMOX_MCP_BIN" },
    probe: { tool: "get_cluster_resources", args: {}, writeTool: "start_vm" },
  },
  {
    key: "homeassistant", name: "Home Assistant's own MCP server (advanced)", launch: "http", readOnly: true, advanced: true, adminOnly: true,
    toolAllowlist: HOME_ASSISTANT_READ_TOOLS,
    probe: { tool: "ha_get_overview", args: {}, writeTool: "ha_manage_updates" },
  },
  { key: "other", name: "Other", launch: "http", readOnly: false, advanced: false, adminOnly: false, toolAllowlist: [] },
];

export function presetByKey(key: string): ConnectorPreset | undefined { return CONNECTOR_PRESETS.find((preset) => preset.key === key); }

function binaryPath(preset: ConnectorPreset): string | null {
  if (!preset.binary) return null;
  // P9: env override wins when it points at a non-empty file; otherwise the Stack-installed venv.
  const override = process.env[preset.binary.envOverride];
  if (override && existsSync(override) && statSync(override).size > 0) return override;
  if (preset.key !== "proxmox") return null;
  const versionDir = join(stackDataDir(), "engines", PROXMOX_MCP_PIN.engineName, PROXMOX_MCP_PIN.version);
  const candidate = join(versionDir, "venv", "bin", PROXMOX_MCP_PIN.script);
  return existsSync(candidate) && existsSync(join(versionDir, ".env-ready")) ? candidate : null;
}
/** Whether the preset can run on this hub. An http preset always can; a supervised one needs its bundled program. */
export function presetInstalled(preset: ConnectorPreset): boolean { return preset.launch === "http" || binaryPath(preset) !== null; }

export type PresetOptions = { tokenId?: string; tlsFingerprint?: string; caBundle?: string };

/** Strip scheme and path from an address; returns host and port (port undefined when absent). */
function splitAddress(address: string): { host: string; port?: string } {
  let rest = address.includes("://") ? address.slice(address.indexOf("://") + 3) : address;
  const slash = rest.search(/[/?#]/);
  if (slash >= 0) rest = rest.slice(0, slash);
  const colon = rest.lastIndexOf(":");
  if (colon > -1 && /^\d+$/.test(rest.slice(colon + 1))) return { host: rest.slice(0, colon), port: rest.slice(colon + 1) };
  return { host: rest };
}

/** The transport for a preset: the supervised stdio launch (token and address in the child's env only) or the http address. */
export function presetTransport(preset: ConnectorPreset, address: string, token?: string, options?: PresetOptions): ConnectorConfig["transport"] | null {
  if (preset.launch === "http") return { kind: "http", url: address };
  const command = binaryPath(preset);
  if (!command || !preset.binary) return null;
  // P9: minimal child env, not process.env. PATH/HOME/LANG carry over; fixedEnv applies last so nothing overrides it.
  const env: Record<string, string> = {};
  for (const key of ["PATH", "HOME", "LANG"]) if (process.env[key]) env[key] = process.env[key]!;
  const { host, port } = splitAddress(address);
  if (preset.addressEnv) env[preset.addressEnv] = host;
  if (port) env.PROXMOX_PORT = port;
  if (options?.tokenId) {
    // Split at the LAST "!": everything before is the user, everything after is the token name.
    const bang = options.tokenId.lastIndexOf("!");
    if (bang > -1) { env.PROXMOX_USER = options.tokenId.slice(0, bang); env.PROXMOX_TOKEN_NAME = options.tokenId.slice(bang + 1); }
  }
  if (preset.tokenEnv && token) env[preset.tokenEnv] = token;
  if (options?.tlsFingerprint) env.PROXMOX_TLS_FINGERPRINT = options.tlsFingerprint;
  if (options?.caBundle) env.PROXMOX_CA_BUNDLE = options.caBundle;
  Object.assign(env, preset.fixedEnv);
  return { kind: "stdio", command, args: [], env };
}
