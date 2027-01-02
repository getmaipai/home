import { afterEach, beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { childClient } from "../relaySupport";
import { OPEN, adultWithSavedVideo } from "./watchSupport";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

const screen = async (client: { post: (path: string, body: unknown) => Promise<Response> }) =>
  (await (await client.post("/api/devices/me/screen", {})).json() as { id: string }).id;

test("a YouTube video may be sent to one of the person's own screens", async () => {
  const adult = await adultWithSavedVideo();
  const id = await screen(adult);
  const sent = await adult.post(`/api/devices/${id}/play`, { media_id: `youtube:${OPEN}`, position_s: 12 });
  // The screen is not connected in a test, so the request passes every check and stops at "not on".
  expect(sent.status).toBe(404);
});

test("a child is refused a YouTube video nobody approved for them", async () => {
  const child = await childClient();
  const id = await screen(child);
  const sent = await child.post(`/api/devices/${id}/play`, { media_id: `youtube:${OPEN}`, position_s: 0 });
  expect(sent.status).toBe(403);
});
