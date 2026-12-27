import type { Geometry } from "@/lib/findThing";

const geometries = new Map<string, Geometry>();

export function rememberGeometry(deviceId: string, geometry: Geometry): void {
  geometries.set(deviceId, geometry);
}

export function geometryOf(deviceId: string): Geometry | null {
  return geometries.get(deviceId) ?? null;
}

export function __resetRobotGeometryForTests(): void { geometries.clear(); }
