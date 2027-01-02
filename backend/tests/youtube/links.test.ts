import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { setupVideoPeople } from "./extraHelpers";
import { descriptionLinks } from "@/lib/media/descriptionLinks";

beforeEach(() => resetDb());

const text = [
  "Seeds https://example.com/seeds?utm_source=x&id=4&fbclid=abc.",
  "Again https://example.com/seeds?id=4",
  "Bad javascript:alert(1) http://192.0.2.5/admin http://localhost/x https://user:pw@example.com/ https://nas.local/a ftp://example.com/f",
].join("\n");

test("adults get clean, deduplicated public web links", async () => {
  const { adult } = await setupVideoPeople();
  expect(descriptionLinks(adult, text)).toEqual([{ label: "example.com/seeds", url: "https://example.com/seeds?id=4" }]);
});

test("a child gets no links", async () => {
  const { child } = await setupVideoPeople();
  expect(descriptionLinks(child, text)).toEqual([]);
});
