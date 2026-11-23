import test from "node:test";
import assert from "node:assert/strict";
import { parseTranscript, normalizeNumbers, detectSection } from "../src/parser.js";
import { interpretedVoiceBatch } from "../src/interpretedBatch.js";
import { batchIndividuallyReadyItems, batchReadyItems, recalculateBatchItem } from "../src/voiceBatch.js";
import { renderVoiceBatchReview } from "../src/voiceBatchView.js";
import { takeoffTotals } from "../src/calculations.js";
import { emptyFields } from "./fixtures/interpretationFixture.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";
import { INTERPRETATION_INSTRUCTIONS, interpretRecording } from "../worker/interpretation.js";

const event = (id, section, sourceText, fields = {}, area = section) => ({
  id, kind:"measurement", section, sourceText, area, targetId:null,
  fields:{...emptyFields(),...fields}, clarification:null
});
// Assembles the supplied Greg fragments with explicitly complete synthetic
// measurements to test local handling. It is NOT a full recording or live GPT output.
const events = [
  event("initial","exterior walls","Exterior walls, two by four, nine foot, 37.",{framing:"2x4",height:9}),
  event("band","band joists","Banjoist 12, 16 and 20.",{lengths:[12,16,20]}),
  event("wall","exterior walls","Second floor exterior walls, 20 bays, two by four, nine foot, 24 on centers.",
    {bays:20,framing:"2x4",height:9,spacing:24},"second floor walls"),
  event("wall2","exterior walls","Another section, 10 bays.",{bays:10,framing:"2x4",height:9,spacing:24},"second floor walls"),
  event("wall3","exterior walls","We're going back to 16 now, another section, 8 bays.",
    {bays:8,framing:"2x4",height:9,spacing:16},"second floor walls"),
  {...event("unclear","exterior walls","25 and then 24 on centers, got 7 of them.",{},"second floor walls"),
    kind:"clarification",clarification:"What does 25 refer to, and is 7 a bay count?"},
  event("attic","attic","This attic, 32 by 42, with sprinklers.",{length:32,width:42,sprinklers:true}),
  event("attic2","attic","Another section, 18 by 24, no sprinklers.",{length:18,width:24,sprinklers:false}),
  event("basement",null,"Just 60 by 9.",{length:60,width:9},"unfinished basement"),
  event("garage","garage ceiling","Garage ceilings, bats, 10 by 20.",{length:10,width:20})
];
const source = events.map(e=>e.sourceText).map((s,i)=>i===6?`${s} That's not accessible. It's inaccessible.`:
  i===3?`Hold on, I'm walking over here. Let me start that phrase again. ${s}`:
  i===8?`Basement's all unfinished. ${s}`:s).join(" ");
const data = () => ({jobNumber:null,events:structuredClone(events)});
const rows = batch => batch.items.map(i=>i.result);

test("Greg's banjoist, bats-ceilings, two by four and all three spacing phrases are recognized without changing formulas", () => {
  assert.equal(parseTranscript("Banjoist 12, 16 and 20").parsed.squareFeet,240);
  assert.equal(detectSection("bats ceilings"),"batt ceilings");
  assert.equal(detectSection("garage ceilings with bats"),"garage ceiling");
  assert.equal(detectSection("bats"),null,"batts alone do not identify a ceiling category");
  for (const phrase of ["on center","on centers","in the center"]) {
    const wall = parseTranscript(`Exterior walls 20 bays two by four 9 foot 16 ${phrase}`);
    assert.deepEqual([wall.parsed.framing,wall.parsed.spacing,wall.parsed.squareFeet],["2x4",16,220]);
    const unsupported = parseTranscript(`Exterior walls 20 bays two by four 9 foot 14 ${phrase}`);
    assert.equal(unsupported.parsed.spacing,14);
    assert.equal(unsupported.parsed.squareFeet,undefined);
  }
  assert.equal(normalizeNumbers("16 on centers"),"16 oc");
});

test("Greg-style continuous flow retains known wall inputs, forward spacing, distinct attics and local ambiguity", () => {
  const batch = interpretedVoiceBatch(source,data());
  assert.equal(batch.items.length,10);
  assert.equal(batch.issues.length,0);
  const byId = Object.fromEntries(batch.items.map(i=>[i.id,i]));
  assert.match(byId.unclear.result.message,/What does 25 refer to/,"uncertainty stays on its own editable row");
  assert.match(byId.initial.result.message,/bay count.*spacing/);
  assert.equal(byId.initial.result.parsed.squareFeet,undefined);
  assert.deepEqual([byId.wall.result.parsed.squareFeet,byId.wall2.result.parsed.squareFeet,byId.wall3.result.parsed.squareFeet],[360,180,88]);
  assert.equal(byId.wall.fields.spacing,24,"going back to 16 must not edit prior walls");
  assert.equal(byId.wall3.fields.spacing,16);
  assert.deepEqual(Object.keys(byId.wall2.inheritedInputs).sort(),["framing","height","spacing"]);
  assert.deepEqual(Object.keys(byId.wall3.inheritedInputs).sort(),["framing","height"]);
  assert.equal(byId.basement.section,null);
  assert.equal(byId.basement.result.status,"needs_review");
  assert.match(byId.basement.result.message,/walls, a ceiling, or another surface/);
  assert.equal(byId.garage.result.parsed.squareFeet,200);
  assert.equal(byId.garage.fields.material,null,"bats does not guess an R-value");
  assert.match(byId.garage.result.parsed.materialNotes[0],/Batts.*bats.*no R-value/);
  assert.deepEqual(byId.attic.accessNotes,["not accessible","inaccessible"]);
  assert.equal(byId.attic2.accessNotes,undefined);
  assert.deepEqual(batchIndividuallyReadyItems(batch).map(i=>i.id),["band","wall","wall2","wall3","attic","attic2","garage"]);
  assert.equal(batchReadyItems(batch).length,0,"unresolved items still require explicit resolution");
  const totals = takeoffTotals(rows(batch));
  assert.deepEqual([totals.wallSF,totals.atticSF,totals.exteriorWallSF,totals.caulkTubes,totals.foamUnits],
    [628,1776,628,12.56,3.14]);
  assert.deepEqual([totals.sprinklerArea,totals.blownArea,totals.bafflesLF,totals.totalMeasuredArea],[403.2,1372.8,50,2844]);
  const html = renderVoiceBatchReview(batch);
  assert.match(html,/Access note:.*not accessible; inaccessible/);
  assert.match(html,/Retained from the preceding wall/);
  assert.match(html,/7 measurements ready for review/);
});

test("unlabeled 37, the 25/24/7 phrase and unfinished basement cannot be silently turned into calculated exterior walls", () => {
  for (const e of [
    event("bad","exterior walls",events[0].sourceText,{bays:37,framing:"2x4",height:9,spacing:16}),
    event("bad","exterior walls",events[5].sourceText,{bays:7,framing:"2x4",height:9,spacing:24}),
    event("bad","exterior walls","Basement's all unfinished, just 60 by 9.",{length:60,width:9})
  ]) {
    const batch = interpretedVoiceBatch(e.sourceText,{jobNumber:null,events:[e]});
    assert.equal(batchIndividuallyReadyItems(batch).length,0,e.sourceText);
    assert.equal(batch.items[0].result.parsed.squareFeet,undefined,e.sourceText);
    assert.equal(batch.items[0].result.parsed.area,undefined,e.sourceText);
    assert.equal(takeoffTotals(rows(batch)).exteriorWallSF,0,e.sourceText);
    assert.equal(takeoffTotals(rows(batch)).caulkTubes,0,e.sourceText);
  }
  const b = data();
  b.events.find(e=>e.id==="basement").section="exterior walls";
  const batch = interpretedVoiceBatch(source,b);
  assert.equal(batch.items.find(i=>i.id==="basement").section,null);
  assert.equal(batch.items.find(i=>i.id==="garage").result.parsed.squareFeet,200);
});

test("wall input inheritance stops at an area change or unresolved intervening phrase", () => {
  const first = events[2];
  for (const area of ["basement","first floor walls"]) {
    const second = event("next","exterior walls","Another section 8 bays.",{bays:8,framing:"2x4",height:9,spacing:24},area);
    const batch = interpretedVoiceBatch(`${first.sourceText} ${second.sourceText}`,{jobNumber:null,events:[first,second]});
    assert.equal(batch.items[1].result.requiresReview,true);
    assert.equal(Object.keys(batch.items[1].inheritedInputs).length,0);
  }
  const next = event("next","exterior walls","Another section 8 bays.",{bays:8,framing:"2x4",height:9,spacing:24},"second floor walls");
  const es = [first,events[5],next];
  const batch = interpretedVoiceBatch(es.map(e=>e.sourceText).join(" "),{jobNumber:null,events:es});
  assert.equal(batch.items[1].result.requiresReview,true);
  const reference = event("ref","exterior walls","Another section, got 6 of them.",
    {bays:6,framing:"2x4",height:9,spacing:24},"second floor walls");
  const clear=interpretedVoiceBatch(`${first.sourceText} ${reference.sourceText}`,{jobNumber:null,events:[first,reference]});
  assert.equal(clear.items[1].result.parsed.squareFeet,108,"an unambiguous immediate bay referent is supported");
  assert.equal(clear.items[1].result.requiresReview,false);
});

test("attic access notes survive local edits and stay on their original attic, never becoming a category or quantity", () => {
  const batch = interpretedVoiceBatch(source,data());
  const attic = batch.items.find(i=>i.id==="attic");
  attic.text="attic 30 by 40 with sprinklers";
  recalculateBatchItem(attic);
  assert.deepEqual(attic.result.parsed.accessNotes,["not accessible","inaccessible"]);
  assert.equal(attic.result.parsed.area,1200);
  const es=[events[6],events[9]];
  const afterGarage=`${es[0].sourceText} ${es[1].sourceText} That's inaccessible.`;
  const b=interpretedVoiceBatch(afterGarage,{jobNumber:null,events:es});
  assert.equal(b.items[0].accessNotes,undefined,"do not borrow an access note across garage category");
  const quoted = event("note","attic","This attic 10 by 20. That's not accessible. It's inaccessible.",{length:10,width:20});
  const within = interpretedVoiceBatch(quoted.sourceText,{jobNumber:null,events:[quoted]});
  assert.deepEqual(within.items[0].result.parsed.accessNotes,["not accessible","inaccessible"]);
  assert.equal(within.items.length,1);
});

test("future spacing cannot retroactively correct a wall; explicit height corrections still apply locally", () => {
  const wall = events[2];
  const forward = {...event("future","exterior walls","We're going back to 16 now.",{spacing:16},"second floor walls"),kind:"correction",targetId:"wall"};
  const b=interpretedVoiceBatch(`${wall.sourceText} ${forward.sourceText}`,{jobNumber:null,events:[wall,forward]});
  assert.equal(b.items[0].fields.spacing,24);
  assert.match(b.issues[0].reason,/next wall/);
  const height = {...event("height","exterior walls","Actually it's 8-foot walls.",{height:8},"second floor walls"),kind:"correction",targetId:"wall"};
  const fixed=interpretedVoiceBatch(`${wall.sourceText} ${height.sourceText}`,{jobNumber:null,events:[wall,height]});
  assert.equal(fixed.items[0].fields.height,8);
  assert.equal(fixed.items[0].result.parsed.squareFeet,320);
  assert.equal(fixed.issues.length,0);
});

test("Greg vocabulary and ambiguity instructions travel in the existing single mocked interpretation request", async () => {
  let calls=0;
  await interpretRecording({transcript:source,section:null},{OPENAI_API_KEY:"test-only"},async (_url,opts)=>{
    calls++;
    const prompt=JSON.parse(opts.body).instructions;
    for (const phrase of ["banjoist","Bats","on centers","in the center","We're going back to 16 now",
      "not accessible","inaccessible","Basement's all unfinished","just 60 by 9","25 and then 24 on centers, got 7 of them"]) {
      assert.ok(prompt.includes(phrase),phrase);
    }
    assert.equal(prompt,INTERPRETATION_INSTRUCTIONS);
    return Response.json({status:"completed",output:[{content:[{type:"output_text",text:JSON.stringify(data())}]}]});
  },()=>{});
  assert.equal(calls,1);
});

test("actual recording handlers show all clear rows and targeted choices without saving or making real API calls", async () => {
  const app=await voiceAppHarness(false,{browserTranscriptionAvailable:true,interpretationEnabled:true});
  app.api.transcript=source;
  app.api.interpretationResponse={interpretation:data(),usage:null};
  await app.click("start"); await app.click("stop");
  const html=app.node("#voiceBatchReview").innerHTML;
  assert.match(html,/7 measurements ready for review/);
  assert.match(html,/data-total="attic">1776 SF/);
  assert.match(html,/data-total="walls">628 SF/);
  assert.match(html,/Access note:.*not accessible; inaccessible/);
  assert.match(html,/What does 25 refer to/);
  await app.click("confirmVoiceBatch");
  assert.equal(app.saved.length,0);
  assert.equal(app.calls.filter(c=>c==="interpret").length,1);
});

test("access notes remain with the attic in the explicit-confirmation save payload (mock storage only)", async () => {
  const es=[events[6],events[9]];
  const input=`${es[0].sourceText} That's not accessible. It's inaccessible. ${es[1].sourceText}`;
  const app=await voiceAppHarness(false,{browserTranscriptionAvailable:true,interpretationEnabled:true});
  app.api.transcript=input;
  app.api.interpretationResponse={interpretation:{jobNumber:null,events:es},usage:null};
  await app.click("start"); await app.click("stop");
  assert.equal(app.saved.length,0);
  await app.click("confirmVoiceBatch");
  assert.equal(app.saved.length,2);
  const attic=app.saved.find(i=>i.measurement.section==="attic").measurement;
  const garage=app.saved.find(i=>i.measurement.section==="garage ceiling").measurement;
  assert.deepEqual(Array.from(attic.parsed.accessNotes),["not accessible","inaccessible"]);
  assert.match(garage.parsed.materialNotes[0],/Batts.*bats/);
  assert.equal(garage.parsed.accessNotes,undefined);
});
