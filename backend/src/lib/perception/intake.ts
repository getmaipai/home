// PERCEPT-17: one intake for every source. A robot look and a chat picture become the same observation,
// so nothing downstream of the intake reads the source kind. The source declares what it can do, and the
// loop plans only with that (design section 3). Nothing here stores or logs anything.
import { PerceptionInput } from "@maipai/spec/gen/ts/perception-input.js";
import { PerceptionSource } from "@maipai/spec/gen/ts/perception-source.js";
import { z } from "zod";

/** A description of hardware that can perceive. Re-exported under a name the intake reads well. */
export type SourceDescription = PerceptionSource;

/** One capture handed in by one named source: no source kind, only what the source can do. */
export type Observation = {
  source_id: string;
  media: "picture" | "sound";
  at: string;
  language: string | null;
  bytes: Uint8Array;
  can: PerceptionSource["can"];
};

const InputFields = z.object({
  media: z.enum(["picture", "sound"]),
  at: z.string().datetime({ offset: true }),
  bytes: z.instanceof(Uint8Array),
  language: z
    .union([
      z.string().regex(new RegExp("^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$")),
      z.null(),
    ])
    .optional(),
});

function describeIssues(issues: z.ZodIssue[]): string {
  return issues
    .map((issue) => {
      const path = issue.path.join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

/** Validate a source and one capture, then hand back the single observation shape. Throws on a bad
 * source, a capture the source cannot produce, empty bytes, or a bad time. */
export function takeIn(
  source: SourceDescription,
  input: { media: "picture" | "sound"; at: string; bytes: Uint8Array; language?: string | null },
): Observation {
  const parsedSource = PerceptionSource.safeParse(source);
  if (!parsedSource.success) {
    throw new Error(`The source is not valid. Fix these fields and try again. ${describeIssues(parsedSource.error.issues)}`);
  }
  const src = parsedSource.data;

  const parsedInput = InputFields.safeParse(input);
  if (!parsedInput.success) {
    throw new Error(`The input is not valid. Fix these fields and try again. ${describeIssues(parsedInput.error.issues)}`);
  }
  const fields = parsedInput.data;

  if (fields.bytes.length === 0) {
    throw new Error("The input has no bytes. Send a picture or sound with data in it.");
  }

  if (fields.media === "picture" && !src.can.see) {
    throw new Error("This source cannot see. Send a sound, or use a source with a camera.");
  }
  if (fields.media === "sound" && !src.can.hear) {
    throw new Error("This source cannot hear. Send a picture, or use a source with a microphone.");
  }

  const parsedPointer = PerceptionInput.parse({
    source_id: src.id,
    media: fields.media,
    at: fields.at,
    language: fields.language ?? null,
  });

  return {
    source_id: parsedPointer.source_id,
    media: parsedPointer.media,
    at: parsedPointer.at,
    language: parsedPointer.language,
    bytes: fields.bytes,
    can: src.can,
  };
}
/** The two sources that hand pictures to the hub besides a camera: a paired robot's eyes and the chat's upload box. */
export const robotSource = (deviceId: string): SourceDescription => ({ id: `source-${deviceId.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, kind: "robot", can: { see: true, hear: true, aim: "head_body", over_time: false } });
export const CHAT_UPLOAD_SOURCE: SourceDescription = { id: "source-chat-upload", kind: "chat_upload", can: { see: true, hear: false, aim: "none", over_time: false } };
