import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { notify } from "@/lib/notify";
import { request } from "@/lib/api";
import { resetSignedOut, setSignedOutHandler } from "@/lib/signedOut";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; setSignedOutHandler(null); });

let info: ReturnType<typeof spyOn>;
beforeEach(() => { info = spyOn(notify, "info").mockImplementation((() => 0) as never); });
afterEach(() => info.mockRestore());

function answer401() {
  globalThis.fetch = (async () => Response.json({ error: "Sign in again" }, { status: 401 })) as unknown as typeof fetch;
}

test("five parallel 401s give one notice and one sign-out", async () => {
  answer401();
  let signedOut = 0;
  setSignedOutHandler(() => { signedOut += 1; return true; });
  const results = await Promise.allSettled([1, 2, 3, 4, 5].map((n) => request(`/api/things/${n}`)));
  expect(results.every((r) => r.status === "rejected")).toBe(true);
  expect(signedOut).toBe(1);
  expect(info).toHaveBeenCalledTimes(1);
  expect(info.mock.calls[0]![0]).toBe("You were signed out. Sign in again to continue.");
});

test("signing in again re-arms the notice", async () => {
  answer401();
  setSignedOutHandler(() => true);
  await request("/api/a").catch(() => undefined);
  resetSignedOut();
  await request("/api/b").catch(() => undefined);
  expect(info).toHaveBeenCalledTimes(2);
});

test("a 401 from a sign-in call is not a lost session", async () => {
  answer401();
  let signedOut = 0;
  setSignedOutHandler(() => { signedOut += 1; return true; });
  for (const path of ["/api/auth/select", "/api/auth/verify-secret", "/api/auth/totp/challenge", "/api/auth/me"]) await request(path, { method: "POST" }).catch(() => undefined);
  expect(signedOut).toBe(0);
  expect(info).not.toHaveBeenCalled();
});

test("nobody signed in means no notice", async () => {
  answer401();
  setSignedOutHandler(() => false);
  await request("/api/a").catch(() => undefined);
  expect(info).not.toHaveBeenCalled();
});

test("the 401 still reaches the caller as an ApiError", async () => {
  answer401();
  setSignedOutHandler(() => true);
  const error = await request("/api/a").catch((e: unknown) => e);
  expect(error).toMatchObject({ status: 401, message: "Sign in again" });
});
