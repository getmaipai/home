import type { Geometry } from "@/lib/findThing";

/** Measured Camera Module 3 Wide width, used only until the robot reports its own. */
export const DEFAULT_ROBOT_GEOMETRY: Geometry = {
  hfov_deg: 75,
  vfov_deg: 46.7,
  yaw_min_deg: -170,
  yaw_max_deg: 170,
  pitch_min_deg: -30,
  pitch_max_deg: 30,
};

const geometries = new Map<string, Geometry>();

export function rememberGeometry(deviceId: string, geometry: Geometry): void {
  geometries.set(deviceId, geometry);
}

export function geometryOf(deviceId: string): Geometry | null {
  return geometries.get(deviceId) ?? null;
}

export function __resetRobotGeometryForTests(): void { geometries.clear(); }
