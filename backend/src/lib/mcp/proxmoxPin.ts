// P9: pinned Proxmox MCP server. Stack installs it into a uv venv at
// <stackData>/engines/proxmox-mcp/<version>/venv; Home only locates the console script there.
export const PROXMOX_MCP_PIN = {
  name: "proxmox-mcp-server",
  version: "3.1.2",
  licence: "MIT",
  source: "https://github.com/ry-ops/proxmox-mcp-server/archive/refs/tags/v3.1.2.tar.gz",
  sha256: "550082830e0356126e112687175c588a08bdda4b8538893a59802bd716f0ca6c",
  engineName: "proxmox-mcp",
  script: "proxmox-mcp-server",
} as const;
