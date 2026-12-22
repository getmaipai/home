// Homelab MCP connectors: the read-only servers on the mcp-gateway container (LXC 137 on fsociety,
// 172.19.210.87:8811, one mcp-proxy serving /servers/<name>/mcp: proxmox, frigate, synology, homeassistant). The gateway's firewall admits only
// the hubs (Mac Studio .246, maipai-home .52), so the URL needs no secret. Every server there also
// runs in its own read-only mode; the allowlists below are the second lock. Write tools stay off
// until Jesse approves each server (homelab docs: docs/services/mcp-gateway.md).
// An admin adds one through Settings > Connectors (POST /settings/connectors) with these values,
// then reviews and approves the pinned definitions, marking each tool read-only.
import type { ConnectorConfig } from "./connector";

export type HomelabConnector = {
  key: string;
  name: string;
  status: "ready" | "blocked";
  transport: ConnectorConfig["transport"];
  toolAllowlist: string[];
  probe: { tool: string; args: Record<string, unknown>; expect: RegExp; writeTool: string };
};

const GATEWAY = "http://172.19.210.87:8811/servers";

export const HOMELAB_CONNECTORS: HomelabConnector[] = [
  {
    key: "proxmox",
    name: "Proxmox (read-only)",
    status: "ready",
    transport: { kind: "http", url: `${GATEWAY}/proxmox/mcp` },
    toolAllowlist: [
      "list_nodes",
      "get_node_status",
      "get_node_version",
      "get_node_apt_update",
      "list_vms",
      "get_vm_status",
      "get_vm_config",
      "list_containers",
      "get_container_status",
      "get_container_config",
      "list_storage",
      "get_node_storage_status",
      "get_cluster_status",
      "get_cluster_resources",
      "list_cluster_tasks",
      "get_task_status",
      "get_task_log",
      "list_backup_jobs",
      "get_ha_status",
      "list_ha_resources",
      "list_node_disks",
      "get_disk_smart",
    ],
    probe: { tool: "get_cluster_resources", args: {}, expect: /mcp-gateway|frigate/, writeTool: "start_vm" },
  },
  {
    key: "frigate",
    name: "Frigate (read-only)",
    status: "ready",
    transport: { kind: "http", url: `${GATEWAY}/frigate/mcp` },
    toolAllowlist: [
      "frigate_list_cameras",
      "frigate_get_events",
      "frigate_get_event",
      "frigate_get_stats",
      "frigate_get_recordings",
    ],
    probe: { tool: "frigate_get_events", args: { limit: 20 }, expect: /start_time|Street_Cam|camera/i, writeTool: "frigate_delete_event" },
  },
  {
    key: "synology",
    name: "Synology D8 (read-only)",
    status: "ready",
    transport: { kind: "http", url: `${GATEWAY}/synology/mcp` },
    // DSM user mcp-readonly: users group, File Station + Synology Photos, photo share read-only.
    // download_* are left out: they write files on the NAS.
    toolAllowlist: [
      "list_photos",
      "list_photo_collections",
      "get_photo",
      "list_shares",
      "list_files",
      "search_files",
      "get_file_info",
      "get_dir_size",
    ],
    probe: { tool: "list_shares", args: {}, expect: /photo/i, writeTool: "download_file" },
  },
  {
    key: "homeassistant",
    name: "Home Assistant (read-only)",
    status: "ready",
    transport: { kind: "http", url: `${GATEWAY}/homeassistant/mcp` },
    // ha-mcp with READ_ONLY_MODE. Left out: ha_manage_* (writes), ha_get_logs (untrusted text),
    // ha_get_camera_image (binary), ha_eval_template, ha_report_issue.
    toolAllowlist: [
      "ha_get_overview",
      "ha_search",
      "ha_get_state",
      "ha_get_entity",
      "ha_get_history",
      "ha_get_device",
      "ha_list_floors_areas",
      "ha_list_services",
      "ha_get_system_health",
      "ha_config_get_automation",
      "ha_config_get_script",
      "ha_config_get_scene",
      "ha_config_list_helpers",
      "ha_config_get_calendar_events",
      "ha_get_todo",
      "ha_get_zone",
      "ha_get_integration",
      "ha_get_automation_traces",
    ],
    probe: { tool: "ha_get_overview", args: {}, expect: /light|sensor|entit/i, writeTool: "ha_manage_updates" },
  },
];
