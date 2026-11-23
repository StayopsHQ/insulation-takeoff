import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { interpretedVoiceBatch } from "../src/interpretedBatch.js";
import { parseVoiceBatch, batchIndividuallyReadyItems } from "../src/voiceBatch.js";
import { takeoffTotals } from "../src/calculations.js";
import { createCompletedTakeoffPdf, prepareOriginalFormRows } from "../src/takeoffPdf.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";
import { emptyFields } from "./fixtures/interpretationFixture.js";
import { SPACING_CORRECTION_TRANSCRIPT as transcript, collapsedWallInterpretation, longSpacingTranscript } from "./fixtures/spacingCorrectionSample.js";

const check=b=>{
  assert.equal(b.items.length,2);
  assert.equal(b.issues.length,0);
  assert.deepEqual(b.items.map(i=>[i.result.parsed.bays,i.result.parsed.framing,i.result.parsed.spacing,i.result.parsed.height,i.result.parsed.squareFeet]),
    [[23,"2x4",16,9,253],[10,"2x4",24,9,180]]);
  assert.equal(b.items[0].corrections.length,1);
  assert.equal(b.items[1].corrections.length,0);
};

test("the exact failed first-floor passage recovers two records from a collapsed clarification, correction or measurement",()=>{
  for(const kind of ["clarification","measurement","correction"]) {
    const data=collapsedWallInterpretation();
    data.events[0].kind=kind;
    check(interpretedVoiceBatch(transcript,data));
  }
  const b=interpretedVoiceBatch(transcript,collapsedWallInterpretation());
  assert.match(b.items[0].originalText,/25 bays/);
  assert.match(b.items[0].corrections[0].utterance,/23 bays.*I counted two twice/);
  assert.doesNotMatch(b.items[1].originalText,/25 bays|23 bays/);
  assert.match(b.items[1].originalText,/Now 24/);
  assert.equal(b.items[1].inheritedInputs.height.fromId,b.items[0].id);
  const t=takeoffTotals(b.items.map(i=>i.result));
  assert.deepEqual([t.wallSF,t.exteriorWallSF,t.caulkTubes,t.foamUnits],[433,433,8.66,2.165]);
});

test("the existing local comparison/parser also separates the corrected group from the spacing change",()=>{
  const b=parseVoiceBatch(transcript);
  check(b);
  assert.deepEqual(b.items.map(i=>i.area),["first floor walls","first floor walls"]);
});

test("spacing changes split independently of floor or wall-area category",()=>{
  for(const [prefix,section,area] of [
    ["Second floor, exterior walls","exterior walls","second floor walls"],
    ["Third floor, exterior walls","exterior walls","third floor walls"],
    ["Basement exterior walls","basement exterior","basement exterior"],
    ["Party walls","party walls","party walls"],
    ["Garage walls","garage walls","garage walls"]
  ]) {
    const source=transcript.replace("First floor, exterior walls",prefix);
    const b=interpretedVoiceBatch(source,collapsedWallInterpretation(source,section,area));
    check(b);
    check(parseVoiceBatch(source));
    assert.ok(b.items.every(i=>i.section===section && i.area===area));
    assert.equal(takeoffTotals(b.items.map(i=>i.result)).exteriorWallSF,section==="exterior walls"?433:0);
  }
});

test("an omitted duplicate-count explanation cannot become an unassigned number or prevent inheriting height",()=>{
  const expanded=interpretedVoiceBatch(transcript,collapsedWallInterpretation());
  const [first,second]=expanded.items;
  const events=[
    {id:first.id,kind:"measurement",section:first.section,area:first.area,sourceText:first.originalText,
      fields:{...first.fields,bays:25},targetId:null,clarification:null},
    {id:"correction",kind:"correction",section:first.section,area:first.area,sourceText:"Actually make that 23 bays.",
      fields:{...emptyFields(),bays:23},targetId:first.id,clarification:null},
    {id:second.id,kind:"measurement",section:second.section,area:second.area,sourceText:second.originalText,
      fields:second.fields,targetId:null,clarification:null}
  ];
  check(interpretedVoiceBatch(transcript,{jobNumber:null,events}));
});

test("long source quotes preserve every word and still calculate and fill the existing two-page PDF",async()=>{
  const source=longSpacingTranscript();
  assert.ok(source.length>20_000);
  const b=interpretedVoiceBatch(source,collapsedWallInterpretation(source));
  check(b);
  assert.equal(b.sourceText,source);
  assert.ok(b.items[0].originalText.length>20_000);
  const entries=b.items.map(i=>({...i.result,rawTranscript:i.originalText,
    parsed:{...i.result.parsed,formMaterialId:"ext-r19-15k-9ft",originalVoiceTranscript:source}}));
  const template=await readFile(new URL("../public/takeoff-form.pdf",import.meta.url));
  const pdf=await createCompletedTakeoffPdf(template,{entries});
  assert.equal((await PDFDocument.load(pdf)).getPageCount(),2);
  assert.equal(prepareOriginalFormRows(entries).find(g=>g.row.id==="ext-r19-15k-9ft").quantity,433);
  assert.equal(entries[0].parsed.originalVoiceTranscript,source);
});

test("a separate incomplete area does not discard either clearly corrected wall record",()=>{
  const tail="Unfinished area. My count is seven.";
  const data=collapsedWallInterpretation();
  data.events.push({id:"unfinished",kind:"measurement",section:null,area:"unfinished area",sourceText:tail,
    fields:{...emptyFields(),quantity:7},targetId:null,clarification:null});
  const b=interpretedVoiceBatch(`${transcript} ${tail}`,data);
  assert.equal(b.items.length,3);
  assert.equal(batchIndividuallyReadyItems(b).length,2);
  assert.equal(b.items[2].result.parsed.squareFeet,undefined);
  assert.equal(takeoffTotals(b.items.map(i=>i.result)).wallSF,433);
});

test("long recording uses actual review, explicit confirmation and Finish handlers without the PDF text-limit error (mock services)",async()=>{
  const source=longSpacingTranscript();
  const app=await voiceAppHarness(false,{browserTranscriptionAvailable:true,interpretationEnabled:true});
  app.api.transcript=source;
  app.api.interpretationResponse={interpretation:collapsedWallInterpretation(source),usage:null};
  await app.click("start");await app.click("stop");
  assert.equal(app.read("state.voiceBatch.items.length"),2);
  assert.match(app.node("#voiceBatchReview").innerHTML,/2 measurements ready/);
  assert.equal(app.saved.length,0);
  await app.click("confirmVoiceBatch");
  assert.equal(app.saved.length,2);
  assert.equal(app.saved[0].measurement.parsed.originalVoiceTranscript,source);
  // Explicit test-only material choice, never inferred from Greg's dictation.
  app.evaluate("state.entries.forEach(e=>{e.parsed.formMaterialId='ext-r19-15k-9ft'});");
  await app.click("finishTakeoff");
  const pdf=app.blobs.find(b=>b.type==="application/pdf");
  assert.ok(pdf,"Finish produced the original form");
  assert.equal((await PDFDocument.load(await pdf.arrayBuffer())).getPageCount(),2);
  assert.equal(app.calls.filter(c=>c==="interpret").length,1);
});

test("PDF cells use concise summaries for many different measurements and never raw source text",async()=>{
  const template=await readFile(new URL("../public/takeoff-form.pdf",import.meta.url));
  const many=Array.from({length:40},(_,i)=>({section:"slopes",status:"calculated",
    rawTranscript:"Full recording ".repeat(3000),
    parsed:{dimensionPairs:[[20+i,10]],squareFeet:(20+i)*10,formMaterialId:"slopes-r38-16k"}}));
  assert.equal((await PDFDocument.load(await createCompletedTakeoffPdf(template,{entries:many}))).getPageCount(),2);
  const quantityOnly={section:"caulk",status:"calculated",rawTranscript:"Full recording ".repeat(3000),
    parsed:{quantity:10,unit:"tubes",formMaterialId:"other-caulk"}};
  assert.deepEqual(prepareOriginalFormRows([quantityOnly])[0].measurements,["Reviewed quantity"]);
  await createCompletedTakeoffPdf(template,{entries:[quantityOnly]});
  assert.ok(quantityOnly.rawTranscript.length>20_000);
});
