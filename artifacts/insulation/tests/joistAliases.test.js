import test from "node:test";
import assert from "node:assert/strict";
import { parseTranscript, detectSection } from "../src/parser.js";
import { CATEGORY_ALIAS_GUIDANCE } from "../src/categoryVocabulary.js";
import { interpretedVoiceBatch } from "../src/interpretedBatch.js";
import { batchIndividuallyReadyItems } from "../src/voiceBatch.js";
import { takeoffTotals } from "../src/calculations.js";
import { emptyFields } from "./fixtures/interpretationFixture.js";
import { INTERPRETATION_INSTRUCTIONS, interpretRecording } from "../worker/interpretation.js";

const event = (id,section,sourceText,fields) => ({
  id,kind:"measurement",section,area:section,sourceText,targetId:null,
  fields:{...emptyFields(),...fields},clarification:null
});

test("17 joists and 17 joisen identify Band Joists in reliable context but never convert a count into length", () => {
  for (const text of ["17 joists","17 joisen","around the perimeter, the rim joists, 25 of them"]) {
    const result=parseTranscript(text,"band joists");
    assert.equal(result.section,"band joists",text);
    assert.equal(result.requiresReview,true,text);
    assert.match(result.message,/piece count or a length/,text);
    assert.equal(result.parsed.squareFeet,undefined,text);
  }
  assert.equal(detectSection("17 joisen"),"band joists");
  assert.equal(detectSection("around the perimeter, 17 joists"),"band joists");
});

test("ordinary joists without sufficient context ask a local category question", () => {
  for (const text of ["17 joists","17 floor joists","floor joisen 16 on center","joists for ceiling framing 20 by 30"]) {
    const result=parseTranscript(text);
    assert.equal(result.section,null,text);
    assert.equal(result.requiresReview,true,text);
    assert.match(result.message,/mean Band Joists/,text);
    assert.equal(result.parsed.squareFeet,undefined,text);
  }
});

test("joisen accepts established length lists and units without changing the band-joist formula", () => {
  for (const text of ["joisen 12 feet, 16 feet and 20 feet","joisen twelve, sixteen and twenty","around the perimeter, joists 12 and 16 and 20"]) {
    const result=parseTranscript(text);
    assert.equal(result.section,"band joists",text);
    assert.deepEqual(result.parsed.measurements,[12,16,20],text);
    assert.equal(result.parsed.squareFeet,240,text);
  }
  assert.equal(parseTranscript("17 feet joists","band joists").parsed.squareFeet,85);
});

test("dimensions can retain a reliable band category but never invent perimeter or use rectangular dimensions as separate lengths", () => {
  for (const text of ["joisen 20 by 30","joists 20 by 30","20 by 30 joisen"]) {
    const result=parseTranscript(text,"band joists");
    assert.equal(result.section,"band joists",text);
    assert.equal(result.parsed.squareFeet,undefined,text);
    assert.match(result.message,/lengths or building dimensions/,text);
  }
  const text="joisen 20 by 30";
  const batch=interpretedVoiceBatch(text,{jobNumber:null,events:[event("band","band joists",text,{lengths:[20,30]})]});
  assert.equal(batch.items[0].result.requiresReview,true);
  assert.equal(batch.items[0].result.parsed.squareFeet,undefined);
});

test("count aliases stay on their own review rows while clear unrelated measurements still calculate", () => {
  const es=[
    event("band","band joists","Band joists 12 feet and 16 feet.",{lengths:[12,16]}),
    event("count","band joists","17 joists.",{quantity:17}),
    event("pronunciation","band joists","17 joisen.",{quantity:17}),
    event("rim","band joists","Around the perimeter, the rim joists, 25 of them.",{quantity:25}),
    event("attic","attic","Attic 10 by 20 no sprinklers.",{length:10,width:20,sprinklers:false}),
    event("wall","exterior walls","Exterior walls 20 bays 2 by 4 9 foot 16 on center.",{bays:20,framing:"2x4",height:9,spacing:16})
  ];
  const transcript=es.map(e=>e.sourceText).join(" ");
  const batch=interpretedVoiceBatch(transcript,{jobNumber:null,events:es});
  assert.equal(batch.items.length,6);
  assert.equal(batch.issues.length,0);
  for(const id of ["count","pronunciation","rim"]) {
    const item=batch.items.find(i=>i.id===id);
    assert.equal(item.section,"band joists");
    assert.match(item.result.message,/piece count or a length/);
    assert.equal(item.result.parsed.squareFeet,undefined);
    assert.deepEqual(item.fields.lengths,[]);
  }
  assert.deepEqual(batchIndividuallyReadyItems(batch).map(i=>i.id),["band","attic","wall"]);
  const totals=takeoffTotals(batch.items.map(i=>i.result));
  assert.equal(totals.atticSF,200);
  assert.equal(totals.wallSF,220);
  assert.equal(totals.caulkTubes,4.4);
  assert.equal(totals.foamUnits,1.1);
  assert.equal(totals.totalMeasuredArea,560);
});

test("the existing single mocked GPT request contains joisen, count/perimeter examples and category ambiguity guidance", async () => {
  assert.ok(CATEGORY_ALIAS_GUIDANCE.includes("joisen"));
  let calls=0;
  await interpretRecording({transcript:"17 joisen",section:"band joists"},{OPENAI_API_KEY:"mock-only"},async (_url,options)=>{
    calls++;
    const prompt=JSON.parse(options.body).instructions;
    assert.equal(prompt,INTERPRETATION_INSTRUCTIONS);
    for(const phrase of ["17 joisen","17 joists","Around the perimeter, the rim joists, 25 of them","Do you mean Band Joists?"]) assert.ok(prompt.includes(phrase));
    return Response.json({status:"completed",output:[{content:[{type:"output_text",text:JSON.stringify({jobNumber:null,events:[event("band","band joists","17 joisen",{quantity:17})]})}]}]});
  },()=>{});
  assert.equal(calls,1);
});
