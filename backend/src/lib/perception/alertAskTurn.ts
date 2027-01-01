// SHB-06: the asked-for alert as one chat turn's tool call, with the home's real stores behind it.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { devices } from "@/db/schema";
import type { PersonRow } from "@/types";
import { isAdultBand } from "@/lib/audience";
import { speakerAgeBand } from "@/lib/ageBand";
import { peekHouseRegistries } from "@/lib/house/cache";
import { listFrigateCameras } from "@/lib/perception/frigateCameras";
import { deleteCameraAlertRule, listCameraAlertRules, saveCameraAlertRule } from "@/lib/perception/cameraAlertStore";
import { askAlert, type AskAlertDeps } from "@/lib/perception/alertAsk";

export const homeAskAlertDeps = (): AskAlertDeps => ({
  areas: () => peekHouseRegistries()?.areas ?? [],
  frigate: () => listFrigateCameras(),
  robotsOf: (personId) => db.select({ id: devices.id }).from(devices).where(and(eq(devices.personId, personId), eq(devices.kind, "robot"))).all().map((row) => row.id),
  rules: () => listCameraAlertRules(),
  save: (rule) => saveCameraAlertRule(rule),
  remove: (id) => { deleteCameraAlertRule(id); },
});

/** An alert is asked for in writing, by an adult, as themselves: never on a robot, never on a spoken or shared surface. */
export function askAlertForTurn(input: { actor: PersonRow; band: string; surface: string; spoken: boolean; alert: string; place?: string; speak?: boolean; deps?: AskAlertDeps }): Promise<{ text: string; ok: boolean }> {
  const adult = isAdultBand(input.band as never) && speakerAgeBand(input.actor, new Date()) === "adult" && input.actor.role !== "guest";
  return askAlert({ ownerId: input.actor.id, adult, onBot: input.surface === "robot" || input.spoken, alert: input.alert, ...(input.place ? { place: input.place } : {}), ...(input.speak ? { speak: true } : {}), deps: input.deps ?? homeAskAlertDeps() });
}
