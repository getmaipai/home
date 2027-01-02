import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { household } from "../fixture";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { db } from "@/db";
import { linkedAccounts, mediaSources } from "@/db/schema";
import { encryptSecret } from "@/lib/secrets";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });
test("likes and follows pull and push through fake account routes; child cannot link", async () => {
  const { owner, child, ownerRow } = await household(); const at=new Date().toISOString();
  db.insert(linkedAccounts).values({id:"lac-sync-parity001",personId:ownerRow().id,provider:"youtube",account:"YouTube",label:null,auth:"oauth",verbs:["video_read","video_write"],grantedScopes:[],status:"active",expiresAt:null,lastCheckedAt:at,secretEncrypted:encryptSecret(JSON.stringify({access_token:"fixture",refresh_token:"fixture",access_expires_at:new Date(Date.now()+3600000).toISOString()})),createdAt:at,revokedAt:null,provenance:"test",hlc:"1:0:aaaaaa",updatedAt:at}).run();
  const calls:Array<{path:string;body:any}>=[];
  __setChoicesFetchForTests((async (input:string|URL|Request,init?:RequestInit)=>{const path=new URL(String(input)).pathname;const body=init?.body?JSON.parse(String(init.body)):{};calls.push({path,body}); if(path.endsWith("/list")) return Response.json({items:body.list==="subscriptions"?[{kind:"channel",id:"UCaaaaaaaaaaaaaaaaaaaaaa",title:"Followed"}]:body.list==="liked"?[{kind:"video",id:"abcdefghij1",title:"A liked video",channel_id:"UCaaaaaaaaaaaaaaaaaaaaaa"}]:[],continuation:null,complete:true}); return Response.json({ok:true});}) as typeof fetch);
  expect((await owner.post("/api/accounts/video-link/sync")).status).toBe(200);
  expect(db.select().from(mediaSources).all().some(x=>x.url==="https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa"&&x.paused)).toBe(true);
  expect((await owner.post("/api/accounts/video-link/push",{action:"like",id:"abcdefghij1"})).status).toBe(200);
  expect(calls.some(x=>x.path.endsWith("/push")&&x.body.action==="like")).toBe(true);
  expect((await owner.post("/api/accounts/video-link/push",{action:"subscribe",id:"UCbbbbbbbbbbbbbbbbbbbbbb"})).status).toBe(200);
  expect(calls.some(x=>x.path.endsWith("/push")&&x.body.action==="subscribe")).toBe(true);
  expect((await child.client.post("/api/accounts/video-link/link")).status).toBe(403);
  expect((await child.client.post("/api/accounts/video-link/sync")).status).toBe(403);
});
