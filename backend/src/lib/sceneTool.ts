import type { SceneObservation } from "@maipai/spec/gen/ts/scene-observation.js";
import { isGuestRole } from "@/lib/audience";
import type { FusedScene } from "@/lib/scene";
import type { PersonRow } from "@/types";
import { dismiss as suppressScene, isSuppressed, resume as resumeScene, type SuppressionKind, type SuppressionScope } from "@/lib/sceneSuppression";
import { applyAlarmAction, applyRobotAlarmAction, listActiveSafetyAlarms } from "@/lib/safetyAlarm";
import { getDeviceById } from "@/lib/devices";
import { speakerAgeBand } from "@/lib/ageBand";
import { confirmPendingRoom, denyPendingRoom, namePendingRoom } from "@/lib/placeRoom";

export const SCENE_TOOL_ID = "scene";

export function sceneToolStreamArgs(args: Record<string, unknown>): { action: unknown } {
  return { action: args.action };
}

export function cleanSceneLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029<>\[\]{}|.:;,]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
  return clean || undefined;
}

export function sceneObservations(args: Record<string, unknown>, actor: PersonRow, conversationId: string, speakerId?: string | null, now = Date.now(), roster: readonly PersonRow[] = [], scene?: FusedScene | null, surface: SceneObservation["source"]["surface"] = "chat", actorBand: "child" | "teen" | "adult" = "adult"): { observations: SceneObservation[]; line?: string } {
  const action = args.action;
  const label = cleanSceneLabel(args.label);
  const requestedId = typeof args.person_id === "string" ? args.person_id : undefined;
  const protectedIds = new Set([actor.id, speakerId].filter((id): id is string => !!id));
  const targetId = requestedId && !protectedIds.has(requestedId) ? requestedId : undefined;
  const matched = targetId ? roster.find((p) => p.id === targetId) : label ? roster.find((p) => p.displayName.toLocaleLowerCase() === label.toLocaleLowerCase()) : undefined;
  const resolvedLabel = matched?.displayName ?? label;
  const observations: SceneObservation[] = [];
  const base = { id: `typed-${now}-${Math.random().toString(36).slice(2)}`, source: { surface, device_id: null, sensor: "typed" as const }, confidence: 0.5, strength: "weak" as const, at: now, expires_at: now + 1_800_000 };
  if (action === "arrived") {
    if (requestedId && protectedIds.has(requestedId) && !label) return { observations };
    const relation = matched ? "household" : args.relation === "pet" ? "pet" : args.relation === "guest" ? "guest" : args.relation === "household" ? "unknown" : "unknown";
    const id = matched?.id ?? null;
    if (!id || !protectedIds.has(id)) observations.push({ ...base, kind: "person_here", value: { person_id: id, label: resolvedLabel ?? null, relation, band: matched ? speakerAgeBand(matched, new Date(now)) : "unknown", level: "tentative" } });
  } else if (action === "left") {
    if (!matched && (!label || label.toLocaleLowerCase() === "unknown")) return { observations, line: "I need a person's name to mark them as gone." };
    if (matched && actorBand !== "adult" && speakerAgeBand(matched, new Date(now)) === "adult") return { observations, line: "I can't mark a household adult as gone." };
    if (matched && protectedIds.has(matched.id)) return { observations, line: "I won't mark the speaker or acting account as gone." };
    const sensed = scene?.people.find((p) => (matched ? p.person_id === matched.id : resolvedLabel && p.label?.toLocaleLowerCase() === resolvedLabel.toLocaleLowerCase()) && p.basis.some((b) => b === "face" || b === "voice" || b === "signed_in"));
    if (sensed) return { observations, line: "Someone is still seen by the camera." };
    observations.push({ ...base, kind: "person_left", value: { person_id: matched?.id ?? null, label: resolvedLabel ?? null, relation: matched ? "household" : "unknown", band: matched ? speakerAgeBand(matched, new Date(now)) : "unknown", level: "tentative" } });
  } else if (action === "place") {
    if (args.where || args.setting) observations.push({ ...base, kind: "place", value: { where: args.where ?? "unknown", setting: args.setting ?? "unknown", area: null, precision: "area" } });
    if (cleanSceneLabel(args.room)) observations.push({ ...base, id: `${base.id}-room`, kind: "room", value: { room: cleanSceneLabel(args.room)! } });
  }
  return { observations };
}

export function runSceneTool(input: { actor: PersonRow; args: Record<string, unknown>; callId: string; conversationId: string; speakerId?: string | null; roster: readonly PersonRow[]; scene?: FusedScene | null; surface: SceneObservation["source"]["surface"]; actorBand: "child" | "teen" | "adult"; deviceId?: string; speakerEvidence?: { person: string | null; basis: string; level: string } | null; observe: (conversationId: string, observations: readonly SceneObservation[]) => unknown }) {
  const { action } = input.args;
  if (action === "dismiss" || action === "resume" || action === "party" || action === "room_confirm" || action === "room_deny" || action === "room_name") {
    // WHO is speaking decides everything here (A3: the turn's own speaker evidence). On a robot or shared screen the account actor is the
    // device's owner, not the speaker: only a confirmed person in the evidence is the speaker; anyone else is unknown and changes nothing.
    const sharedSurface = input.surface !== "chat" && input.surface !== "phone";
    const evidence = input.speakerEvidence;
    const confirmedEvidence = !!evidence && !!evidence.person && evidence.level === "confirmed" && ["signed_in", "voice", "face", "voice_and_face"].includes(evidence.basis);
    const speakerPerson: string | null = sharedSurface ? (confirmedEvidence ? evidence!.person : null) : input.actor.id;
    // Household authority: an adult account whose own confirmed evidence (or sign-in on a private surface) is the speaker.
    const confirmedAdult = input.actorBand === "adult" && speakerPerson === input.actor.id && (sharedSurface ? confirmedEvidence : true);
    const device = input.deviceId ? getDeviceById(input.deviceId) : null;
    const room = device?.area ?? null;
    const now = Date.now();
    const unknownSpeaker = "I can't tell who is asking, so I can't change that.";
    let line = "I couldn't change that.";
    if (!speakerPerson) line = unknownSpeaker;
    else if (action === "resume") {
      resumeScene({ personId: speakerPerson, deviceId: input.deviceId, room, byConfirmedAdult: confirmedAdult, byPersonId: speakerPerson });
      line = "Done: listening again.";
    } else if (action === "party") {
      if (!confirmedAdult) line = "Only a confirmed adult can set that household context.";
      else {
        for (const kind of ["music_or_tv", "shouting"] as const) suppressScene({ kind, scope: "household", reason: "party", personId: speakerPerson, deviceId: input.deviceId, room, now, byBand: input.actorBand, byConfirmedAdult: true });
        line = "Done: I will ignore those sounds for everyone here for four hours.";
      }
    } else if (action === "room_confirm" || action === "room_deny" || action === "room_name") {
      // PLACE-04: the person answers the robot's question about the room it just surveyed. Only a recognized household member may
      // answer, and on a shared surface that is whoever the turn's own evidence says.
      const speaker = speakerPerson ? input.roster.find((person) => person.id === speakerPerson) ?? (speakerPerson === input.actor.id ? input.actor : null) : null;
      if (!speaker || isGuestRole(speaker.role)) line = "A household member can set the room name on the Places page.";
      else if (action === "room_confirm") line = confirmPendingRoom({ deviceId: input.deviceId, actor: speaker }).text;
      else if (action === "room_deny") line = denyPendingRoom({ deviceId: input.deviceId, actor: speaker }).text;
      else line = namePendingRoom({ deviceId: input.deviceId, actor: speaker, name: input.args.name }).text;
    } else if (input.args.kind === "weather_alert") {
      const requested = input.args.scope as SuppressionScope | undefined;
      const scope: SuppressionScope = !confirmedAdult ? "self" : requested ?? "household";
      const alerts = input.scene?.weather_alerts ?? [];
      const targetAlerts = alerts.filter((alert) => !isSuppressed({ kind: "weather_alert", personId: speakerPerson, refId: alert.id, now }));
      let changed = 0;
      for (const alert of targetAlerts) {
        const untilOverrideMs = Math.max(0, Date.parse(alert.ends) - now);
        if (suppressScene({ kind: "weather_alert", scope, reason: "handled", personId: speakerPerson, deviceId: input.deviceId, room, refId: alert.id, now, byBand: input.actorBand, byConfirmedAdult: confirmedAdult, untilOverrideMs }).ok) changed++;
      }
      line = changed ? "Done: I will ignore those alerts until they end." : "There are no active weather alerts to dismiss.";
    } else if (typeof input.args.kind === "string" && input.args.kind.length > 0) {
      // A heard-sound dismissal never touches a sounding hardware alarm.
      const requested = input.args.scope as SuppressionScope | undefined;
      const scope: SuppressionScope = !confirmedAdult ? "self" : requested ?? (room ? "room" : "device");
      const kind = input.args.kind as SuppressionKind;
      const result = suppressScene({ kind, reason: "handled", scope, personId: speakerPerson, deviceId: input.deviceId, room, now, byBand: input.actorBand, byConfirmedAdult: confirmedAdult,
        });
      if (result.ok && result.until) line = `Done: I will ignore that until ${new Date(result.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, ${scope === "self" ? "for you only" : scope === "household" ? "for everyone here" : scope === "room" ? "in this room" : "on this device"}.`;
      else line = "I can't set that dismissal for this speaker.";
    } else {
      // No kind: the dismissal is about a sounding hardware alarm. The model supplied no alarm id, kind, device or duration (ignored if sent):
      // code finds the alarm, and refuses when it cannot be sure which one is meant.
      const active = listActiveSafetyAlarms();
      if (active.length === 0) line = "There isn't one active alarm here that I can dismiss.";
      else if (active.length > 1) line = "More than one alarm is sounding, so I can't tell which one you mean.";
      else if (input.args.reason === "false_alarm") line = "I can't mark a sensor alarm as a false alarm here.";
      else {
        const alarm = active[0]!;
        const evidenceForRobot = confirmedEvidence ? evidence : null;
        if (!sharedSurface) {
          if (confirmedAdult) {
            const result = applyAlarmAction(input.actor.id, alarm.id, "acknowledge");
            line = result.ok ? "Done: the alarm is acknowledged for everyone, and that sensor stays quiet for 15 minutes." : "I couldn't dismiss that alarm.";
          } else line = "I couldn't dismiss that alarm for this speaker.";
        } else if (input.surface === "robot" && input.deviceId && device?.kind === "robot" && evidenceForRobot) {
          // The alarm module re-checks the evidence, the speaker's age and the robot's owner itself.
          const action2 = confirmedAdult ? "acknowledge" : "quiet_here";
          const result = applyRobotAlarmAction(input.deviceId, alarm.id, action2, evidenceForRobot);
          line = result.ok ? (action2 === "acknowledge" ? "Done: the alarm is acknowledged for everyone, and that sensor stays quiet for 15 minutes." : "Done: the alarm is quiet on this robot for you only.") : "I couldn't dismiss that alarm for this speaker.";
        } else line = unknownSpeaker;
      }
    }
    return { callId: input.callId, packageId: SCENE_TOOL_ID, status: "succeeded" as const, via: "tool_call" as const, args: {}, result: { reply: { text: line }, actions: [] }, durationMs: 0 };
  }
  const { observations, line } = sceneObservations(input.args, input.actor, input.conversationId, input.speakerId, Date.now(), input.roster, input.scene, input.surface, input.actorBand);
  if (observations.length) input.observe(input.conversationId, observations);
  return { callId: input.callId, packageId: SCENE_TOOL_ID, status: "succeeded" as const, via: "tool_call" as const, args: {}, result: { reply: { text: line ?? "Scene noted." }, actions: [] }, durationMs: 0 };
}
