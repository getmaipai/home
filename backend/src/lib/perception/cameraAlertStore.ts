import { db } from "@/db";
import { cameraAlertRules } from "@/db/schema";
import { CameraAlertRule } from "@maipai/spec/gen/ts/camera-alert-rule.js";
import { eq } from "drizzle-orm";
import type { CameraAlertRule as Rule } from "@maipai/spec/gen/ts/camera-alert-rule.js";

export function listCameraAlertRules(): Rule[] {
  return db.select().from(cameraAlertRules).all().flatMap((row) => {
    const parsed = CameraAlertRule.safeParse(row.rule);
    return parsed.success ? [parsed.data] : [];
  });
}
export function getCameraAlertRule(id: string): Rule | null { return listCameraAlertRules().find((rule) => rule.id === id) ?? null; }
export function saveCameraAlertRule(rule: Rule, createdAt?: string): void {
  const now = new Date().toISOString();
  const old = db.select({ createdAt: cameraAlertRules.createdAt }).from(cameraAlertRules).where(eq(cameraAlertRules.id, rule.id)).get();
  db.insert(cameraAlertRules).values({ id: rule.id, rule, createdAt: createdAt ?? old?.createdAt ?? now, updatedAt: now }).onConflictDoUpdate({ target: cameraAlertRules.id, set: { rule, updatedAt: now } }).run();
}
export function deleteCameraAlertRule(id: string): boolean { const found = getCameraAlertRule(id); if (!found) return false; db.delete(cameraAlertRules).where(eq(cameraAlertRules.id, id)).run(); return true; }
