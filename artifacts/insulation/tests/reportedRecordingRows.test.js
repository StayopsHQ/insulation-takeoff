import test from "node:test";
import assert from "node:assert/strict";
import { interpretedVoiceBatch, refreshInterpretedReview } from "../src/interpretedBatch.js";
import { parseTranscript } from "../src/parser.js";
import { takeoffTotals } from "../src/calculations.js";
import { batchReadyItems, batchIndividuallyReadyItems } from "../src/voiceBatch.js";
import { renderVoiceBatchReview } from "../src/voiceBatchView.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";
import { reportedRecordingInterpretation, reportedRecordingTranscript } from "./fixtures/reportedRecordingRows.js";
import { SPACING_CORRECTION_TRANSCRIPT, collapsedWallInterpretation } from "./fixtures/spacingCorrectionSample.js";

const run=()=>interpretedVoiceBatch(reportedRecordingTranscript(),reportedRecordingInterpretation());
function staleReview() {
  const b=run();delete b.reviewRulesVersion;
  const row=b.items.splice(b.items.findIndex(i=>i.id==="second12"),1)[0];
  b.issues.push({id:"old-question",section:row.section,text:row.originalText,
    reason:"Confirm 24-inch on-center spacing.",candidateIds:[],resolved:false});
  const next=b.items.find(i=>i.id==="second8");
  next.fields.height=null;next.fields.framing=null;
  next.validationMessage="Missing wall inputs.";
  next.result.status="needs_review";delete next.result.parsed.squareFeet;
  b.interpretationAttempts=1;
  return b;
}
test("reported second-floor groups calculate 200, 192, 80, 60 without redundant spacing confirmation or a bay overwrite",()=>{
  const b=run(), rows=Object.fromEntries(b.items.map(i=>[i.id,i]));
  assert.equal(b.items.length,13);
  assert.equal(b.issues.length,0);
  for(const [id,sf,bays,spacing] of [["second20",200,20,16],["second12",192,12,24],["second8",80,8,16],["second6",60,6,16]]) {
    const row=rows[id];
    assert.equal(row.result.status,"calculated",`${id}: ${row.result.message}`);
    assert.deepEqual([row.fields.bays,row.fields.spacing,row.fields.height,row.fields.framing],[bays,spacing,8,"2x4"]);
    assert.equal(row.result.parsed.squareFeet,sf,id);
    assert.equal(row.corrections.length,0,"spacing return is a new group, never an overwrite");
  }
  assert.equal(rows.second12.inheritedInputs.height.fromId,"second20");
  assert.equal(rows.second8.inheritedInputs.framing.fromId,"second12");
  assert.equal(rows.second8.area,"second floor walls");
  assert.equal(rows.first10.result.parsed.squareFeet,180);
  assert.equal(rows.first10.fields.height,9,"second-floor height never leaks into first floor");
  assert.deepEqual(b.items.slice(0,4).map(i=>i.result.parsed.squareFeet).reduce((a,n)=>a+n,0),532);
});

test("only incomplete attic/counts/basement/unfinished category require choices; no invented dimensions or joist lengths",()=>{
  const b=run(), rows=Object.fromEntries(b.items.map(i=>[i.id,i]));
  assert.equal(batchIndividuallyReadyItems(b).length,9);
  assert.deepEqual(b.items.filter(i=>i.result.status!=="calculated").map(i=>i.id),["inaccessible","band18","basement","unfinished"]);
  assert.equal(rows.inaccessible.fields.length,null);
  assert.equal(rows.inaccessible.fields.width,null);
  assert.equal(rows.inaccessible.fields.bays,4);
  assert.equal(rows.inaccessible.fields.quantity,8);
  assert.match(rows.inaccessible.materialNotes.join(" "),/8 batts/);
  assert.deepEqual(rows.inaccessible.accessNotes,["inaccessible"]);
  assert.match(rows.inaccessible.result.message,/dimensions/);
  assert.deepEqual(rows.band18.fields.lengths,[]);
  assert.equal(rows.band18.fields.quantity,18);
  assert.match(rows.band18.result.message,/piece count.*length/);
  assert.equal(rows.band18.result.parsed.squareFeet,undefined);
  assert.equal(rows.unfinished.section,null);
  assert.equal(rows.unfinished.result.parsed.unclassifiedArea,600);
  assert.equal(rows.unfinished.result.parsed.squareFeet,undefined);
  assert.match(rows.unfinished.result.message,/600 SF.*not included/);
  assert.equal(batchReadyItems(b).length,0,"explicit confirmation cannot bypass unresolved choices");
});

test("provider clarification labels retain counts and incomplete records as scoped editable rows",()=>{
  const d=reportedRecordingInterpretation();
  for(const event of d.events.filter(e=>["inaccessible","band18","basement","unfinished"].includes(e.id))) {
    event.kind="clarification";event.clarification="Please clarify this measurement.";
  }
  const b=interpretedVoiceBatch(reportedRecordingTranscript(),d);
  assert.equal(b.items.length,13);
  assert.equal(b.issues.length,0);
  assert.equal(batchIndividuallyReadyItems(b).length,9);
  assert.equal(b.items.find(i=>i.id==="unfinished").result.parsed.unclassifiedArea,600);
  assert.match(b.items.find(i=>i.id==="inaccessible").materialNotes.join(" "),/8 batts/);
});

test("reported known totals remain separate and partial: 965 walls, 720 attic, exterior-only 19.3 caulk and 4.825 foam",()=>{
  const b=run(), totals=takeoffTotals(b.items.map(i=>i.result));
  assert.deepEqual([totals.wallSF,totals.exteriorWallSF,totals.atticSF],[965,965,720]);
  assert.deepEqual([totals.sprinklerArea,totals.blownArea,totals.bafflesLF],[180,540,40]);
  assert.deepEqual([totals.caulkTubes,totals.foamUnits],[19.3,4.825]);
  assert.equal(totals.totalMeasuredArea,2085);
  const html=renderVoiceBatchReview(b);
  assert.match(html,/192 sq ft calculated/);
  assert.match(html,/80 sq ft calculated/);
  assert.match(html,/8 batts/);
  assert.match(html,/totals are final/,"review explains that unresolved items make totals partial");
});

test("legacy parser also refuses unfinished-area category inference and explicit joist counts as lengths",()=>{
  for(const section of ["exterior walls","basement exterior"]) {
    const row=parseTranscript("Unfinished area, 20 by 30.",section);
    assert.equal(row.section,null);
    assert.equal(row.status,"needs_review");
    assert.equal(row.parsed.unclassifiedArea,600);
  }
  for(const source of ["Band joists 18 count","Band joists count 18","18 band joists"]) {
    const row=parseTranscript(source,"band joists");
    assert.equal(row.parsed.squareFeet,undefined,source);
  }
  const mislabeled={section:"basement exterior",status:"calculated",rawTranscript:"Unfinished area 20 by 30",parsed:{squareFeet:600}};
  assert.deepEqual([takeoffTotals([mislabeled]).wallSF,takeoffTotals([mislabeled]).caulkTubes],[0,0]);
});

test("actual stop/review handlers retain all 13 rows, identify nine ready rows, and do not save unresolved data (mock services)",async()=>{
  const a=await voiceAppHarness(false,{browserTranscriptionAvailable:true,interpretationEnabled:true});
  a.api.transcript=reportedRecordingTranscript();
  a.api.interpretationResponse={interpretation:reportedRecordingInterpretation(),usage:null};
  await a.click("start");await a.click("stop");
  assert.equal(a.read("state.voiceBatch.items.length"),13);
  assert.match(a.node("#voiceBatchReview").innerHTML,/9 measurements ready/);
  assert.equal(a.saved.length,0);
  await a.click("confirmVoiceBatch");
  assert.equal(a.saved.length,0);
  assert.equal(a.calls.filter(c=>c==="interpret").length,1);
});

test("no framing/height inheritance across named floors, areas, uncertain numbers or unsupported spacing",()=>{
  for(const mutate of [
    e=>{e.sourceText="First floor, now 24 on center, 12 bays.";e.area="first floor walls";},
    e=>{e.sourceText="Now 14 on center, 12 bays.";},
    e=>{e.sourceText="Now 24 on center, maybe 12 bays?";},
    e=>{e.area="second floor north room";}
  ]) {
    const d=reportedRecordingInterpretation();mutate(d.events[1]);
    const text=d.events.map(e=>e.sourceText).join(" ");
    const b=interpretedVoiceBatch(text,d);
    const row=b.items.find(i=>i.id==="second12");
    assert.ok(!row || row.result.status!=="calculated");
  }
});

test("existing unsaved cached recording is repaired on restore with no new interpretation request",async()=>{
  const a=await voiceAppHarness(false,{browserTranscriptionAvailable:true,interpretationEnabled:true});
  a.api.transcript=reportedRecordingTranscript();
  a.api.interpretationResponse={interpretation:reportedRecordingInterpretation(),usage:null};
  await a.click("start");await a.click("stop");
  const old=staleReview();
  a.evaluate(`state.voiceBatch=${JSON.stringify(old)};persistVoiceDraft();state.voiceBatch=null;restoreVoiceDraft(state.activeJob.id);renderBatchReview();`);
  assert.equal(a.read("state.voiceBatch.items.length"),13);
  assert.equal(a.read("state.voiceBatch.interpretationAttempts"),1);
  assert.match(a.node("#voiceBatchReview").innerHTML,/192 sq ft calculated/);
  assert.match(a.node("#voiceBatchReview").innerHTML,/80 sq ft calculated/);
  assert.equal(a.read("state.voiceBatch.sourceText"),reportedRecordingTranscript());
  assert.equal(a.calls.filter(c=>c==="interpret").length,1,"restore did not spend or retry");
  assert.equal(a.saved.length,0);
});

test("cached recheck preserves already-applied spoken corrections and never overwrites saved or manually edited rows",()=>{
  const b=interpretedVoiceBatch(SPACING_CORRECTION_TRANSCRIPT,collapsedWallInterpretation());
  delete b.reviewRulesVersion;
  const checked=refreshInterpretedReview(b);
  assert.notEqual(checked,b);
  assert.deepEqual(checked.items.map(i=>[i.fields.bays,i.result.parsed.squareFeet]),[[23,253],[10,180]]);
  assert.equal(checked.items[0].corrections.length,1);
  for(const edited of [true,false]) {
    const old=staleReview();
    if(edited) old.items[0].corrections.push({utterance:"Edited during review"});
    else old.items[0].saved=true;
    assert.equal(refreshInterpretedReview(old),old);
  }
});
