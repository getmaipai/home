// RECOG-02 (docs/design/recognition-models-decision-2026-12-22.md): carriers, uniforms and packages from one closed question per crop to the
// local vision model. Only a word from the fixed list counts; free text, other, none and unsure mean nothing found. Crops stay in memory.
import sharp from "sharp";
import { askPictureBytes } from "@/lib/chatPictures";
import type { AskPicture } from "@/lib/perception/logoMark";
import type { LookObject } from "@/lib/perception/recognize";
import type { RecognitionResult as Result } from "@maipai/spec/gen/ts/recognition-result.js";
import { getStackClient } from "@/lib/stackEngine";
import type { StackFoundObject } from "@/lib/stack/client";

export const CARRIERS = ["amazon", "ups", "fedex", "usps", "dhl"] as const;
const CARRIER_WORDS = [...CARRIERS, "other", "none", "unsure"] as const;
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n));
const area = (o: LookObject) => (o.box[2] - o.box[0]) * (o.box[3] - o.box[1]);
const PERSON_SYSTEM = "You look at one picture of one person and answer only in the JSON form asked. Name no people.";
const PERSON_QUESTION = 'Answer with strict JSON only: {"carrier":"amazon|ups|fedex|usps|dhl|other|none|unsure","package":"carried|none|unsure"}. carrier is the delivery company whose uniform, vest, badge or bag this person wears; none when they wear no delivery uniform. package is carried when they hold a box, parcel, envelope or bag being delivered.';
const PICTURE_SYSTEM = "You look at one picture and answer only in the JSON form asked. Name no people.";
const VEHICLE_QUESTION = 'Answer with strict JSON only: {"carrier":"amazon|ups|fedex|usps|dhl|other|none|unsure"}. carrier is the delivery company whose name, logo or livery is on this vehicle; none when it is a plain or private vehicle.';
const GROUND_QUESTION = 'Answer with strict JSON only: {"package":"on_ground|none|unsure"}. on_ground when a box, parcel or padded envelope sits on a step, porch, mat or floor.';

function firstObject(answer: string | null): Record<string, unknown> | null {
  if (!answer) return null;
  const start = answer.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < answer.length; i++) {
    if (answer[i] === "{") depth++;
    if (answer[i] === "}" && --depth === 0) {
      try { const value: unknown = JSON.parse(answer.slice(start, i + 1)); return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null; } catch { return null; }
    }
  }
  return null;
}

async function crop(jpeg: Uint8Array, box: LookObject["box"]): Promise<Uint8Array> {
  const image = sharp(jpeg);
  const meta = await image.metadata();
  if (!meta.width || !meta.height) throw new Error("unreadable picture");
  const width = meta.width, height = meta.height;
  const x1 = clamp(box[0] * width - (box[2] - box[0]) * width * .1, width - 1);
  const y1 = clamp(box[1] * height - (box[3] - box[1]) * height * .1, height - 1);
  const x2 = clamp(box[2] * width + (box[2] - box[0]) * width * .1, width);
  const y2 = clamp(box[3] * height + (box[3] - box[1]) * height * .1, height);
  const left = Math.floor(x1), top = Math.floor(y1);
  return new Uint8Array(await image.extract({ left, top, width: Math.max(1, Math.ceil(x2) - left), height: Math.max(1, Math.ceil(y2) - top) }).jpeg().toBuffer());
}

export interface CarrierCheck { carriers: Result["carriers"]; uniforms: Map<number, string>; vehicleCarriers: Map<number, string>; packages: Result["packages"]; }
export type FindObjects = (jpeg: Uint8Array, queries: string[], minScore: number) => Promise<{ state: "ok"; objects: StackFoundObject[] } | { state: "unavailable" }>;
export async function checkCarriers(jpeg: Uint8Array, people: LookObject[], vehicles: LookObject[], ask: AskPicture = (bytes, system, question) => askPictureBytes(bytes, "image/jpeg", system, question), find?: FindObjects): Promise<CarrierCheck> {
  const result: CarrierCheck = { carriers: [], uniforms: new Map(), vehicleCarriers: new Map(), packages: [] };
  for (const [index, person] of [...people].map((p, i) => ({ p, i })).sort((a, b) => area(b.p) - area(a.p)).slice(0, 3).map(({ p, i }) => [i, p] as const)) {
    try {
      const reply = firstObject(await ask(await crop(jpeg, person.box), PERSON_SYSTEM, PERSON_QUESTION));
      const carrier = reply?.carrier;
      if (typeof carrier === "string" && (CARRIERS as readonly string[]).includes(carrier)) {
        result.uniforms.set(index, carrier); result.carriers.push({ brand: carrier, on: "uniform", score: .8, via: "vision_question" });
      }
      if (reply?.package === "carried") result.packages.push({ box: person.box, state: "carried", score: .8 });
    } catch { /* A failed crop or question leaves this item unknown. */ }
  }
  for (const [index, vehicle] of [...vehicles].map((v, i) => ({ v, i })).sort((a, b) => area(b.v) - area(a.v)).slice(0, 2).map(({ v, i }) => [i, v] as const)) {
    try {
      const reply = firstObject(await ask(await crop(jpeg, vehicle.box), PICTURE_SYSTEM, VEHICLE_QUESTION));
      const carrier = reply?.carrier;
      if (typeof carrier === "string" && (CARRIERS as readonly string[]).includes(carrier)) {
        result.vehicleCarriers.set(index, carrier); result.carriers.push({ brand: carrier, on: "vehicle", score: .8, via: "vision_question" });
      }
    } catch { /* A failed crop or question leaves this item unknown. */ }
  }
  if (people.length === 0) {
    let useQuestion = !find;
    if (find) {
      try {
        const found = await find(jpeg, ["a cardboard box", "a parcel", "a padded envelope"], .3);
        useQuestion = found.state === "unavailable";
        if (found.state === "ok") for (const object of found.objects) if (object.score >= .3) result.packages.push({ box: object.box, state: "left", score: object.score });
      } catch { /* Detector failures leave packages empty. */ }
    }
    if (useQuestion) try {
      if (firstObject(await ask(jpeg, PICTURE_SYSTEM, GROUND_QUESTION))?.package === "on_ground") result.packages.push({ box: [0, 0, 1, 1], state: "left", score: .7 });
    } catch { /* A failed question leaves package status unknown. */ }
  }
  return result;
}
