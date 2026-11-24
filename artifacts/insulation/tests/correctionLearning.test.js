import test from "node:test";
import assert from "node:assert/strict";
import {
  applyLearnedCorrections,batchItemSnapshot,correctionSnapshot,correctionTypesBetween,makeCorrectionExample
} from "../src/correctionLearning.js";
import { interpretedVoiceBatch } from "../src/interpretedBatch.js";
import { parseTranscript } from "../src/parser.js";
import { roofCategoryExample,wallHeightExample,interpretationFrom } from "./fixtures/privateCorrectionExamples.js";

const enabledExample = (example,extra={}) => ({...example,id:"private-example",enabled:true,
  occurrenceCount:2,correctionTypes:correctionTypesBetween(example.beforeJson,example.correctedJson),...extra});

test("immutable original input snapshots do not alias arrays or contain calculation outputs",()=>{
  const fields={lengths:[12,16,20],squareFeet:999,caulkTubes:50};
  const snapshot=correctionSnapshot({section:"band joists",fields});
  fields.lengths.push(30);
  assert.deepEqual(snapshot.fields.lengths,[12,16,20]);
  assert.equal(snapshot.fields.squareFeet,undefined);
  assert.equal(snapshot.fields.caulkTubes,undefined);
});

test("typed differences include category-only, counts, framing, spacing, height, dimensions and no-op detection",()=>{
  const original=wallHeightExample();
  assert.deepEqual(correctionTypesBetween(original.beforeJson,original.correctedJson),["height"]);
  const category=roofCategoryExample();
  assert.deepEqual(correctionTypesBetween(category.beforeJson,category.correctedJson),["category"]);
  const edited={...original.correctedJson,fields:{...original.correctedJson.fields,bays:12,framing:"2x6",spacing:24}};
  assert.deepEqual(correctionTypesBetween(original.beforeJson,edited),["bay_count","framing","spacing","height"]);
  const dimensions={...category.correctedJson,fields:{...category.correctedJson.fields,width:40}};
  assert.deepEqual(correctionTypesBetween(category.correctedJson,dimensions),["dimension"]);
  assert.deepEqual(correctionTypesBetween(original.beforeJson,original.beforeJson),[]);
});

test("capture keeps the original AI interpretation across later human edits and rejects invalid/no-op examples",()=>{
  const example=wallHeightExample();
  const batch=interpretedVoiceBatch(example.sourceText,interpretationFrom(example));
  const item=batch.items[0];
  const before=batchItemSnapshot(item);
  item.text="exterior walls 20 bays 2x4 16 oc 8 ft";
  item.result=parseTranscript(item.text,item.section);
  const corrected=batchItemSnapshot(item);
  const payload=makeCorrectionExample(item,before,corrected,"human-edit-action-0001");
  assert.equal(payload.originalJson.fields.height,9);
  assert.equal(payload.beforeJson.fields.height,9);
  assert.equal(payload.correctedJson.fields.height,8);
  assert.deepEqual(payload.correctionTypes,["height"]);
  item.text="exterior walls 20 bays 2x4 16 oc 10 ft";
  item.result=parseTranscript(item.text,item.section);
  const next=makeCorrectionExample(item,corrected,batchItemSnapshot(item),"human-edit-action-0002");
  assert.equal(next.originalJson.fields.height,9);
  assert.equal(next.beforeJson.fields.height,8);
  assert.equal(next.correctedJson.fields.height,10);
  assert.equal(makeCorrectionExample(item,corrected,corrected,"human-edit-action-0003"),null);
  item.result.status="needs_review";
  assert.equal(makeCorrectionExample(item,corrected,batchItemSnapshot(item),"human-edit-action-0004"),null);
});

test("rectangle and slope snapshots retain real inputs instead of stale model fields or calculated areas",()=>{
  const item={section:"slopes",area:"roof",text:"slopes 22 by 14 with a 1.25 factor",
    fields:{bays:99,height:9},result:parseTranscript("slopes 22 by 14 with a 1.25 factor")};
  const snapshot=batchItemSnapshot(item);
  assert.deepEqual([snapshot.fields.length,snapshot.fields.width,snapshot.fields.slopeFactor],[22,14,1.25]);
  assert.equal(snapshot.fields.bays,null);
  assert.equal(snapshot.fields.height,null);
  assert.equal(snapshot.fields.squareFeet,undefined);
});

test("repeated source-grounded category mistakes are fixed while new dimensions are retained and engine alone calculates",()=>{
  const example=roofCategoryExample();
  const fresh=interpretationFrom(example);
  fresh.events[0].sourceText="Flat roof 25 by 40.";
  fresh.events[0].fields.length=25;fresh.events[0].fields.width=40;
  const matched=applyLearnedCorrections(fresh,[enabledExample(example)]);
  assert.equal(matched.applied.length,1);
  assert.equal(matched.interpretation.events[0].section,"flat roof");
  assert.deepEqual([matched.interpretation.events[0].fields.length,matched.interpretation.events[0].fields.width],[25,40]);
  assert.equal(matched.interpretation.events[0].fields.squareFeet,undefined);
  const batch=interpretedVoiceBatch(fresh.events[0].sourceText,matched.interpretation);
  assert.equal(batch.items[0].result.parsed.squareFeet,1000);
  assert.equal(fresh.events[0].section,"garage ceiling","input object is not mutated");
});

test("numeric mistakes never become automatic rules, including supported spacing edits",()=>{
  for (const field of ["height","bays","spacing"]) {
    const example=wallHeightExample();
    if(field!=="height") {
      example.correctedJson=structuredClone(example.beforeJson);
      example.correctedJson.fields[field]=field==="spacing"?24:23;
    }
    const matched=applyLearnedCorrections(interpretationFrom(example),[enabledExample(example,{occurrenceCount:100})]);
    assert.equal(matched.applied.length,0);
    assert.equal(matched.suggestions.length,1);
    assert.deepEqual(matched.interpretation.events[0].fields,example.originalJson.fields);
  }
});

test("explicit new values, other floors, disabled rules and incomplete groups do not reuse unrelated examples",()=>{
  const example=wallHeightExample();
  for(const change of [
    data=>{data.events[0].sourceText="Exterior walls 20 bays 2x4 16 on center 10 foot.";data.events[0].fields.height=10;},
    data=>{data.events[0].area="first floor walls";},
    data=>{data.events[0].fields.height=null;}
  ]) {
    const data=interpretationFrom(example);change(data);
    const matched=applyLearnedCorrections(data,[enabledExample(example)]);
    assert.equal(matched.applied.length,0);assert.equal(matched.suggestions.length,0);
  }
  assert.equal(applyLearnedCorrections(interpretationFrom(example),[enabledExample(example,{enabled:false})]).suggestions.length,0);
  assert.equal(applyLearnedCorrections(interpretationFrom(example),[enabledExample(example)],false).suggestions.length,0);
});

test("conflicting examples produce an item-local conflict without changing or dropping clear entries",()=>{
  const first=roofCategoryExample(),second=structuredClone(first);
  second.correctedJson.section="cathedral ceiling";
  const data=interpretationFrom(first);
  data.events.push({...data.events[0],id:"another",sourceText:"Attic 10 by 12",section:"attic",fields:{...data.events[0].fields,length:10,width:12}});
  const matched=applyLearnedCorrections(data,[enabledExample(first),enabledExample(second,{id:"another-example"})]);
  assert.equal(matched.conflicts.length,1);
  assert.equal(matched.applied.length,0);
  assert.equal(matched.interpretation.events.length,2);
  assert.deepEqual(matched.interpretation.events,data.events);
});

test("category proposals cannot overrule another explicit category or an explicit spoken correction",()=>{
  const example=roofCategoryExample();
  const ungrounded={...structuredClone(example),sourceText:"Garage ceiling 20 by 30."};
  assert.equal(applyLearnedCorrections(interpretationFrom(ungrounded),[enabledExample(ungrounded)]).applied.length,0);
  const data=interpretationFrom(example);
  data.events.push({...data.events[0],id:"spoken-fix",kind:"correction",targetId:"measurement-1",sourceText:"Actually garage ceiling."});
  const matched=applyLearnedCorrections(data,[enabledExample(example)]);
  assert.equal(matched.applied.length,0);
  assert.equal(matched.suggestions.length,0);
  assert.equal(matched.interpretation.events[0].section,"garage ceiling");
});

test("a human reversal conflicts safely with an earlier value rule instead of applying the old correction",()=>{
  const first=wallHeightExample();
  const reversal={...structuredClone(first),beforeJson:structuredClone(first.correctedJson),correctedJson:structuredClone(first.originalJson)};
  const matched=applyLearnedCorrections(interpretationFrom(first),[enabledExample(first),enabledExample(reversal,{id:"reversal"})]);
  assert.equal(matched.applied.length,0);
  assert.equal(matched.suggestions.length,0);
  assert.equal(matched.conflicts.length,1);
  assert.equal(matched.interpretation.events[0].fields.height,9);
});
