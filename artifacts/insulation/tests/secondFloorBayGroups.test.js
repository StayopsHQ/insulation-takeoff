import test from "node:test";
import assert from "node:assert/strict";
import { interpretedVoiceBatch } from "../src/interpretedBatch.js";
import { takeoffTotals } from "../src/calculations.js";
import { batchIndividuallyReadyItems } from "../src/voiceBatch.js";
import { renderVoiceBatchReview } from "../src/voiceBatchView.js";
import { confirmedSecondFloorGroups } from "./fixtures/gregSecondSample.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";
import { INTERPRETATION_INSTRUCTIONS } from "../worker/interpretation.js";

test("confirmed second-floor another 7 means a separate 7-bay wall at 2x4 / 24 OC / 8 feet, never fills the first spacing", () => {
  const {transcript,interpretation}=confirmedSecondFloorGroups();
  const batch=interpretedVoiceBatch(transcript,interpretation);
  assert.equal(batch.items.length,2);
  assert.equal(batch.issues.length,0);
  const [first,next]=batch.items;
  assert.equal(first.fields.bays,12);
  assert.equal(first.fields.spacing,null);
  assert.equal(first.result.parsed.spacing,undefined);
  assert.equal(first.result.parsed.squareFeet,undefined);
  assert.deepEqual([next.section,next.area,next.fields.bays,next.fields.framing,next.fields.spacing,next.fields.height],
    ["exterior walls","second floor walls",7,"2x4",24,8]);
  assert.equal(next.result.parsed.squareFeet,112);
  assert.equal(first.corrections.length,0);
  assert.deepEqual(batchIndividuallyReadyItems(batch).map(i=>i.id),["next7"]);
  assert.equal(takeoffTotals(batch.items.map(i=>i.result)).wallSF,112);
  assert.equal(batch.items.some(i=>i.section==="batt ceilings"),false);
});

test("an incorrect batt or replacement interpretation is locally recovered as a new wall group without editing the prior group", () => {
  for (const kind of ["measurement","clarification","correction"]) {
    const {transcript,interpretation}=confirmedSecondFloorGroups(16);
    Object.assign(interpretation.events[1],{
      kind,section:"batt ceilings",area:"batt ceilings",
      targetId:kind==="correction"?"first12":null,
      clarification:kind==="clarification"?"Which batts?":null,
      fields:{...interpretation.events[1].fields,bays:null,quantity:7}
    });
    const batch=interpretedVoiceBatch(transcript,interpretation);
    assert.equal(batch.items.length,2,kind);
    assert.equal(batch.issues.length,0,kind);
    assert.deepEqual(batch.items.map(i=>i.fields.bays),[12,7],kind);
    assert.deepEqual(batch.items.map(i=>i.fields.spacing),[16,24],kind);
    assert.deepEqual(batch.items.map(i=>i.result.parsed.squareFeet),[120,112],kind);
    assert.equal(batch.items[0].corrections.length,0);
  }
});

test("bats in this counted wall continuation means bays, not a batt product note", () => {
  const {transcript,interpretation}=confirmedSecondFloorGroups(null,"Another 7 bats.");
  interpretation.events[1].section="batt ceilings";
  const batch=interpretedVoiceBatch(transcript,interpretation);
  assert.equal(batch.items[1].section,"exterior walls");
  assert.equal(batch.items[1].fields.bays,7);
  assert.equal(batch.items[1].result.parsed.squareFeet,112);
  assert.equal(batch.items[1].materialNotes,undefined);
  assert.doesNotMatch(renderVoiceBatchReview(batch),/Material note:.*Batts/);
});

test("a standalone another seven never invents 24 OC when preceding spacing is unknown", () => {
  const {transcript:old,interpretation}=confirmedSecondFloorGroups();
  const next=interpretation.events[1];
  const previousText=next.sourceText;
  next.sourceText="Another 7 of them.";
  Object.assign(next.fields,{framing:null,height:null,spacing:null});
  const transcript=old.replace(previousText,next.sourceText);
  const batch=interpretedVoiceBatch(transcript,interpretation);
  assert.equal(batch.items[0].fields.spacing,null);
  assert.equal(batch.items[1].fields.spacing,null);
  assert.equal(batch.items[1].result.parsed.squareFeet,undefined);
});

test("wall continuation cannot override a spoken category or floor change", () => {
  for (const prefix of ["Batt ceilings, ","1st floor walls, "]) {
    const {transcript:old,interpretation}=confirmedSecondFloorGroups(16);
    const next=interpretation.events[1];
    const original=next.sourceText;
    next.sourceText=prefix+original;
    next.section="batt ceilings";
    const batch=interpretedVoiceBatch(old.replace(original,next.sourceText),interpretation);
    assert.equal(batch.items[1].bayContinuation,false);
    assert.equal(batch.items[1].result.parsed.squareFeet,undefined);
  }
});

test("Record/Stop review keeps 12 and 7 separate, uses no extra interpretation call and blocks saving unresolved first spacing", async () => {
  const {transcript,interpretation}=confirmedSecondFloorGroups();
  const app=await voiceAppHarness(false,{browserTranscriptionAvailable:true,interpretationEnabled:true});
  app.api.transcript=transcript;
  app.api.interpretationResponse={interpretation,usage:null};
  await app.click("start");await app.click("stop");
  assert.equal(app.read("state.voiceBatch.items.length"),2);
  assert.equal(app.read("state.voiceBatch.items[1].result.parsed.squareFeet"),112);
  assert.match(app.node("#voiceBatchReview").innerHTML,/1 measurement ready for review/);
  assert.doesNotMatch(app.node("#voiceBatchReview").innerHTML,/<h4>batt ceilings/);
  await app.click("confirmVoiceBatch");
  assert.equal(app.saved.length,0);
  assert.equal(app.calls.filter(c=>c==="interpret").length,1);
  assert.ok(INTERPRETATION_INSTRUCTIONS.includes("ANOTHER SEVEN WALL BAYS"));
});
