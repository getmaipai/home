import { mediaAppData } from "@/lib/media/appHost";
import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { household } from "../fixture";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { db } from "@/db";
import { linkedAccounts, mediaItems } from "@/db/schema";
import { encryptSecret } from "@/lib/secrets";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });
test("account Watch Later and liked videos appear without entering saved library; child gate filters both", async () => {
  const { owner, child, ownerRow } = await household();
  const at = new Date().toISOString();
  db.insert(linkedAccounts).values({ id:"lac-parity-test01", personId:ownerRow().id, provider:"youtube", account:"YouTube", label:null, auth:"oauth", verbs:["video_read","video_write"], grantedScopes:[], status:"active", expiresAt:null, lastCheckedAt:at, secretEncrypted:encryptSecret(JSON.stringify({access_token:"fixture",refresh_token:"fixture",access_expires_at:new Date(Date.now()+3600000).toISOString()})), createdAt:at, revokedAt:null, provenance:"test", hlc:"1:0:aaaaaa", updatedAt:at }).run();
  const videos = { watch_later:[{kind:"video",id:"abcdefghij1",title:"Later fixture",channel_id:"UCaaaaaaaaaaaaaaaaaaaaaa"}], liked:[{kind:"video",id:"abcdefghij2",title:"Liked fixture",channel_id:"UCaaaaaaaaaaaaaaaaaaaaaa"}] };
  __setChoicesFetchForTests((async (input: string|URL|Request, init?: RequestInit) => { const path=new URL(String(input)).pathname; const body=init?.body?JSON.parse(String(init.body)):{}; return path.endsWith("/list")?Response.json({items:videos[body.list as keyof typeof videos]??[],continuation:null,complete:true}):Response.json({ok:true}); }) as typeof fetch);
  expect((await owner.post("/api/accounts/video-link/sync")).status).toBe(200);
  for (const [path, title] of [["watch-later", "Later fixture"], ["liked", "Liked fixture"]]) {
    const mine = mediaAppData(ownerRow(), "video", path!, {}) as Array<{ title: string }>;
    expect(mine.map((row) => row.title)).toContain(title!);
    expect(JSON.stringify(mediaAppData(child.row(), "video", path!, {}))).not.toContain(title!);
  }
  expect((await child.client.post("/api/accounts/video-link/sync")).status).toBe(403);
});
