import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseTranscript, detectSection } from "../src/parser.js";
import { findVoiceSectionMentions } from "../src/voiceBoundaries.js";
import { interpretedVoiceBatch } from "../src/interpretedBatch.js";
import { batchIndividuallyReadyItems } from "../src/voiceBatch.js";
import { renderVoiceBatchReview } from "../src/voiceBatchView.js";
import { takeoffTotals } from "../src/calculations.js";
import { prepareOriginalFormRows,prepareTakeoffFormData,createCompletedTakeoffPdf } from "../src/takeoffPdf.js";
import { resolveFormRow } from "../src/takeoffFormRows.js";
import { emptyFields } from "./fixtures/interpretationFixture.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";
import { GREG_SECOND_TRANSCRIPT as transcript,gregSecondInterpretation } from "./fixtures/gregSecondSample.js";
import { INTERPRETATION_INSTRUCTIONS,interpretRecording } from "../worker/interpretation.js";

const event = (id,section,sourceText,fields,area=section) => ({
  id,section,sourceText,area,kind:"measurement",targetId:null,fields:{...emptyFields(),...fields},clarification:null
});
const addonEvents = () => [
  event("cathedral","cathedral ceiling","Cathedral ceiling 20 by 12.",{length:20,width:12}),
  event("addon","garage ceiling","Garage ceiling is gonna be an add-on, 10 by 10.",{length:10,width:10})
];
const addonSource = () => addonEvents().map(e=>e.sourceText).join(" ");

test("second Greg sample retains distinct roof surfaces and all uncertain counts/spacing without fabricating garage-ceiling dimensions", () => {
  const batch=interpretedVoiceBatch(transcript,gregSecondInterpretation());
  const byId=Object.fromEntries(batch.items.map(i=>[i.id,i]));
  assert.equal(batch.items.length,6);
  assert.equal(batch.issues.length,2);
  assert.deepEqual(batchIndividuallyReadyItems(batch).map(i=>i.id),["cathedral","roof"]);
  assert.deepEqual([byId.cathedral.section,byId.cathedral.result.parsed.squareFeet],["cathedral ceiling",240]);
  assert.deepEqual([byId.roof.section,byId.roof.result.parsed.squareFeet],["flat roof",400]);
  assert.deepEqual(byId.roof.accessNotes,["accessible"]);
  assert.deepEqual([byId.first.fields.bays,byId.first.fields.height,byId.first.fields.spacing],[32,9,60]);
  assert.match(byId.first.result.message,/Spacing 60.*unsupported/);
  assert.deepEqual([byId.garage.fields.framing,byId.garage.fields.bays,byId.garage.fields.spacing,byId.garage.fields.height],["2x6",30,10,null]);
  assert.match(byId.garage.result.message,/10 foot.*unsupported/);
  assert.equal(byId.another.fields.bays,7);
  assert.equal(byId.another.area,"second floor walls");
  assert.equal(byId.rim.fields.quantity,25);
  assert.match(byId.rim.result.message,/piece count.*length/);
  for(const id of ["first","another","rim","garage"]) assert.equal(byId[id].result.parsed.squareFeet,undefined,id);
  assert.equal(batch.items.some(i=>i.section==="garage ceiling"),false);
  const totals=takeoffTotals(batch.items.map(i=>i.result));
  assert.equal(totals.totalMeasuredArea,640);
  assert.equal(totals.wallSF,0);
  assert.equal(totals.atticSF,0);
  assert.equal(totals.caulkTubes,0);
  assert.equal(totals.foamUnits,0);
  assert.match(renderVoiceBatchReview(batch),/2 measurements ready for review/);
});

test("new category/floor cues are recognized, but a rim piece count never becomes a length", () => {
  for(const [text,expected] of [["cathedral ceiling","cathedral ceiling"],["flat roof","flat roof"],["rim joists","band joists"],["garage ceiling","garage ceiling"],["garage walls","garage walls"]])
    assert.equal(detectSection(text),expected);
  assert.ok(findVoiceSectionMentions("2nd floor, unclear count. 1st floor walls 32 bays.").some(m=>m.area==="2nd floor"));
  assert.equal(parseTranscript("Rim joists, I'd say there's 25 of them.").parsed.squareFeet,undefined);
  assert.equal(parseTranscript("Rim joists 25 feet.").parsed.squareFeet,125);
  assert.equal(parseTranscript("cathedral ceiling 20 by 12").parsed.squareFeet,240);
  assert.equal(parseTranscript("flat roof 20 by 20").parsed.squareFeet,400);
  const ceiling=parseTranscript("garage ceiling optional add-on 10 by 10");
  assert.equal(ceiling.parsed.optionalAddOn,true);
  assert.equal(takeoffTotals([ceiling]).totalMeasuredArea,0);
});

test("unsupported speech spacing is preserved even if a mocked provider incorrectly substitutes 16 or interprets spacing as height", () => {
  const data=gregSecondInterpretation();
  data.events.find(e=>e.id==="first").fields.spacing=16;
  Object.assign(data.events.find(e=>e.id==="garage").fields,{spacing:24,height:10});
  const batch=interpretedVoiceBatch(transcript,data);
  assert.equal(batch.items.find(i=>i.id==="first").fields.spacing,60);
  assert.equal(batch.items.find(i=>i.id==="garage").fields.spacing,10);
  assert.equal(batch.items.find(i=>i.id==="garage").fields.height,null);
  assert.equal(takeoffTotals(batch.items.map(i=>i.result)).totalMeasuredArea,640);
});

test("another seven creates one new wall in reliable context; pauses and floor ordinals do not add counts", () => {
  const es=[
    event("first","exterior walls","1st floor exterior walls, 12 bays, 2 by four, 8 foot, 16 on center.",
      {bays:12,framing:"2x4",height:8,spacing:16},"first floor walls"),
    event("second","exterior walls","Another 7 of them.",{bays:7,framing:"2x4",height:8,spacing:16},"first floor walls")
  ];
  const input=es.map(e=>e.sourceText).join(" Hold on, walking over. Okay. ");
  const b=interpretedVoiceBatch(input,{jobNumber:null,events:es});
  assert.equal(b.issues.length,0);
  assert.equal(b.items.length,2);
  assert.deepEqual(b.items.map(i=>i.result.parsed.squareFeet),[120,70]);
  assert.equal(b.items[0].fields.bays,12);
});

test("optional garage-ceiling inclusion changes totals and original-form rows only after selection", async () => {
  const b=interpretedVoiceBatch(addonSource(),{jobNumber:null,events:addonEvents()});
  const [roof,addon]=b.items;
  assert.equal(addon.optionalAddOn,true);
  assert.equal(addon.includeInTakeoff,false);
  assert.equal(takeoffTotals(b.items.map(i=>i.result)).totalMeasuredArea,240);
  assert.match(renderVoiceBatchReview(b),/data-batch-addon="addon"/);
  assert.match(renderVoiceBatchReview(b),/Optional add-on excluded/);
  // Exact printed rows are selected explicitly by the test, never inferred.
  roof.result.parsed.formMaterialId="slopes-r38-16k";
  addon.result.parsed.formMaterialId="garage-r19-15";
  assert.equal(resolveFormRow({...roof.result,parsed:{material:"R-38"}}),null);
  const excluded=prepareOriginalFormRows(b.items.map(i=>i.result));
  assert.equal(excluded.length,1);
  assert.equal(excluded[0].quantity,240);
  assert.equal(prepareTakeoffFormData({entries:b.items.map(i=>i.result)}).entries.length,1);
  addon.result.parsed.includeInTakeoff=true;
  assert.equal(takeoffTotals(b.items.map(i=>i.result)).totalMeasuredArea,340);
  assert.equal(prepareOriginalFormRows(b.items.map(i=>i.result)).length,2);
  const template=await readFile(new URL("../public/takeoff-form.pdf",import.meta.url));
  const pdf=await createCompletedTakeoffPdf(template,{entries:b.items.map(i=>i.result),job:{name:"Mock only"}});
  assert.ok(pdf.bytes?.length>0 || pdf.length>0,"original PDF generation succeeded");
});

test("an add-on announcement carries to subsequent garage-ceiling measurements but not garage walls", () => {
  const es=[
    event("ga1","garage ceiling","10 by 10.",{length:10,width:10}),
    event("ga2","garage ceiling","Another garage ceiling 12 by 10.",{length:12,width:10}),
    event("walls","garage walls","Garage walls 20 by 10.",{length:20,width:10})
  ];
  const b=interpretedVoiceBatch(`Garage ceiling is gonna be an add-on. ${es.map(e=>e.sourceText).join(" ")}`,{jobNumber:null,events:es});
  assert.equal(b.items[0].optionalAddOn,true);
  assert.equal(b.items[1].optionalAddOn,true);
  assert.equal(b.items[2].optionalAddOn,undefined);
  const totals=takeoffTotals(b.items.map(i=>i.result));
  assert.equal(totals.totalMeasuredArea,200);
  assert.equal(totals.wallSF,200);
  assert.equal(totals.exteriorWallSF,0,"garage walls are not automatically exterior-wall caulk area");
  const heading=event("heading","garage ceiling","Garage ceiling is gonna be an add-on.",{});
  const empty=interpretedVoiceBatch(heading.sourceText,{jobNumber:null,events:[heading]});
  assert.equal(empty.items.length,0);
  assert.equal(empty.issues.length,0);
});

test("real recording handlers retain local ambiguities; add-on choice survives save, reload and later changes using mock storage", async () => {
  const app=await voiceAppHarness(false,{browserTranscriptionAvailable:true,interpretationEnabled:true});
  app.api.transcript=transcript;
  app.api.interpretationResponse={interpretation:gregSecondInterpretation(),usage:null};
  await app.click("start");await app.click("stop");
  assert.match(app.node("#voiceBatchReview").innerHTML,/2 measurements ready for review/);
  await app.click("confirmVoiceBatch");
  assert.equal(app.saved.length,0);
  const optionApp=await voiceAppHarness(false,{browserTranscriptionAvailable:true,interpretationEnabled:true});
  optionApp.api.transcript=addonSource();
  optionApp.api.interpretationResponse={interpretation:{jobNumber:null,events:addonEvents()},usage:null};
  await optionApp.click("start");await optionApp.click("stop");
  optionApp.evaluate('setBatchAddOn("addon",true)');
  assert.equal(optionApp.read("state.voiceBatch.items[1].result.parsed.includeInTakeoff"),true);
  optionApp.evaluate('setBatchAddOn("addon",false)');
  await optionApp.click("confirmVoiceBatch");
  assert.equal(optionApp.saved.length,2);
  assert.equal(optionApp.saved[1].measurement.parsed.includeInTakeoff,false);
  assert.equal(takeoffTotals(optionApp.saved.map(s=>s.measurement)).totalMeasuredArea,240);
  await optionApp.evaluate('saveAddOnInclusion("entry-2",true)');
  assert.equal(takeoffTotals(optionApp.saved.map(s=>s.measurement)).totalMeasuredArea,340);
  const reloaded=JSON.parse(JSON.stringify(optionApp.saved.map(s=>s.measurement)));
  assert.equal(takeoffTotals(reloaded).totalMeasuredArea,340);
  assert.equal(app.calls.filter(c=>c==="interpret").length,1);
  assert.equal(optionApp.calls.filter(c=>c==="interpret").length,1);
});

test("second-sample guidance uses the existing single mocked interpretation call, never extra paid interpretation", async () => {
  let calls=0;
  await interpretRecording({transcript,section:null},{OPENAI_API_KEY:"test"},async (_url,options)=>{
    calls++;
    const prompt=JSON.parse(options.body).instructions;
    assert.equal(prompt,INTERPRETATION_INSTRUCTIONS);
    for (const s of ["All 60 on center","10 foot on center","Another 7 of them","Cathedral ceiling","Flat roof","25 of them","OPTIONAL"]) assert.ok(prompt.includes(s),s);
    return Response.json({status:"completed",output:[{content:[{type:"output_text",text:JSON.stringify(gregSecondInterpretation())}]}]});
  },()=>{});
  assert.equal(calls,1);
});
