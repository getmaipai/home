import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createMediaSubject } from "@/lib/mediaSubjects";
import { getMediaProduction } from "@/lib/mediaProductions";
import { __setFilmPlanCompleterForTests } from "@/lib/films/plan";
import { __setFilmEnginesForTests, resumeFilmRun, startFilm } from "@/lib/films/background";
import { createFilmRun, getFilmRun, updateFilmRun } from "@/lib/films/store";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";

function person(id:string):PersonRow { const now=new Date().toISOString(); db.insert(people).values({id,displayName:id,role:"adult",avatarSeed:id,source:"local",createdAt:now,updatedAt:now,hlc:"1:0:test"}).run(); return db.select().from(people).all().find(p=>p.id===id)!; }
const plan={title:"Crossing",summary:"A short crossing.",cast:[{name:"Willow",kind:"character" as const,locked:"Blue coat."}],shots:[{id:"one",subject_ids:[],framing:"wide",still:"Willow in a blue coat.",motion:"Walks slowly.",seconds:5},{id:"two",subject_ids:[],framing:"close",still:"Willow in a blue coat.",motion:"Looks up.",seconds:5}],music:"Soft piano.",credits:[]};
const wait=()=>new Promise(r=>setTimeout(r,10));
async function until(fn:()=>boolean) { for(let i=0;i<100&&!fn();i++) await wait(); expect(fn()).toBe(true); }
beforeEach(()=>resetDb()); afterEach(()=>{__setFilmPlanCompleterForTests(null);__setFilmEnginesForTests(null);});

describe("film restart state",()=>{
 test("a stills-first run that failed during its stills resumes in stills mode and waits for Go",async()=>{
  const actor=person("film-restart-stills"), calls:string[]=[]; let failOnce=true;
  __setFilmPlanCompleterForTests(async()=>({ok:true,text:JSON.stringify(plan)}));
  __setFilmEnginesForTests(()=>({waitForIdle:async()=>{},ensureSubject:async({name,kind,locked})=>{calls.push("cast");return createMediaSubject(actor,{name,kind,look:locked}).id;},makeStill:async({shot})=>{calls.push(`still:${shot.id}`);if(failOnce){failOnce=false;throw new Error("boom");}return `pic:${shot.id}`;},makeClip:async({shot})=>{calls.push(`clip:${shot.id}`);return `clip:${shot.id}`;},makeMusic:async()=>{calls.push("music");return "music";},assemble:async()=>{calls.push("assemble");return "cut";}}));
  const created=startFilm({actor,idea:"A crossing",goAhead:true,stillsFirst:true}); expect("id" in created).toBe(true); if(!("id" in created))return;
  await until(()=>getFilmRun(actor,created.id)?.state==="failed");
  resumeFilmRun(actor,created.id);
  await until(()=>getFilmRun(actor,created.id)?.state==="waiting_for_go");
  expect(calls.some(c=>c.startsWith("clip:")||c==="music"||c==="assemble")).toBe(false);
  expect(getFilmRun(actor,created.id)?.stills_first).toBe(false);
 });
 test("the flag and the song are kept when the run's plan is saved again",()=>{
  const actor=person("film-store-state"), run=createFilmRun(actor,{idea:"x",goAhead:true,stillsFirst:true,musicFileId:"file-song"});
  updateFilmRun(actor,run.id,{plan,state:"running"});
  expect(getFilmRun(actor,run.id)).toMatchObject({stills_first:true,music_file_id:"file-song"});
 });
 test("a chosen song is put on the production when a failed plan is resumed",async()=>{
  const actor=person("film-restart-song");
  __setFilmPlanCompleterForTests(async()=>({ok:true,text:JSON.stringify(plan)}));
  __setFilmEnginesForTests(({actor})=>({waitForIdle:async()=>{},ensureSubject:async({name,kind,locked})=>createMediaSubject(actor,{name,kind,look:locked}).id,makeStill:async({shot})=>`pic:${shot.id}`,makeClip:async({shot})=>`clip:${shot.id}`,makeMusic:async()=>"music",assemble:async()=>"cut"}));
  const run=createFilmRun(actor,{idea:"x",goAhead:true,musicFileId:"song-1"});
  updateFilmRun(actor,run.id,{state:"failed"});
  resumeFilmRun(actor,run.id);
  await until(()=>["waiting_for_go","running","done"].includes(getFilmRun(actor,run.id)?.state ?? ""));
  const finished=getFilmRun(actor,run.id)!;
  expect(getMediaProduction(actor,finished.production_id!)?.music_line_ids).toEqual(["song-1"]);
  expect(finished.music_file_id).toBe(null);
 });
 test("the song is cleared once the film is done",async()=>{
  const actor=person("film-done-song");
  __setFilmPlanCompleterForTests(async()=>({ok:true,text:JSON.stringify(plan)}));
  __setFilmEnginesForTests(({actor})=>({waitForIdle:async()=>{},ensureSubject:async({name,kind,locked})=>createMediaSubject(actor,{name,kind,look:locked}).id,makeStill:async({shot})=>`pic:${shot.id}`,makeClip:async({shot})=>`clip:${shot.id}`,makeMusic:async()=>"music",assemble:async()=>"cut"}));
  const created=startFilm({actor,idea:"A crossing",goAhead:true,musicFileId:"song-2"}); expect("id" in created).toBe(true); if(!("id" in created))return;
  await until(()=>getFilmRun(actor,created.id)?.state==="done");
  expect(getFilmRun(actor,created.id)?.music_file_id).toBe(null);
 });
});
