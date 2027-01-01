// Hand-written household and fake Stack for the YouTube browse tests. No request leaves a test; every id is made up.
import { TestClient } from "../client";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";

export const CHANNEL_ID = "UCabcdefghijabcdefghij12";
export const VIDEO = "aaaaaaaaaaa";
export const SHORT = "sssssssssss";
export const items = [
  { id: VIDEO, type: "video", title: "Garden tour", author: "Fixture channel", channel_id: CHANNEL_ID },
  { id: SHORT, type: "video", title: "Quick seed", channel_id: CHANNEL_ID, short: true },
  { id: CHANNEL_ID, type: "channel", title: "Fixture channel" },
];

export async function household() {
  const owner = new TestClient();
  const { person } = (await (await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).json()) as { person: { id: string } };
  const add = async (displayName: string, role: string) => {
    const { id } = (await (await owner.post("/api/people", { displayName, role, secret: "0000" })).json()) as { id: string };
    const client = new TestClient();
    await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
    return { id, client };
  };
  return { owner, me: person.id, child: await add("Pippa", "child") };
}

export function enable(): void { setHouseholdSettingValue("youtube.enabled", true); }

export function fakeStack() {
  const asked: Array<{ route: string; body: Record<string, unknown> }> = [];
  const route = (name: string, reply: unknown) => async (body: Record<string, unknown>) => { asked.push({ route: name, body }); return reply; };
  __setStackClientForTests({
    youtubeSearch: route("search", { items }),
    youtubeChannel: route("channel", { header: {}, items }),
    youtubePlaylist: route("playlist", { items }),
    youtubeRelated: route("related", { items }),
    youtubeComments: route("comments", { items: [{ id: "comment-1", type: "comment", text: "Lovely beds", author: "Nova" }] }),
    youtubeImage: route("image", { bytes: new Uint8Array([1, 2]), contentType: "image/jpeg" }),
  } as never);
  return asked;
}

export async function rows(client: TestClient, body: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
  const res = await client.post("/api/plugins/video/data/channels", body);
  if (res.status === 403) return [];
  return (await res.json()) as Array<Record<string, unknown>>;
}
