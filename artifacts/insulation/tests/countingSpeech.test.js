import test from "node:test";
import assert from "node:assert/strict";
import { interpretedVoiceBatch } from "../src/interpretedBatch.js";
import { emptyFields } from "./fixtures/interpretationFixture.js";
import { gregSecondInterpretation, GREG_SECOND_TRANSCRIPT } from "./fixtures/gregSecondSample.js";
import { incidentalCountingSpans, maskCountingSpeech } from "../src/countingSpeech.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";

test("the corrected second-floor sample ignores incidental counting, not the actual unclear measurement", () => {
  const b=interpretedVoiceBatch(GREG_SECOND_TRANSCRIPT,gregSecondInterpretation());
  assert.equal(b.items.some(i=>i.id==="another"),false);
  assert.equal(b.ignoredCounting.length,2);
  assert.equal(b.issues.length,1);
  assert.match(b.issues[0].text,/12, 2 by four, 8 foot/);
  assert.equal(b.items.filter(i=>i.result.parsed.squareFeet!=null).length,2);
});

test("counting cannot become a measurement, a correction or a blocker even if the provider returns one", () => {
  for(const kind of ["measurement","correction","clarification"]) {
    const data=gregSecondInterpretation();
    const e=data.events.find(e=>e.id==="another");
    Object.assign(e,{kind,targetId:kind==="correction"?"restart":null});
    const b=interpretedVoiceBatch(GREG_SECOND_TRANSCRIPT,data);
    assert.equal(b.items.some(i=>i.id==="another"),false,kind);
    assert.equal(b.issues.length,1,kind);
  }
});

test("omitted incidental counting does not trigger the unassigned-numeric-speech guard", () => {
  const data=gregSecondInterpretation();
  data.events=data.events.filter(e=>!["counting","another"].includes(e.id));
  const b=interpretedVoiceBatch(GREG_SECOND_TRANSCRIPT,data);
  assert.equal(b.issues.length,1);
  assert.doesNotMatch(b.issues[0].reason,/numeric speech/);
});

test("walking counts are masked but explicit measurement totals and joist length lists are retained", () => {
  const input="Second floor. One, two, three, four. Another 7 of them. Exterior walls 23 bays, 16 on center. Band joists 1, 2, 3 feet.";
  const masked=maskCountingSpeech(input);
  assert.equal(incidentalCountingSpans(input).length,2);
  assert.doesNotMatch(masked,/Another 7/);
  assert.match(masked,/23 bays, 16 on center/);
  assert.match(masked,/Band joists 1, 2, 3 feet/);
  for (const label of ["Bands","Band joists","Banjoists","Joisen"]) {
    const lengths=`${label} 1, 2, 3.`;
    assert.equal(maskCountingSpeech(lengths),lengths,"length lists are not walking counts");
  }
});

test("a clear seven-bay measurement is never removed merely because there was earlier counting", () => {
  const sourceText="Exterior walls 7 bays, 2 by four, 8 foot, 24 on center.";
  const transcript=`One, two, three, four. ${sourceText}`;
  const b=interpretedVoiceBatch(transcript,{jobNumber:null,events:[{
    id:"actual",kind:"measurement",section:"exterior walls",area:"exterior walls",sourceText,
    fields:{...emptyFields(),bays:7,framing:"2x4",height:8,spacing:24},targetId:null,clarification:null
  }]});
  assert.equal(b.items.length,1);
  assert.equal(b.items[0].result.parsed.squareFeet,112);
  assert.equal(b.issues.length,0);
});

test("Record/Stop review no longer adds an extra seven-bay card from this sample (mock provider)", async () => {
  const app=await voiceAppHarness(false,{browserTranscriptionAvailable:true,interpretationEnabled:true});
  app.api.transcript=GREG_SECOND_TRANSCRIPT;
  app.api.interpretationResponse={interpretation:gregSecondInterpretation(),usage:null};
  await app.click("start");await app.click("stop");
  assert.equal(app.read("state.voiceBatch.items.length"),5);
  assert.equal(app.read("state.voiceBatch.items.some(i=>i.id==='another')"),false);
  assert.match(app.node("#voiceBatchReview").innerHTML,/2 measurements ready for review/);
  await app.click("confirmVoiceBatch");
  assert.equal(app.saved.length,0);
  assert.equal(app.calls.filter(c=>c==="interpret").length,1);
});
