import type { PersonRow } from "@/types";
import { addStreamSeconds, mediaTimeUpRefusal } from "./watchTime";

/** Counts only bytes the client actually pulls, including partial range bodies. */
export function meterYoutubeBody(response: Response, person: PersonRow, fileSize: number | null, durationS: number | null, method = "GET", count: (seconds: number) => void = (seconds) => { addStreamSeconds(person, seconds); }): Response {
  if (!response.body || response.status === 416 || method.toUpperCase() === "HEAD") return response;
  const size = fileSize && fileSize > 0 ? fileSize : null;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const seconds = size && durationS && durationS > 0 ? chunk.byteLength / size * durationS : chunk.byteLength / 625_000;
      count(seconds);
      controller.enqueue(chunk);
      if (mediaTimeUpRefusal(person)) controller.terminate();
    },
  }));
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

