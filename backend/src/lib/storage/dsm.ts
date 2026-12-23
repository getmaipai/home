// INTEG-P5 (design section 3.3, section 8 F6): the storage adapter for a Synology DSM box, on its webapi entry.cgi.
// Login is SYNO.API.Auth v7 with format=sid; with an otp code the login also asks for a device token (the response's
// data.did), and later logins send that device_id instead of the otp, so the code is asked once. Error codes: 403 means
// the second factor is missing, 400/401/402 mean bad credentials, a network failure means unreachable. F6: a non-admin
// account is refused the storage API with error 105; the adapter answers `{problem:"over_privileged"}` and never asks
// for admin silently. No secrets ride in any returned value or log.
import type { Disk, StorageAdapter, StorageAlert, StorageSystem, Volume } from "./adapter";

export type DsmLoginInput = {
  address: string;
  account: string;
  password: string;
  /** A one-time code from the authenticator app; asked once, then replaced by the device token. */
  otp?: string;
  /** The device token a previous otp login handed back; sent as device_id, with no otp. */
  deviceToken?: string;
  fetch?: typeof fetch;
};

export type DsmLoginResult = { ok: true; sid: string; deviceToken?: string } | { ok: false; problem: string };

type EntryJson = { success?: boolean; data?: Record<string, unknown>; error?: { code?: number } };

async function entryGet(address: string, params: Record<string, string>, fetchImpl: typeof fetch): Promise<EntryJson | null> {
  const query = new URLSearchParams({ ...params, format: "sid" });
  let response: Response;
  try {
    response = await fetchImpl(`${address.replace(/\/+$/, "")}/webapi/entry.cgi?${query.toString()}`);
  } catch {
    return null;
  }
  if (!response.ok) return null;
  try { return JSON.parse(await response.text()) as EntryJson; } catch { return null; }
}

/** One login attempt. With an otp the response carries a device token (data.did); with a device token there is no otp. */
export async function dsmLogin(input: DsmLoginInput): Promise<DsmLoginResult> {
  const fetchImpl = input.fetch ?? fetch;
  const useOtp = input.otp !== undefined && input.otp !== "";
  const params: Record<string, string> = { api: "SYNO.API.Auth", version: "7", method: "login", account: input.account, passwd: input.password };
  if (useOtp) Object.assign(params, { otp_code: input.otp!, enable_device_token: "yes" });
  else if (input.deviceToken !== undefined && input.deviceToken !== "") params.device_id = input.deviceToken;
  const body = await entryGet(input.address, params, fetchImpl);
  if (body === null) return { ok: false, problem: "unreachable" };
  if (body.success === true && typeof body.data?.sid === "string") {
    const did = typeof body.data.did === "string" ? body.data.did : undefined;
    return did === undefined ? { ok: true, sid: body.data.sid } : { ok: true, sid: body.data.sid, deviceToken: did };
  }
  const code = body.error?.code;
  if (code === 403) return { ok: false, problem: "needs_2fa" };
  if (code === 400 || code === 401 || code === 402) return { ok: false, problem: "bad_login" };
  return { ok: false, problem: "unreachable" };
}

const num = (value: unknown): number => {
  const parsed = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

export type DsmAdapterInput = Omit<DsmLoginInput, "otp">;

/** The adapter over one DSM box. Every call logs in first: with a device token when one was handed back, otherwise plain. */
export function createDsmAdapter(input: DsmAdapterInput): StorageAdapter {
  const fetchImpl = input.fetch ?? fetch;
  const login = (): Promise<{ ok: true; sid: string } | { ok: false; problem: string }> =>
    dsmLogin({ address: input.address, account: input.account, password: input.password, ...(input.deviceToken === undefined ? {} : { deviceToken: input.deviceToken }), fetch: fetchImpl })
      .then((result) => (result.ok ? { ok: true as const, sid: result.sid } : { ok: false as const, problem: result.problem }));
  // One authenticated call. A null body means the box never answered; a non-zero error code rides back with the data
  // so callers can tell F6's 105 (this account is not allowed the storage API) from a plain refusal.
  const call = async (params: Record<string, string>): Promise<{ data: Record<string, unknown>; errorCode: number } | null> => {
    const session = await login();
    if (!session.ok) return null;
    const body = await entryGet(input.address, { ...params, _sid: session.sid }, fetchImpl);
    if (body === null) return null;
    if (body.success !== true) return { data: {}, errorCode: body.error?.code ?? 0 };
    return { data: (body.data ?? {}) as Record<string, unknown>, errorCode: 0 };
  };

  return {
    // load_info carries both the volumes and the disks in one call.
    async volumes(): Promise<Volume[] | { problem: string }> {
      const result = await call({ api: "SYNO.Storage.CGI.Storage", version: "1", method: "load_info" });
      if (result === null) return { problem: "unreachable" };
      if (result.errorCode === 105) return { problem: "over_privileged" };
      const raw = Array.isArray(result.data.volumes) ? result.data.volumes : [];
      return raw.map((item) => {
        const volume = item as { id?: unknown; devPath?: unknown; status?: unknown; size?: { total?: unknown; used?: unknown; free?: unknown } };
        const totalBytes = num(volume.size?.total);
        const usedBytes = num(volume.size?.used);
        const freeBytes = num(volume.size?.free) || Math.max(0, totalBytes - usedBytes);
        return {
          name: String(volume.devPath ?? volume.id ?? "volume"),
          totalBytes,
          usedBytes,
          freeBytes,
          percent: totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0,
          status: String(volume.status ?? "unknown"),
        };
      });
    },
    async disks(): Promise<Disk[] | { problem: string }> {
      const result = await call({ api: "SYNO.Storage.CGI.Storage", version: "1", method: "load_info" });
      if (result === null) return { problem: "unreachable" };
      if (result.errorCode === 105) return { problem: "over_privileged" };
      const raw = Array.isArray(result.data.disks) ? result.data.disks : Array.isArray(result.data.drives) ? result.data.drives : [];
      return raw.map((item) => {
        const disk = item as { id?: unknown; devPath?: unknown; model?: unknown; status?: unknown };
        return { name: String(disk.devPath ?? disk.id ?? "disk"), model: String(disk.model ?? "unknown"), status: String(disk.status ?? "unknown") };
      });
    },
    async system(): Promise<StorageSystem | { problem: string }> {
      const result = await call({ api: "SYNO.DSM.Info", version: "1", method: "getinfo" });
      if (result === null) return { problem: "unreachable" };
      if (result.errorCode === 105) return { problem: "over_privileged" };
      const data = result.data;
      return { model: String(data.model ?? data.product_model ?? "unknown"), version: String(data.version ?? data.dsm_version ?? "unknown"), uptimeSeconds: num(data.uptime) };
    },
    // The alert list lives under SYNO.Core.System; a box that refuses it simply has no alerts to show.
    async alerts(): Promise<StorageAlert[] | { problem: string }> {
      const result = await call({ api: "SYNO.Core.System", version: "1", method: "list" });
      if (result === null) return [];
      if (result.errorCode === 105) return { problem: "over_privileged" };
      const raw = Array.isArray(result.data.alerts) ? result.data.alerts : [];
      return raw.map((item) => {
        const alert = item as { level?: unknown; severity?: unknown; message?: unknown; text?: unknown };
        return { severity: String(alert.level ?? alert.severity ?? "info"), message: String(alert.message ?? alert.text ?? "") };
      });
    },
  };
}
