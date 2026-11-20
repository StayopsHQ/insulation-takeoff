import test from "node:test";
import assert from "node:assert/strict";
import { parseTranscript, detectSection } from "../src/parser.js";
import { CATEGORY_VOCABULARY, CATEGORY_ALIAS_GUIDANCE } from "../src/categoryVocabulary.js";
import { findVoiceSectionMentions } from "../src/voiceBoundaries.js";
import { parseVoiceBatch, batchIndividuallyReadyItems, batchReadyItems } from "../src/voiceBatch.js";
import { interpretedVoiceBatch } from "../src/interpretedBatch.js";
import { takeoffTotals } from "../src/calculations.js";
import { renderVoiceBatchReview } from "../src/voiceBatchView.js";
import { INTERPRETATION_INSTRUCTIONS, interpretRecording } from "../worker/interpretation.js";
import { emptyFields } from "./fixtures/interpretationFixture.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";

const event = (id, section, sourceText, fields, targetId = null) => ({
  id, kind: targetId ? "correction" : "measurement", section, area: section, sourceText,
  targetId, fields: { ...emptyFields(), ...fields }, clarification: null
});
const parts = [
  event("attic", "attic", "Roof space 10 by 20 no sprinklers.", { length:10,width:20,sprinklers:false }),
  event("bands", "band joists", "Bands 12, 16 and 20.", { lengths:[12,16,20] }),
  event("garage", "garage ceiling", "10 by 12 for the garage lid.", { length:10,width:12 }),
  event("wall", "exterior walls", "8-foot height, 16 on center, 2 by 6, 20 bays outside walls.", {height:8,spacing:16,framing:"2x6",bays:20}),
  event("fix", "exterior walls", "Actually make that 22 bays.", {bays:22}, "wall"),
  event("basement", "basement exterior", "Bsmt ext walls 10 bays 2x4 16 on center 8 foot.", {bays:10,framing:"2x4",spacing:16,height:8}),
  event("slope", "slopes", "Slanted ceiling 18 by 12 no factor.", {length:18,width:12,slopeFactor:1}),
  event("joists", "band joists", "Joists 8 feet and 10 feet.", {lengths:[8,10]}),
  event("attic2", "attic", "12 by 10 in the attic with sprinklers.", {length:12,width:10,sprinklers:true})
];
const transcript = parts.map(p => p.sourceText).join(" ");
const data = () => ({jobNumber:null,events:structuredClone(parts)});

test("all existing categories have a shared vocabulary with recognized aliases", () => {
  assert.equal(CATEGORY_VOCABULARY.length,12);
  for (const category of CATEGORY_VOCABULARY) {
    assert.ok(CATEGORY_ALIAS_GUIDANCE.includes(category.section));
    for (const alias of category.aliases) assert.equal(detectSection(alias),category.section,alias);
  }
  assert.ok(INTERPRETATION_INSTRUCTIONS.includes(CATEGORY_ALIAS_GUIDANCE));
});

test("band joists, rim, abbreviations, bands and joists recognize grounded length lists", () => {
  for (const alias of ["band joist","band joists","rim joist","rim joists","band joice","BJ","B.J.","bee jay","bands","band","joists","joist"]) {
    for (const lengths of ["12, 16 and 20", "twelve feet, sixteen feet and twenty feet"]) {
      const parsed = parseTranscript(`${alias} ${lengths}`);
      assert.equal(parsed.section,"band joists",`${alias} ${lengths}`);
      assert.deepEqual(parsed.parsed.measurements,[12,16,20]);
      assert.equal(parsed.parsed.squareFeet,240);
    }
  }
  assert.equal(parseTranscript("40 linear feet of bands").parsed.squareFeet,200);
  assert.equal(parseTranscript("12, 16 and 20 for the joists").parsed.squareFeet,240);
  assert.equal(parseTranscript("Joists 12 feet","band joists").parsed.squareFeet,60);
});

test("ordinary, structural and unsupported shorthand never become band-joist quantities", () => {
  for (const text of ["Joists 12", "Joists 16 on center", "Floor joists 12, 16 and 20",
    "Ceiling joists 20 by 30", "Joists are 2 by 10", "We bought 20 rubber bands", "Bands 10 inches wide"]) {
    const parsed = parseTranscript(text,"exterior walls");
    assert.equal(parsed.parsed.squareFeet,undefined,text);
    assert.equal(parsed.requiresReview,true,text);
    assert.match(parsed.message,/mean Band Joists/,text);
  }
  const batch = parseVoiceBatch("Attic 10 by 20. Floor joists 16 on center. Garage lid 10 by 10.");
  assert.equal(batch.items.length,3);
  assert.equal(batch.items[0].result.parsed.area,200);
  assert.equal(batch.items[1].result.section,null);
  assert.equal(batch.items[2].result.parsed.squareFeet,100);
});

test("varied categories and input order retain distinct records, corrections and unchanged deterministic totals", () => {
  const batch = interpretedVoiceBatch(transcript,data());
  assert.equal(batch.issues.length,0);
  assert.equal(batch.items.length,8);
  assert.deepEqual(batch.items.map(i=>i.section),["attic","band joists","garage ceiling","exterior walls","basement exterior","slopes","band joists","attic"]);
  assert.deepEqual(batch.items.map(i=>i.result.parsed.squareFeet??i.result.parsed.area),[200,240,120,220,100,216,90,120]);
  assert.equal(batch.items[3].corrections[0].targetId,"wall");
  assert.equal(batchReadyItems(batch).length,8);
  const totals = takeoffTotals(batch.items.map(i=>i.result));
  assert.equal(totals.wallSF,320);
  assert.equal(totals.atticSF,320);
  assert.equal(totals.sprinklerArea,36);
  assert.equal(totals.blownArea,284);
  assert.equal(totals.exteriorWallSF,220);
  assert.equal(totals.caulkTubes,4.4);
  assert.equal(totals.foamUnits,1.1);
  const reversed = parts.filter(p=>p.kind==="measurement").reverse();
  const reversedBatch = interpretedVoiceBatch(reversed.map(p=>p.sourceText).join(" "),{jobNumber:null,events:reversed});
  assert.equal(reversedBatch.items.length,8);
  assert.equal(reversedBatch.issues.length,0);
  assert.equal(parseTranscript("8 foot height 16 on center 2 by 6 20 bays outside walls").parsed.squareFeet,200);
});

test("GPT cannot turn ambiguous joist spacing into lengths; unrelated interpreted rows stay ready", () => {
  const input = "Roof space 10 by 20. Floor joists 16 on center. Garage lid 10 by 10.";
  const batch = interpretedVoiceBatch(input,{jobNumber:null,events:[
    event("attic","attic","Roof space 10 by 20.",{length:10,width:20}),
    event("ambiguous","band joists","Floor joists 16 on center.",{lengths:[16]}),
    event("garage","garage ceiling","Garage lid 10 by 10.",{length:10,width:10})
  ]});
  assert.deepEqual(batchIndividuallyReadyItems(batch).map(i=>i.id),["attic","garage"]);
  assert.equal(batch.items[1].result.requiresReview,true);
  assert.match(batch.items[1].result.message,/mean Band Joists/);
  assert.equal(batchReadyItems(batch).length,0,"unresolved items are never silently saved");
  const html = renderVoiceBatchReview(batch);
  assert.match(html,/2 measurements ready for review/);
  assert.match(html,/data-total="attic">200 SF/);
  assert.doesNotMatch(html,/80 sq ft/);
});

test("alias boundaries remain scoped and prompt is sent once using the same vocabulary", async () => {
  const mentions = findVoiceSectionMentions("Bands 12 and 16. Roof space 10 by 20. Joists 8 and 10. Garage lid 12 by 10.");
  assert.deepEqual(mentions.map(m=>m.section),["band joists","attic","band joists","garage ceiling"]);
  let calls=0;
  await interpretRecording({transcript,section:null},{OPENAI_API_KEY:"test-only"},async (_url,options)=>{
    calls++;
    assert.ok(JSON.parse(options.body).instructions.includes(CATEGORY_ALIAS_GUIDANCE));
    return Response.json({status:"completed",output:[{content:[{type:"output_text",text:JSON.stringify(data())}]}]});
  },()=>{});
  assert.equal(calls,1);
  const local = parseVoiceBatch("Bands 12, 16 and 20. Roof space 10 by 20 no sprinklers. Joists 8 feet and 10 feet. Garage lid 12 by 10.");
  assert.equal(local.issues.length,0);
  assert.deepEqual(local.items.map(i=>[i.section,i.result.parsed.squareFeet??i.result.parsed.area]),
    [["band joists",240],["attic",200],["band joists",90],["garage ceiling",120]]);
});

test("actual recording review handles aliases and mixed order with one mocked interpretation and no early save", async () => {
  const app = await voiceAppHarness(false,{browserTranscriptionAvailable:true,interpretationEnabled:true});
  app.api.transcript=transcript;
  app.api.interpretationResponse={interpretation:data(),usage:null};
  await app.click("start"); await app.click("stop");
  assert.equal(app.read("state.voiceBatch.items.length"),8);
  assert.match(app.node("#voiceBatchReview").innerHTML,/data-total="attic">320 SF/);
  assert.match(app.node("#voiceBatchReview").innerHTML,/4.4 tubes/);
  assert.equal(app.calls.filter(c=>c==="interpret").length,1);
  assert.equal(app.saved.length,0);
});
