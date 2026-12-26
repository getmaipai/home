import { expect, test } from "bun:test";
import { ApiError } from "@/lib/api";
import { codeAttachmentAdapter, uploadedPath } from "./codeAttachments";

const png = new File(["x"], "shot.png", { type: "image/png" });

async function drain<T>(it: AsyncGenerator<T, T> | Promise<T>): Promise<T[]> {
  if (!(Symbol.asyncIterator in it)) return [await it];
  const out: T[] = [];
  for (;;) { const r = await it.next(); if (r.done) return out; out.push(r.value); }
}

test("an added picture shows as uploading, then waits for send; it keeps one id so the composer draws one chip, and the uploaded path rides in what send returns (S12)", async () => {
  const adapter = codeAttachmentAdapter({ upload: async () => ({ path: "up/shot.png", bytes: 1 }), onRefused: () => undefined });
  const steps = await drain(adapter.add({ file: png }) as AsyncGenerator<{ id: string; type: string; status: { type: string } }>);
  expect(steps.map((s) => s.status.type)).toEqual(["running", "requires-action"]);
  expect(steps[1]).toMatchObject({ type: "image", name: "shot.png" });
  expect(steps[1]!.id).toBe(steps[0]!.id);
  const sent = await adapter.send(steps[1] as never);
  expect(uploadedPath(sent as never)).toBe("up/shot.png");
});

test("a refused upload reports the server's own sentence and adds no chip", async () => {
  const seen: string[] = [];
  const adapter = codeAttachmentAdapter({ upload: async () => { throw new ApiError("That picture is too big. Pick one under 10 MB.", 413); }, onRefused: (m) => seen.push(m) });
  await expect(drain(adapter.add({ file: png }) as AsyncGenerator<unknown>)).rejects.toThrow("too big");
  expect(seen).toEqual(["That picture is too big. Pick one under 10 MB."]);
});

test("a successful add clears an earlier refusal", async () => {
  const seen: string[] = [];
  const adapter = codeAttachmentAdapter({ upload: async () => ({ path: "p", bytes: 1 }), onRefused: (m) => seen.push(m) });
  await drain(adapter.add({ file: png }) as AsyncGenerator<unknown>);
  expect(seen).toEqual([""]);
});
