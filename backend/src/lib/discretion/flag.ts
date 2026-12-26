import { DISCRETION_ENABLED_KEY } from "@/settings/discretionKeys";

/** Off unless the household setting is exactly true. Off means observe only: no existing behavior changes. */
export function discretionEnabled(settings: { get(key: string): unknown }): boolean {
  return settings.get(DISCRETION_ENABLED_KEY) === true;
}
