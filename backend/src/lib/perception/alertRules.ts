import type { CameraAlertRule as Rule } from "@maipai/spec/gen/ts/camera-alert-rule.js";
import type { RecognitionResult } from "@maipai/spec/gen/ts/recognition-result.js";

export type AlertContext = { localTime: { day: number; hhmm: string }; homeMode: "away" | "home"; cameraZones: string[]; eventId: string; camera: string };
export type AlertState = Record<string, number>;
const mins = (s: string) => { const [h, m] = s.split(":").map(Number); return h! * 60 + m!; };
const keyFor = (r: Rule, c: AlertContext) => r.cooldown.scope === "camera" ? c.camera : r.cooldown.scope === "rule" ? r.id : c.eventId;
function matches(r: Rule, x: RecognitionResult): boolean {
  const m = r.match;
  switch (m.kind) {
    case "person": return !!x.people?.length;
    case "known_person": return !!x.people?.some(p => p.known);
    case "unknown_person": return !!x.people?.some(p => !p.known);
    case "vehicle": return !!x.vehicles?.length;
    case "known_plate": return !!x.vehicles?.some(v => v.plate?.known && (!m.plates?.length || m.plates.includes(v.plate.known)));
    case "unknown_plate": return !!x.vehicles?.some(v => v.plate && !v.plate.known);
    case "package_left": return !!x.packages?.some(p => p.state === "left");
    case "package_taken": return !!x.packages?.some(p => p.state === "taken");
    case "carrier": return !!x.carriers?.some(c => !m.carriers?.length || m.carriers.includes(c.brand));
    case "animal": return !!x.objects?.some(o => ["cat", "dog", "bird", "horse"].includes(o.label));
  }
}
export function evaluate(rule: Rule, result: RecognitionResult, state: AlertState, now: number, ctx: AlertContext): { send: boolean; reason: string; text: string; channels?: Rule["channels"] } {
  const hold = (reason: string) => ({ send: false, reason, text: "" });
  if (!rule.enabled) return hold("Rule is disabled.");
  if (rule.cameras.length && !rule.cameras.includes(ctx.camera)) return hold("Camera does not match.");
  if (rule.zones.length && !rule.zones.some(z => ctx.cameraZones.includes(z))) return hold("Zone does not match.");
  const windows = rule.when.windows ?? [];
  if (windows.length && !windows.some(w => { const t = mins(ctx.localTime.hhmm), a = mins(w.from), b = mins(w.to); return w.days.includes(ctx.localTime.day) && (a <= b ? t >= a && t <= b : t >= a || t <= b); })) return hold("Outside the rule's time windows.");
  if (rule.when.home_mode !== "any" && rule.when.home_mode !== ctx.homeMode) return hold("Home mode does not match.");
  if (!matches(rule, result)) return hold("Recognition did not find the requested match.");
  if ((result.confidence ?? 0) < rule.min_confidence) return hold("Recognition confidence is below the minimum.");
  const key = keyFor(rule, ctx);
  if (state[key] !== undefined && now - state[key]! < rule.cooldown.seconds * 1000) return hold("Cooldown has not elapsed.");
  const text = rule.wording === "narration" ? result.narration ?? "" : "";
  if (!text.trim()) return hold("Recognition narration is empty.");
  const named = !!result.people?.some(p => p.known && p.known.name && text.includes(p.known.name));
  const outsideDrop = named && rule.channels.some(c => c === "telegram" || c === "bark");
  return { send: true, reason: outsideDrop ? "Matched; Telegram and Bark dropped because narration names a known person; only in-app and robot remain." : "Matched.", text, channels: outsideDrop ? rule.channels.filter(c => c !== "telegram" && c !== "bark") : rule.channels };
}
