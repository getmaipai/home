import { afterEach, describe, expect, test } from "bun:test";
import { swapHead } from "@/lib/imaging/headSwap";
import { __setPicturesFetchForTests } from "@/lib/pictures/stack";
import { installFakeImageStack, testPng, type FakeImageStack } from "./pictureFixture";

let fake: FakeImageStack | undefined;

afterEach(() => {
  fake?.restore();
  fake = undefined;
});

describe("swapHead", () => {
  test("two missed polls in a row are tolerated", async () => {
    fake = installFakeImageStack({ pollsToFinish: 1 });
    const real = fake.handler;
    let misses = 2;
    __setPicturesFetchForTests(((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if ((init?.method ?? "GET") === "GET" && /\/v1\/images\/generations\/[^/]+$/.test(url) && misses-- > 0) throw new TypeError("network down");
      return real(input, init);
    }) as typeof fetch);

    const png = await testPng();
    const result = await swapHead({ drawn: png, face: png, seed: 1, waitSeconds: 5 }, async () => {});

    expect(result).toBeInstanceOf(Uint8Array);
  });

  test("three missed polls in a row fail and cancel the job", async () => {
    fake = installFakeImageStack({ pollsToFinish: 1 });
    const real = fake.handler;
    let misses = 3;
    __setPicturesFetchForTests(((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if ((init?.method ?? "GET") === "GET" && /\/v1\/images\/generations\/[^/]+$/.test(url) && misses-- > 0) throw new TypeError("network down");
      return real(input, init);
    }) as typeof fetch);

    const png = await testPng();
    await expect(swapHead({ drawn: png, face: png, seed: 1, waitSeconds: 5 }, async () => {})).rejects.toThrow("Pictures are not ready yet.");

    expect(fake.jobs[0]?.deleted === true || fake.jobs[0]?.state === "cancelled").toBe(true);
  });
});
