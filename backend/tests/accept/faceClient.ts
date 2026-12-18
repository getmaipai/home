// What a client does to enrol a face: find it, align it, embed it with the face models, and send the numbers (the app does the same in the
// browser from shared/vision). The gate uses it to enrol a person from one picture; the hub then has to recognize them in other pictures on its own.
// Imports only the shared vision code and the model files, never anything from the hub's own library.
import { readFileSync } from "node:fs";
import * as ort from "onnxruntime-web";
import sharp from "sharp";
import { decodeYunetOutputs } from "../../../shared/vision/faceDetect";
import { alignCrop } from "../../../shared/vision/faceAlign";
import { toEmbedBlob } from "../../../shared/vision/faceEmbed";

export const FACE_MODELS = process.env.FACE_MODELS_DIR ?? `${process.env.HOME}/scratch/maipai-weights/face-gate-g06`;
export const DETECTOR_FILE = "face_detection_yunet_2026may.onnx";
export const EMBEDDER_FILE = "face_recognition_sface_2021dec.onnx";

let sessions: Promise<[ort.InferenceSession, ort.InferenceSession]> | null = null;
function load() {
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = "fatal";
  sessions ??= Promise.all([DETECTOR_FILE, EMBEDDER_FILE].map((f) => ort.InferenceSession.create(new Uint8Array(readFileSync(`${FACE_MODELS}/${f}`)), { executionProviders: ["wasm"] }))) as never;
  return sessions;
}

/** The 128 numbers for the biggest face in a picture, or null when there is no face. */
export async function faceNumbers(picture: Uint8Array): Promise<number[] | null> {
  const [detector, embedder] = await load();
  const raw = await sharp(picture).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const rgba = new Uint8ClampedArray(raw.data), width = raw.info.width, height = raw.info.height;
  const pw = Math.ceil(width / 32) * 32, ph = Math.ceil(height / 32) * 32;
  const padded = new Uint8ClampedArray(pw * ph * 4);
  for (let y = 0; y < height; y++) padded.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * pw * 4);
  const plane = pw * ph, blob = new Float32Array(plane * 3);
  for (let p = 0; p < plane; p++) { const i = p * 4; blob[p] = padded[i + 2]!; blob[plane + p] = padded[i + 1]!; blob[plane * 2 + p] = padded[i]!; }
  const out = await detector.run({ input: new ort.Tensor("float32", blob, [1, 3, ph, pw]) });
  const tensors: Record<string, Float32Array> = {};
  for (const [name, tensor] of Object.entries(out)) tensors[name] = tensor.data as Float32Array;
  const faces = decodeYunetOutputs(tensors, pw, 0.6, 0.3);
  if (!faces.length) return null;
  const face = [...faces].sort((a, b) => b.bbox[2] * b.bbox[3] - a.bbox[2] * a.bbox[3])[0]!;
  const crop = alignCrop(rgba, width, height, [face.rightEye, face.leftEye, face.nose, face.rightMouth, face.leftMouth]);
  const result = await embedder.run({ data: new ort.Tensor("float32", toEmbedBlob(crop), [1, 3, 112, 112]) });
  return Array.from((result.fc1!.data as Float32Array).slice(0, 128));
}

export const cosine = (a: number[], b: number[]) => {
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i]! * b[i]!; x += a[i]! * a[i]!; y += b[i]! * b[i]!; }
  return d / Math.sqrt(x * y);
};
