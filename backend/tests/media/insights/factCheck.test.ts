import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../../reset-db";
import { setupVideoPeople } from "../../youtube/extraHelpers";
import { factCheck, tellMore } from "@/lib/media/insights/factCheck";
import * as llm from "@/lib/llm";
import * as host from "@/lib/packageHost";

beforeEach(() => resetDb());

const source = { title: "T", duration: 100, cues: [{ start_s: 3, end_s: 9, text: "Honey never spoils." }] };
const rows = [{ title: "Honey", url: "https://example.com/honey", snippet: "Honey keeps for a very long time." }, { title: "Bad", url: "http://192.0.2.1/x", snippet: "no" }];
const model = (...replies: unknown[]) => { let i = 0; return spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify(replies[i++]), model: "fixture" } }) as never); };
const search = (found: unknown[]) => spyOn(host, "searchPickedWebSources").mockImplementation(async () => ({ text: "", rows: found }) as never);

test("each claim carries a verdict, a second and public source links", async () => {
  const { adult } = await setupVideoPeople();
  const m = model({ claims: [{ seconds: 3, text: "Honey never spoils." }] }, { verdict: "supported", sources: [1, 2] });
  const s = search(rows);
  expect(await factCheck({ person: adult, source })).toEqual([{ seconds: 3, claim: "Honey never spoils.", verdict: "supported", sources: [{ title: "Honey", url: "https://example.com/honey" }] }]);
  m.mockRestore(); s.mockRestore();
});

test("a verdict with no source becomes could not verify", async () => {
  const { adult } = await setupVideoPeople();
  const m = model({ claims: [{ seconds: 3, text: "Honey never spoils." }] }, { verdict: "disputed", sources: [] });
  const s = search(rows);
  expect((await factCheck({ person: adult, source }))[0]).toMatchObject({ verdict: "could not verify", sources: [] });
  m.mockRestore(); s.mockRestore();
});

test("tell me more answers only with sources", async () => {
  const { adult, child } = await setupVideoPeople();
  const m = model({ answer: "Honey is very dry.", sources: [1] });
  const s = search(rows);
  expect(await tellMore({ person: adult, subject: "honey" })).toEqual({ text: "Honey is very dry.", sources: [{ title: "Honey", url: "https://example.com/honey" }] });
  s.mockRestore(); m.mockRestore();
  const none = search([]);
  const quiet = spyOn(llm, "complete");
  expect(await tellMore({ person: child, subject: "honey" })).toBeNull();
  expect(quiet).not.toHaveBeenCalled();
  none.mockRestore(); quiet.mockRestore();
});
