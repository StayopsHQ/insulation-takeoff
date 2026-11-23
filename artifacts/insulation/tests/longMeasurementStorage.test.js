import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";
import { MAX_TRANSCRIPT_CHARS, MAX_MEASUREMENT_JSON_BYTES } from "../src/dictationLimits.js";

function storage() {
  const rows=new Map();
  let writes=0;
  const env={OPENAI_API_KEY:"mock-only",DB:{prepare(sql){return{bind(...values){return{
    async first(){
      if(sql.includes("FROM sessions")) return{id:"test-user",role:"admin"};
      if(sql.includes("FROM job_members")) return{permission:"owner"};
      if(sql.includes("FROM measurements")) return rows.get(values[0])||null;
    },
    async all(){return{results:[...rows.values()]};},
    async run(){
      if(sql.includes("INSERT INTO measurements")) {
        const [id,job_id,section,raw_transcript,parsed_json,status,message,created_by,created_at,updated_at]=values;
        rows.set(id,{id,job_id,section,raw_transcript,parsed_json,status,message,created_by,created_at,updated_at});writes++;
      } else if(sql.includes("UPDATE measurements SET")) {
        const [section,raw_transcript,parsed_json,status,message,updated_at,id]=values;
        Object.assign(rows.get(id),{section,raw_transcript,parsed_json,status,message,updated_at});writes++;
      }
      return{meta:{changes:1}};
    }
  }}}}}};
  return{env,rows,writes:()=>writes};
}
const request=(path,method,body)=>new Request(`https://test.invalid${path}`,{method,
  headers:{Origin:"https://test.invalid",Cookie:"takeoff_session=test-only","Content-Type":"application/json"},
  ...(body===undefined?{}:{body:JSON.stringify(body)})});

test("actual Worker POST, GET and PATCH preserve long raw transcripts and valid complete JSON without migrations",async()=>{
  const s=storage();
  const source="Checking the wall and continuing dictation. ".repeat(800);
  const data={section:"exterior walls",rawTranscript:source,status:"calculated",parsed:{
    squareFeet:433,originalVoiceTranscript:source,reviewedTranscript:source,correctionHistory:[{utterance:"Actually 23 bays."}]}};
  const response=await worker.fetch(request("/api/jobs/test-job/measurements","POST",data),s.env);
  assert.equal(response.status,201);
  const saved=(await response.json()).measurement;
  assert.equal(saved.rawTranscript,source);
  assert.deepEqual(saved.parsed,data.parsed);
  assert.ok([...s.rows.values()][0].parsed_json.length>20_000);
  const changed={...data,rawTranscript:`${source} Last words retained.`,parsed:{...data.parsed,notes:"Reviewed."}};
  const updated=await worker.fetch(request(`/api/measurements/${saved.id}`,"PATCH",changed),s.env);
  assert.equal(updated.status,200);
  assert.deepEqual((await updated.json()).measurement.parsed,changed.parsed);
  const listed=await worker.fetch(request("/api/jobs/test-job/measurements","GET"),s.env);
  const roundtrip=(await listed.json()).measurements[0];
  assert.equal(roundtrip.rawTranscript,changed.rawTranscript);
  assert.equal(roundtrip.parsed.originalVoiceTranscript,source);
  assert.equal(s.writes(),2);
});

test("oversized text/UTF-8 JSON is explicitly rejected before any write, never sliced into corrupt JSON",async()=>{
  const s=storage();
  for(const body of [
    {rawTranscript:"a".repeat(MAX_TRANSCRIPT_CHARS+1)},
    {rawTranscript:"small",parsed:{notes:"測".repeat(Math.ceil(MAX_MEASUREMENT_JSON_BYTES/3))}}
  ]) {
    const response=await worker.fetch(request("/api/jobs/test-job/measurements","POST",body),s.env);
    assert.equal(response.status,413);
    assert.match((await response.json()).error,/Nothing was truncated or saved/);
  }
  assert.equal(s.writes(),0);
});

test("one mocked transcription can return more than the former 5000-character limit without saving or a paid call",async()=>{
  const s=storage(),original=globalThis.fetch;
  const source="Greg keeps speaking naturally. ".repeat(900);
  let calls=0;
  globalThis.fetch=async()=>{calls++;return Response.json({text:source.trim()});};
  try {
    const form=new FormData();
    form.append("jobId","test-job");
    form.append("audio",new Blob(["mock audio"],{type:"audio/webm"}),"voice.webm");
    const response=await worker.fetch(new Request("https://test.invalid/api/transcribe",{
      method:"POST",headers:{Origin:"https://test.invalid",Cookie:"takeoff_session=test-only"},body:form}),s.env);
    assert.equal(response.status,200);
    assert.equal((await response.json()).transcript,source.trim());
    assert.equal(calls,1);
    assert.equal(s.writes(),0);
  } finally {globalThis.fetch=original;}
});
