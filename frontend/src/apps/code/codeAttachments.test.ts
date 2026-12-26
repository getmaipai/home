import { expect, test } from "bun:test";
import { ApiError } from "@/lib/api";
import { codeAttachmentAdapter } from "./codeAttachments";

const png = new File(["x"], "shot.png", { type: "image/png" });

async function drain<T>(it: AsyncGenerator<T, T> | Promise<T>): Promise<T[]> {
  if (!(Symbol.asyncIterator in it)) return [await it];
  const out: T[] = [];
  for (;;) { const r = await it.next(); out.push(r.value); if (r.done) return out; }
}

test("an added picture shows as uploading, then waits for send with the uploaded path as its id", async () => {
  const adapter = codeAttachmentAdapter({ upload: async () => ({ path: "up/shot.png", bytes: 1 }), onRefused: () => undefined });
  const steps = await drain(adapter.add({ file: png }) as AsyncGenerator<{ id: string; type: string; status: { type: string } }>);
  expect(steps.map((s) => s.status.type)).toEqual(["running", "requires-action"]);
  expect(steps[1]).toMatchObject({ id: "up/shot.png", type: "image", name: "shot.png" });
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
