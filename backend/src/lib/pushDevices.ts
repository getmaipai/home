export type PushDevice = { deviceId: string; endpoint: string };

function parseHttpsEndpoint(endpoint: string): URL | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  return url.protocol === "https:" ? url : null;
}

export function setPushDevice(
  list: readonly PushDevice[],
  deviceId: string,
  endpoint: string | null,
): PushDevice[] {
  const next = list.map((device) => ({ ...device }));
  const index = next.findIndex((device) => device.deviceId === deviceId);
  if (endpoint === null) {
    if (index >= 0) next.splice(index, 1);
    return next;
  }
  const url = parseHttpsEndpoint(endpoint);
  if (!url) return next;
  const device: PushDevice = { deviceId, endpoint: url.toString() };
  if (index >= 0) next[index] = device;
  else next.push(device);
  return next;
}
