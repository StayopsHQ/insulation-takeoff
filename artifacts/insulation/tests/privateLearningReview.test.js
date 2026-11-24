import test from "node:test";
import assert from "node:assert/strict";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";
import { applyLearnedCorrections,correctionTypesBetween } from "../src/correctionLearning.js";
import { roofCategoryExample,wallHeightExample,interpretationFrom } from "./fixtures/privateCorrectionExamples.js";

async function recording(example=wallHeightExample(),learning=null) {
  const app=await voiceAppHarness(false,{
    browserTranscriptionAvailable:true,interpretationEnabled:true
  });
  const model=interpretationFrom(example);
  app.api.transcript=example.sourceText;
  app.api.interpretationResponse={
    interpretation:learning?.interpretation || model,
    learning:{available:true,enabled:true,applied:learning?.applied || [],
      suggestions:learning?.suggestions || [],conflicts:learning?.conflicts || []}
  };
  app.examples=[];
  app.api.saveLearnedCorrection=async payload=>{
    app.calls.push("learn-save");
    const existing=app.examples.find(e=>e.actionId===payload.actionId);
    if(existing)return {available:true,saved:true,id:existing.id};
    const example={...structuredClone(payload),id:`private-${app.examples.length+1}`,
      correctionTypes:correctionTypesBetween(payload.beforeJson,payload.correctedJson),
      occurrenceCount:1,enabled:true};
    app.examples.push(example);
    return {available:true,saved:true,id:example.id};
  };
  app.api.listLearnedCorrections=async()=>({available:true,enabled:true,examples:structuredClone(app.examples)});
  app.api.setCorrectionLearningEnabled=async enabled=>({enabled});
  app.api.setLearnedCorrectionEnabled=async(id,enabled)=>{
    const example=app.examples.find(e=>e.id===id);example.enabled=enabled;return{enabled};
  };
  app.api.deleteLearnedCorrection=async id=>{
    app.examples=app.examples.filter(e=>e.id!==id);return{deleted:true};
  };
  await app.click("start");
  await app.click("stop");
  return app;
}

test("actual review edits capture immutable original and before/after input pairs, never measurements or another AI request",async()=>{
  const app=await recording();
  assert.equal(app.read("state.voiceBatch.items[0].result.parsed.squareFeet"),220);
  await app.evaluate(`editBatchItem("measurement-1",{text:"exterior walls 20 bays 2x4 16 oc 8 ft"})`);
  assert.equal(app.examples.length,1);
  assert.equal(app.examples[0].originalJson.fields.height,9);
  assert.equal(app.examples[0].beforeJson.fields.height,9);
  assert.equal(app.examples[0].correctedJson.fields.height,8);
  assert.equal(app.read("state.voiceBatch.items[0].result.parsed.squareFeet"),200);
  await app.evaluate(`editBatchItem("measurement-1",{text:"exterior walls 12 bays 2x6 24 oc 10 ft"})`);
  assert.equal(app.examples.length,2);
  assert.equal(app.examples[1].originalJson.fields.height,9);
  assert.equal(app.examples[1].beforeJson.fields.height,8);
  assert.deepEqual(app.examples[1].correctionTypes,["bay_count","framing","spacing","height"]);
  assert.equal(app.calls.filter(call=>call==="interpret").length,1);
  assert.equal(app.calls.filter(call=>call==="transcribe").length,1);
  assert.equal(app.saved.length,0);
  app.evaluate("renderBatchReview();renderBatchReview()");
  assert.equal(app.examples.length,2,"rerender is not evidence");
  await app.evaluate("confirmVoiceBatch()");
  assert.equal(app.saved.length,1);
  assert.equal(app.saved[0].measurement.parsed.squareFeet,240);
  assert.equal(app.saved[0].measurement.parsed.originalInterpreted,undefined);
  assert.equal(app.saved[0].measurement.parsed.learningCaptures,undefined);
  assert.equal(app.saved[0].measurement.parsed.learnedCorrections,undefined);
});

test("no-op and invalid human edits are not reusable, while the invalid transcript remains in the draft",async()=>{
  const app=await recording();
  const text=app.read("state.voiceBatch.items[0].text");
  await app.evaluate(`editBatchItem("measurement-1",{text:${JSON.stringify(text)}})`);
  assert.equal(app.examples.length,0);
  await app.evaluate(`editBatchItem("measurement-1",{text:"exterior walls 20 bays 2x4 14 oc"})`);
  assert.equal(app.examples.length,0);
  assert.equal(app.read("state.voiceBatch.items[0].result.requiresReview"),true);
  assert.match(app.read("state.voiceBatch.items[0].learningMessage"),/won't be learned until the measurement is valid/);
  assert.match(app.node("#voiceBatchReview").innerHTML,/learned until the measurement is valid/);
  assert.match([...app.storage.values()].join(" "),/14 oc/);
  await app.evaluate("confirmVoiceBatch()");
  assert.equal(app.saved.length,0);
});

test("lost private-save response leaves the edited review intact and retries the same action only when explicitly requested",async()=>{
  const app=await recording();
  const successful=app.api.saveLearnedCorrection;
  let first=true;
  app.api.saveLearnedCorrection=async payload=>{
    const result=await successful(payload);
    if(first){first=false;throw new Error("Network response lost");}
    return result;
  };
  await app.evaluate(`editBatchItem("measurement-1",{text:"exterior walls 20 bays 2x4 16 oc 8 ft"})`);
  assert.equal(app.read("state.voiceBatch.items[0].learningCaptures[0].status"),"failed");
  assert.match(app.node("#voiceBatchReview").innerHTML,/Retry saving private example/);
  const action=app.read("state.voiceBatch.items[0].learningCaptures[0].payload.actionId");
  app.evaluate("renderBatchReview()");
  assert.equal(app.calls.filter(c=>c==="learn-save").length,1);
  await app.evaluate(`retryCorrectionCapture(${JSON.stringify(action)})`);
  assert.equal(app.examples.length,1);
  assert.equal(app.read("state.voiceBatch.items[0].learningCaptures[0].status"),"saved");
  assert.equal(app.saved.length,0);
});

test("learned numeric proposals require acceptance, recalculate through the engine, can be rejected/undone and never self-teach",async()=>{
  const example=wallHeightExample();
  const learned={...example,id:"learned-height",enabled:true,occurrenceCount:20,correctionTypes:["height"]};
  const matched=applyLearnedCorrections(interpretationFrom(example),[learned]);
  const app=await recording(example,matched);
  assert.equal(app.read("state.voiceBatch.items[0].result.parsed.squareFeet"),220);
  assert.match(app.node("#voiceBatchReview").innerHTML,/Original:.*9 ft high/);
  assert.match(app.node("#voiceBatchReview").innerHTML,/Proposed:.*8 ft high/);
  app.evaluate(`dismissLearnedSuggestion("measurement-1")`);
  assert.equal(app.read("!!state.voiceBatch.items[0].learningSuggestion"),false);
  assert.equal(app.read("state.voiceBatch.items[0].result.parsed.squareFeet"),220);
  app.evaluate(`state.voiceBatch.items[0].learningSuggestion=${JSON.stringify(matched.suggestions[0])}`);
  app.evaluate(`applyLearnedSuggestion("measurement-1")`);
  assert.equal(app.read("state.voiceBatch.items[0].result.parsed.squareFeet"),200);
  app.evaluate(`undoLearnedCorrection("measurement-1")`);
  assert.equal(app.read("state.voiceBatch.items[0].result.parsed.squareFeet"),220);
  assert.equal(app.examples.length,0);
  assert.equal(app.saved.length,0);
  assert.equal(app.calls.filter(c=>c==="interpret").length,1);
});

test("automatic source-grounded category changes show before/after, preserve the real original AI snapshot and undo safely",async()=>{
  const example=roofCategoryExample();
  const matched=applyLearnedCorrections(interpretationFrom(example),[{
    ...example,id:"roof-example",enabled:true,occurrenceCount:2,correctionTypes:["category"]
  }]);
  const app=await recording(example,matched);
  assert.equal(app.read("state.voiceBatch.items[0].section"),"flat roof");
  assert.equal(app.read("state.voiceBatch.items[0].originalInterpreted.section"),"garage ceiling");
  assert.match(app.node("#voiceBatchReview").innerHTML,/garage ceiling.*→.*flat roof/);
  app.evaluate(`undoLearnedCorrection("measurement-1")`);
  assert.equal(app.read("state.voiceBatch.items[0].section"),"garage ceiling");
  assert.equal(app.read("state.voiceBatch.items[0].result.requiresReview"),true);
  await app.evaluate(`editBatchItem("measurement-1",{text:"20 by 40"})`);
  assert.equal(app.read("state.voiceBatch.items[0].result.requiresReview"),true,"dimension-only edits cannot unblock an undone unresolved category");
  assert.equal(app.examples.length,0);
  assert.equal(app.saved.length,0);
});

test("private manager supports reload, disable/delete, honest failures, and preserves the active recording review",async()=>{
  const app=await recording();
  await app.evaluate(`editBatchItem("measurement-1",{text:"exterior walls 20 bays 2x4 16 oc 8 ft"})`);
  const transcript=app.read("state.voiceReviewText");
  await app.click("managePrivateCorrections");
  await app.evaluate("loadCorrectionLearning(true)");
  assert.match(app.node("#learnedCorrectionList").innerHTML,/Original interpretation/);
  assert.match(app.node("#learnedCorrectionList").innerHTML,/Before this edit/);
  assert.match(app.node("#learnedCorrectionList").innerHTML,/Your correction/);
  await app.evaluate(`setLearnedCorrectionEnabled("private-1",false)`);
  assert.equal(app.read("state.correctionLearning.examples[0].enabled"),false);
  await app.evaluate("loadCorrectionLearning(true)");
  assert.equal(app.read("state.correctionLearning.examples[0].enabled"),false);
  app.api.deleteLearnedCorrection=async()=>{throw new Error("Offline");};
  await app.evaluate(`deleteLearnedCorrection("private-1")`);
  assert.equal(app.read("state.correctionLearning.examples.length"),1);
  assert.match(app.node("#flash").textContent,/wasn't deleted/);
  app.api.deleteLearnedCorrection=async()=>{app.examples=[];return{deleted:true};};
  await app.evaluate(`deleteLearnedCorrection("private-1")`);
  assert.equal(app.read("state.correctionLearning.examples.length"),0);
  assert.equal(app.read("state.voiceReviewText"),transcript);
  assert.equal(app.read("state.voiceBatch.items[0].result.parsed.squareFeet"),200);
  assert.equal(app.saved.length,0);
});

test("logout and user changes clear private caches; user-scoped restoration never loads another account's paired examples",async()=>{
  const app=await recording();
  await app.evaluate(`editBatchItem("measurement-1",{text:"exterior walls 20 bays 2x4 16 oc 8 ft"})`);
  await app.evaluate("loadCorrectionLearning(true)");
  assert.equal(app.read("state.correctionLearning.examples.length"),1);
  await app.evaluate("logout()");
  assert.equal(app.read("state.voiceBatch"),null);
  assert.equal(app.read("state.correctionLearning.examples.length"),0);
  app.evaluate(`state.user={id:"user-2",displayName:"Other"};state.activeJob={id:"job-1"};restoreVoiceDraft("job-1")`);
  assert.equal(app.read("state.voiceBatch"),null);
  app.evaluate(`state.user={id:"user-1",displayName:"Greg"};restoreVoiceDraft("job-1")`);
  assert.equal(app.read("state.voiceBatch.items[0].originalInterpreted.fields.height"),9);
  assert.equal(app.read("state.voiceBatch.items[0].result.parsed.squareFeet"),200);
  assert.equal(app.examples.length,1);
  assert.equal(app.saved.length,0);
});

test("stale private list responses cannot replace a new user's cache",async()=>{
  const app=await recording();
  let resolve;
  app.api.listLearnedCorrections=()=>new Promise(done=>{resolve=done;});
  const request=app.evaluate("loadCorrectionLearning(true)");
  app.evaluate(`state.user={id:"user-2"};state.correctionLearning={available:null,enabled:true,examples:[],loading:false}`);
  resolve({available:true,enabled:true,examples:[{id:"other-owner-private"}]});
  await request;
  assert.equal(app.read("state.correctionLearning.examples.length"),0);
});

test("explicit ambiguous-correction resolution records a deliberate human edit; ignoring a correction does not teach",async()=>{
  const app=await recording();
  app.evaluate(`state.voiceBatch.issues.push({id:"human-choice",kind:"ambiguous_correction",section:"exterior walls",text:"Actually fix the height",reason:"Choose the wall",candidateIds:["measurement-1"],resolved:false});renderBatchReview()`);
  app.node("#batchTarget-human-choice").value="measurement-1";
  app.node("#batchFinal-human-choice").value="exterior walls 20 bays 2x4 16 oc 8 ft";
  await app.evaluate(`resolveBatchIssue("human-choice")`);
  assert.equal(app.examples.length,1);
  assert.equal(app.examples[0].originalJson.fields.height,9);
  assert.equal(app.examples[0].correctedJson.fields.height,8);
  assert.equal(app.saved.length,0);
  app.evaluate(`state.voiceBatch.issues.push({id:"ignored-choice",text:"No change",resolved:false});`);
  await app.evaluate(`resolveBatchIssue("ignored-choice",true)`);
  assert.equal(app.examples.length,1);
});
