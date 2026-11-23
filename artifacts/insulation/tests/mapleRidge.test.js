import test from "node:test";
import assert from "node:assert/strict";
import { interpretedVoiceBatch } from "../src/interpretedBatch.js";
import { batchIndividuallyReadyItems, batchReadyItems } from "../src/voiceBatch.js";
import { takeoffTotals } from "../src/calculations.js";
import { detectSection, parseTranscript, normalizeNumbers } from "../src/parser.js";
import { contextualCategoryMentions, explicitCategoryMentions } from "../src/categoryVocabulary.js";
import { correctedBaySource } from "../src/countingSpeech.js";
import { renderVoiceBatchReview } from "../src/voiceBatchView.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";
import { interpretRecording } from "../worker/interpretation.js";
import { MAPLE_RIDGE_TRANSCRIPT as transcript, mapleRidgeInterpretation } from "./fixtures/mapleRidgeTakeThree.js";

const run=()=>interpretedVoiceBatch(transcript,mapleRidgeInterpretation());
const byId=b=>Object.fromEntries(b.items.map(i=>[i.id,i]));

test("Maple Ridge preserves ordered groups and forward spacing changes while only the tentative final count needs review",()=>{
  const b=run(), rows=byId(b);
  assert.equal(b.items.length,14);
  assert.equal(b.issues.length,0);
  assert.deepEqual(b.items.map(i=>i.id),mapleRidgeInterpretation().events.map(e=>e.id));
  assert.match(rows.second23.result.message,/Is 23 a bay count/);
  assert.equal(rows.second23.fields.spacing,16);
  assert.equal(rows.second23.result.parsed.squareFeet,undefined);
  for(const [id,sf,spacing,height] of [["second22",352,24,8],["second14",140,16,8],
    ["missed",60,16,8],["first21",231,16,9],["first10",180,24,9],["first6",66,16,9]]) {
    assert.equal(rows[id].result.parsed.squareFeet,sf,id);
    assert.equal(rows[id].fields.spacing,spacing,id);
    assert.equal(rows[id].fields.height,height,id);
  }
  assert.equal(rows.second22.inheritedInputs.framing.fromId,"second23");
  assert.equal(rows.first10.inheritedInputs.height.fromId,"first21");
  assert.equal(rows.first10.fields.bays,10);
  assert.equal(rows.first10.fields.length,null);
  assert.equal(rows.first10.fields.width,null);
  assert.equal(rows.missed.inheritedInputs.height.fromId,"second14","explicit floor return restores that floor's height");
});

test("same-floor wording without a named return cannot borrow wall settings across an intervening attic",()=>{
  for(const prefix of ["I didn't see that I had this wall.","Back to 1st floor exterior walls."]) {
    const data=mapleRidgeInterpretation();
    const event=data.events.find(e=>e.id==="missed");
    const original=event.sourceText;
    event.sourceText=`${prefix} Same floor, same height, 16 on center, 6 bays.`;
    const b=interpretedVoiceBatch(transcript.replace(original,event.sourceText),data);
    assert.equal(byId(b).missed.result.parsed.squareFeet,undefined,prefix);
  }
});
test("missing basement height is never borrowed across floors, but explicit same-basement framing remains available",()=>{
  const rows=byId(run());
  for(const id of ["base30","base4"]) {
    assert.equal(rows[id].fields.height,null);
    assert.equal(rows[id].result.parsed.squareFeet,undefined,id);
    assert.equal(rows[id].result.status,"needs_review",id);
  }
  assert.equal(rows.base4.inheritedInputs.framing.fromId,"base30");
  assert.deepEqual([rows.base30.fields.bays,rows.base4.fields.bays],[30,4]);
});

test("all blown and inaccessible attic rectangles stay separate, with no invented batt material or wall/caulk area",()=>{
  const b=run(),rows=byId(b);
  for(const [id,area] of [["attic",800],["attic4",32],["attic20",120]]) {
    assert.equal(rows[id].result.parsed.area,area,id);
    assert.equal(rows[id].fields.material,null,id);
    assert.equal(rows[id].materialNotes,undefined,id);
  }
  assert.deepEqual(rows.attic4.accessNotes,["inaccessible"]);
  assert.deepEqual(rows.attic20.accessNotes,["inaccessible"]);
  const t=takeoffTotals(b.items.map(i=>i.result));
  assert.deepEqual([t.atticSF,t.blownArea,t.sprinklerArea],[952,952,0]);
  assert.deepEqual([t.wallSF,t.exteriorWallSF,t.caulkTubes,t.foamUnits],[1029,1029,20.58,5.145]);
  assert.equal(t.totalMeasuredArea,1981,"only ready confirmed-input areas, no tentative 23 or count-only rows");
});

test("joystins and ribbons identify the likely band category, not a length; general ribbons remain ambiguous",()=>{
  const text=mapleRidgeInterpretation().events.find(e=>e.id==="joists").sourceText;
  assert.equal(detectSection(text),"band joists");
  assert.equal(parseTranscript(text).parsed.squareFeet,undefined,"the existing parser also keeps counts out of length arithmetic");
  const rows=byId(run());
  assert.equal(rows.joists.fields.quantity,31);
  assert.equal(rows.joists.fields.lengths.length,0);
  assert.equal(rows.joists.result.parsed.squareFeet,undefined);
  assert.match(rows.joists.result.message,/piece count.*length/);
  const unclear="Ribbons over here.";
  assert.ok(contextualCategoryMentions(unclear,explicitCategoryMentions(unclear)).some(m=>m.ambiguousCategory));
});

test("unfinished final count is retained as a quantity needing dimensions, not invented square footage",()=>{
  const row=byId(run()).unfinished;
  assert.equal(row.fields.quantity,7);
  assert.equal(row.section,null);
  assert.equal(row.fields.length,null);
  assert.equal(row.result.parsed.squareFeet,undefined);
  assert.match(row.result.message,/count 7.*dimensions/);
  assert.equal(batchIndividuallyReadyItems(run()).length,9);
  assert.equal(batchReadyItems(run()).length,0);
});

test("10 by eight corrected to ten bays discards the abandoned rectangle, not the original transcript",()=>{
  for(const word of ["days","bays"]) {
    const text=`10 by eight. or 10 ${word}. 10 ${word}, my bad`;
    assert.equal(correctedBaySource(text),"10 bays");
  }
  const rows=byId(run());
  assert.match(rows.first10.originalText,/10 by eight/);
  assert.equal(rows.first10.result.parsed.squareFeet,180);
  const data=mapleRidgeInterpretation();
  Object.assign(data.events.find(e=>e.id==="first10").fields,{bays:null,length:10,width:8,height:8});
  const fixed=byId(interpretedVoiceBatch(transcript,data)).first10;
  assert.equal(fixed.fields.bays,10);
  assert.equal(fixed.fields.length,null);
  assert.equal(fixed.fields.height,9,"the abandoned eight cannot replace explicitly retained height");
  assert.equal(fixed.result.parsed.squareFeet,180);
  const baysData=mapleRidgeInterpretation();
  baysData.events.find(e=>e.id==="first10").sourceText=rows.first10.originalText.replaceAll("days","bays");
  const baysTranscript=transcript.replaceAll("10 days","10 bays");
  assert.equal(byId(interpretedVoiceBatch(baysTranscript,baysData)).first10.result.parsed.squareFeet,180);
});

test("explicit final count after walking can complete the wall, while ambiguous bare 23 still needs review",()=>{
  const data=mapleRidgeInterpretation();
  const original=data.events[0].sourceText;
  data.events[0].sourceText=original.replace("five. 23.","five. My count is 23.");
  const b=interpretedVoiceBatch(transcript.replace(original,data.events[0].sourceText),data);
  assert.equal(b.items[0].result.parsed.squareFeet,230);
  assert.equal(takeoffTotals(b.items.map(i=>i.result)).wallSF,1259);
  assert.equal(batchIndividuallyReadyItems(b).length,10);
  assert.equal(normalizeNumbers("two by fours, two by sixes"),"2 x 4, 2 x 6");
});

test("inaccessible ceilings without reliable attic context remain a local category choice, not inferred attics or batts",()=>{
  const data=mapleRidgeInterpretation();
  const garage={...data.events[4],id:"garage",section:"garage ceiling",area:"garage ceiling",
    sourceText:"Garage ceiling, inaccessible, 4 by 8."};
  const unknown={...data.events[5],id:"unknown",section:null,area:"ceiling",
    sourceText:"Another inaccessible ceiling that's 20 by six."};
  const b=interpretedVoiceBatch(`${garage.sourceText} ${unknown.sourceText}`,{jobNumber:null,events:[garage,unknown]});
  assert.equal(b.items[0].section,"garage ceiling");
  assert.equal(b.items[0].result.parsed.squareFeet,32);
  assert.equal(b.items[1].section,null);
  assert.equal(b.items[1].result.parsed.squareFeet,undefined);
  assert.deepEqual(b.items[1].accessNotes,["inaccessible"]);
  assert.equal(b.items[1].materialNotes,undefined);
  const t=takeoffTotals(b.items.map(i=>i.result));
  assert.deepEqual([t.wallSF,t.atticSF,t.exteriorWallSF,t.caulkTubes],[0,0,0,0]);
});

test("the one mocked interpretation request receives the new vocabulary and safe counting instructions",async()=>{
  let calls=0;
  await interpretRecording({transcript,section:null},{OPENAI_API_KEY:"test-only"},async(_url,opts)=>{
    calls++;
    const prompt=JSON.parse(opts.body).instructions;
    for(const text of ["Maple Ridge","joystins and ribbons","all can be blown","My count is seven","incidental counting","same floor, same height",
      "slot two, Maple Ridge, take three","16. I mean, sorry, 24 on center, 8 foot, 22","Back to 16 on center, same floor. 14"])
      assert.ok(prompt.includes(text),text);
    return Response.json({status:"completed",output:[{content:[{type:"output_text",text:JSON.stringify(mapleRidgeInterpretation())}]}]});
  },()=>{});
  assert.equal(calls,1);
});

test("real Record/Stop handlers show one review with independent valid rows and no save of unresolved inputs (mock provider/storage)",async()=>{
  const app=await voiceAppHarness(false,{browserTranscriptionAvailable:true,interpretationEnabled:true});
  app.api.transcript=transcript;
  app.api.interpretationResponse={interpretation:mapleRidgeInterpretation(),usage:null};
  await app.click("start");await app.click("stop");
  const html=app.node("#voiceBatchReview").innerHTML;
  assert.match(html,/9 measurements ready for review/);
  assert.match(html,/data-total="walls">1029 SF/);
  assert.match(html,/data-total="attic">952 SF/);
  assert.match(html,/Access note:.*inaccessible/);
  assert.match(html,/count 7.*dimensions/);
  assert.equal(app.calls.filter(c=>c==="interpret").length,1);
  assert.equal(app.saved.length,0);
  await app.click("confirmVoiceBatch");
  assert.equal(app.saved.length,0);
  assert.match(renderVoiceBatchReview(run()),/Is 23 a bay count/);
});
