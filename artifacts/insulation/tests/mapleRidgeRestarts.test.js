import test from "node:test";
import assert from "node:assert/strict";
import { interpretedVoiceBatch } from "../src/interpretedBatch.js";
import { batchIndividuallyReadyItems } from "../src/voiceBatch.js";
import { emptyFields } from "./fixtures/interpretationFixture.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";
import { MAPLE_RIDGE_TRANSCRIPT as transcript, MAPLE_RIDGE_LABEL as label, mapleRidgeInterpretation } from "./fixtures/mapleRidgeTakeThree.js";
import { recordingLabels } from "../src/dictationMetadata.js";

const byId=b=>Object.fromEntries(b.items.map(i=>[i.id,i]));
const fake=(id,sourceText)=>({
  id,kind:"measurement",section:"exterior walls",area:"exterior walls",sourceText,
  targetId:null,clarification:null,fields:{...emptyFields(),bays:2}
});

test("slot two, Maple Ridge, take three remains recording metadata, never a measurement or job number",()=>{
  for(const kind of ["measurement","clarification","correction"]) {
    const data=mapleRidgeInterpretation();
    data.events.unshift({...fake("label",label),kind,targetId:kind==="correction"?"second23":null});
    const b=interpretedVoiceBatch(transcript,data);
    assert.deepEqual(b.metadata.recordingLabels,[{slot:2,site:"Maple Ridge",take:3}]);
    assert.deepEqual(b.metadata.jobNumbers,[]);
    assert.equal(b.metadata.jobNumber,undefined);
    assert.equal(b.items.length,14);
    assert.equal(b.issues.length,0);
    assert.equal(b.items.some(i=>i.id==="label"),false);
  }
  assert.deepEqual(recordingLabels("slot 2, Maple Ridge, take 3").labels,[{slot:2,site:"Maple Ridge",take:3}]);
  const wrong=mapleRidgeInterpretation();
  wrong.jobNumber="2";
  assert.throws(()=>interpretedVoiceBatch(transcript,wrong),/Unverified job metadata/);
});

test("the new 22-bay group resolves its own 16-to-24 restart without replacing the preceding group",()=>{
  for(const kind of ["measurement","correction"]) {
    for(const mistaken of ["16.","16 on center."]) {
      const data=mapleRidgeInterpretation(), next=data.events.find(e=>e.id==="second22");
      const original=next.sourceText;
      next.sourceText=original.replace("16.",mistaken);
      Object.assign(next,{kind,targetId:kind==="correction"?"second23":null});
      next.fields.spacing=16; // Incorrect provider value must not override the spoken correction.
      const b=interpretedVoiceBatch(transcript.replace(original,next.sourceText),data), rows=byId(b);
      assert.equal(b.items.length,14);
      assert.equal(b.issues.length,0);
      assert.equal(rows.second23.fields.bays,23);
      assert.equal(rows.second23.fields.spacing,16);
      assert.equal(rows.second23.corrections.length,0);
      assert.deepEqual([rows.second22.fields.bays,rows.second22.fields.spacing,rows.second22.fields.height],[22,24,8]);
      assert.equal(rows.second22.result.parsed.squareFeet,352);
      assert.equal(rows.second14.result.parsed.squareFeet,140);
      assert.equal(rows.second14.fields.spacing,16);
      assert.equal(b.items.filter(i=>i.fields.bays===22).length,1);
    }
  }
});

test("an omitted false-start prefix does not become an unassigned numeric row when the corrected group is present",()=>{
  const data=mapleRidgeInterpretation();
  const event=data.events.find(e=>e.id==="second22");
  event.sourceText=event.sourceText.slice(event.sourceText.indexOf("24 on center"));
  const b=interpretedVoiceBatch(transcript,data);
  assert.equal(b.issues.length,0);
  assert.equal(byId(b).second22.result.parsed.squareFeet,352);
  assert.equal(batchIndividuallyReadyItems(b).length,9);
  assert.equal(b.sourceText,transcript,"the original spoken false start is preserved");
});

test("a cross-unit restart is not silently treated as an abandoned spacing value",()=>{
  const data=mapleRidgeInterpretation(), event=data.events.find(e=>e.id==="second22");
  const original=event.sourceText;
  event.sourceText=original.replace("16.","16 feet.");
  const b=interpretedVoiceBatch(transcript.replace(original,event.sourceText),data);
  assert.equal(byId(b).second22.result.parsed.squareFeet,undefined);
  assert.equal(byId(b).attic.result.parsed.area,800,"independent attic still calculates");
});

test("bare final counts require a clear measurement context, not just walking numbers",()=>{
  for(const sourceText of ["14.","Back to 16 on center, same floor. One, two, three, four. 14."]) {
    const data=mapleRidgeInterpretation(), event=data.events.find(e=>e.id==="second14");
    const original=event.sourceText;
    event.sourceText=sourceText;
    const b=interpretedVoiceBatch(transcript.replace(original,sourceText),data);
    assert.equal(byId(b).second14.result.parsed.squareFeet,undefined,sourceText);
    assert.match(byId(b).second14.result.message,/bay count/,sourceText);
    assert.equal(byId(b).first21.result.parsed.squareFeet,231);
  }
});

test("garage alone does not create a made-up ceiling, wall or option; joystins and ribbons stays one record",()=>{
  const data=mapleRidgeInterpretation();
  const index=data.events.findIndex(e=>e.id==="joists");
  data.events.splice(index,0,{...fake("garage-heading","Garage."),fields:emptyFields()});
  const b=interpretedVoiceBatch(transcript,data);
  assert.equal(b.items.length,14);
  assert.equal(b.items.some(i=>i.id==="garage-heading"),false);
  assert.equal(b.items.filter(i=>i.section==="band joists").length,1);
  assert.equal(byId(b).joists.fields.quantity,31);
  assert.ok(b.items.findIndex(i=>i.id==="joists") < b.items.findIndex(i=>i.id==="base30"));
  assert.equal(b.items.filter(i=>i.optionalAddOn).length,0);
});

test("measurement speech cannot be swallowed as a recording label",()=>{
  assert.equal(recordingLabels("slot two, exterior walls 20 bays, take three").labels.length,0);
  const b=interpretedVoiceBatch("slot two, exterior walls 20 bays, take three",{jobNumber:null,events:[]});
  assert.equal(b.issues.length,1,"unassigned real numeric input must still be reviewed");
});

test("actual Record/Stop review preserves the refined sequence, metadata and incomplete unfinished area without saving (mocked services)",async()=>{
  const app=await voiceAppHarness(false,{browserTranscriptionAvailable:true,interpretationEnabled:true});
  app.api.transcript=transcript;
  app.api.interpretationResponse={interpretation:mapleRidgeInterpretation(),usage:null};
  await app.click("start");await app.click("stop");
  assert.equal(app.read("state.voiceBatch.metadata.recordingLabels[0].slot"),2);
  assert.equal(app.read("state.voiceBatch.metadata.recordingLabels[0].site"),"Maple Ridge");
  assert.equal(app.read("state.voiceBatch.items.length"),14);
  assert.equal(app.read("state.voiceBatch.items.find(i=>i.id==='second22').result.parsed.squareFeet"),352);
  assert.equal(app.read("state.voiceBatch.items.find(i=>i.id==='unfinished').fields.quantity"),7);
  const html=app.node("#voiceBatchReview").innerHTML;
  assert.match(html,/9 measurements ready for review/);
  assert.match(html,/data-total="walls">1029 SF/);
  assert.match(html,/data-total="attic">952 SF/);
  assert.match(html,/count 7.*dimensions/);
  assert.equal((html.match(/<h3>Takeoff review/g)||[]).length,1);
  await app.click("confirmVoiceBatch");
  assert.equal(app.saved.length,0);
  assert.equal(app.calls.filter(c=>c==="interpret").length,1);
});
