// "What is stored and why", in plain words: one list of every face, voice and place store and every watch. The gates match the pages
// that manage each store: an owner or admin sees the household's, everybody else sees only what is theirs. Names only, never a
// fingerprint, a plate number or a picture.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { biometricPrints, clonedVoices, people, priceWatches } from "@/db/schema";
import { isOwnerOrAdmin } from "@/lib/access";
import { listPlaces } from "@/lib/placeMemory";
import { listThings } from "@/lib/perception/thingMemory";
import { listPlates } from "@/lib/perception/plateMemory";
import { listUnnamedFaces } from "@/lib/perception/seenBefore";
import { listCameraAlertRules } from "@/lib/perception/cameraAlertStore";
import { listPersonalWatches } from "@/lib/personalWatches";
import type { PersonRow } from "@/types";

export interface StoredGroup { id: string; label: string; why: string; items: string[] }

function printNames(actor: PersonRow, modality: "face" | "voice", admin: boolean): string[] {
  const rows = db.select({ personId: people.id, name: people.displayName }).from(biometricPrints)
    .innerJoin(people, and(eq(biometricPrints.personId, people.id), isNull(people.deletedAt)))
    .where(and(eq(biometricPrints.modality, modality), isNull(biometricPrints.deletedAt)))
    .all();
  return [...new Set(rows.filter((row) => admin || row.personId === actor.id).map((row) => row.name))];
}

export function storedData(actor: PersonRow): StoredGroup[] {
  const admin = isOwnerOrAdmin(actor);
  const group = (id: string, label: string, why: string, items: string[]): StoredGroup => ({ id, label, why, items });
  const unnamed = listUnnamedFaces(actor);
  const performers = admin ? db.select({ name: biometricPrints.subjectName }).from(biometricPrints).where(and(eq(biometricPrints.subjectKind, "performer"), isNull(biometricPrints.deletedAt))).all() : [];
  return [
    group("face_prints", "Face prints", "So a robot or camera can say who it sees.", printNames(actor, "face", admin)),
    group("voice_prints", "Voice prints", "So Home can tell who is speaking.", printNames(actor, "voice", admin)),
    group("cloned_voices", "Voice recordings", "So a companion can speak in a voice somebody added.", db.select().from(clonedVoices).all().filter((row) => admin || row.creatorId === actor.id).map((row) => row.label)),
    ...(admin ? [
      group("unnamed_faces", "Faces with no name yet", "So a robot knows it has seen someone before. Kept up to 30 days.", unnamed.ok ? unnamed.faces.map((face) => `First seen ${face.firstSeenAt.slice(0, 10)}`) : []),
      group("performer_faces", "Public figures", "So Home can name a performer on a screen.", performers.map((row) => row.name ?? "")),
      group("places", "Places", "So Home can say which room something is in.", listPlaces().map((place) => place.name)),
      group("things", "Things you showed Home", "So Home knows them again.", listThings().map((thing) => [thing.brand, thing.model].filter(Boolean).join(" ") || thing.kind)),
      group("plates", "Vehicle plates", "So a camera notice can say whose car it is. Plates with no label go after 30 days.", listPlates().map((plate) => plate.label ?? "A plate with no label")),
      group("camera_alerts", "Camera notices", "Each one was set up so someone is told when a camera sees it.", listCameraAlertRules().map((rule) => rule.name)),
    ] : []),
    group("mail_calendar_watches", "Your mail and calendar watches", "You asked to be told when something matches.", listPersonalWatches(actor.id).filter((watch) => watch.status !== "stopped").map((watch) => watch.title ?? watch.about)),
    group("price_watches", "Your price watches", "You asked to be told when a price drops.", db.select().from(priceWatches).where(and(eq(priceWatches.personId, actor.id), isNull(priceWatches.deletedAt))).all().map((watch) => watch.label ?? watch.url)),
  ];
}
