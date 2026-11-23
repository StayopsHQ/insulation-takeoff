import test from "node:test";
import assert from "node:assert/strict";
import { interpretedVoiceBatch } from "../src/interpretedBatch.js";
import { validateShape } from "../src/interpretationContract.js";
import { parseTranscript } from "../src/parser.js";
import { renderVoiceBatchReview } from "../src/voiceBatchView.js";
import { takeoffTotals } from "../src/calculations.js";
import { batchIndividuallyReadyItems, batchReadyItems } from "../src/voiceBatch.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";
import { INLINE_HEIGHT_TRANSCRIPT as transcript, inlineHeightInterpretation } from "./fixtures/inlineHeightTranscript.js";
import { emptyFields } from "./fixtures/interpretationFixture.js";

test("exact inline height dictation keeps 14 OC, applies height only, and preserves unfinished dimensions without assigning wall area", () => {
  const data = inlineHeightInterpretation();
  validateShape(data);
  const batch = interpretedVoiceBatch(transcript, data);
  assert.equal(batch.items.length, 2);
  assert.equal(batch.issues.length, 0);
  const [wall, unfinished] = batch.items;
  assert.deepEqual([wall.fields.bays, wall.fields.framing, wall.fields.spacing, wall.fields.height], [20, "2x6", 14, 8]);
  assert.deepEqual([wall.result.parsed.spacing, wall.result.parsed.height], [14, 8]);
  assert.equal(wall.result.parsed.squareFeet, undefined);
  assert.equal(wall.result.requiresReview, true);
  assert.match(wall.result.message, /Spacing 14.*unsupported/);
  assert.equal(wall.corrections.length, 1);
  assert.equal(wall.corrections[0].targetId, "wall");
  assert.equal(wall.originalText, data.events[0].sourceText);
  assert.equal(unfinished.originalText, "Unfinished area, 20 by 30.");
  assert.equal(unfinished.area, "unfinished area");
  assert.equal(unfinished.result.parsed.squareFeet, undefined);
  assert.equal(unfinished.result.parsed.unclassifiedArea, 600);
  assert.equal(unfinished.section,null);
  assert.deepEqual(batchIndividuallyReadyItems(batch).map(i => i.id), []);
  assert.equal(batchReadyItems(batch).length, 0);
  const totals = takeoffTotals(batch.items.map(i => ({ ...i.result, areaLabel: i.area })));
  assert.equal(totals.totalMeasuredArea, 0);
  assert.equal(totals.exteriorWallSF, 0);
  const html = renderVoiceBatchReview(batch);
  assert.match(html, /Correction applied/);
  assert.match(html, /600 SF/);
  assert.doesNotMatch(html, /Clarify this item|Resolve this correction only|Correction needs your choice/);
  assert.equal(batch.sourceText, transcript);
});

test("short inline height correction can safely recover a missing target, but never cross a named area or explicit wrong target", () => {
  for (const section of [null, "exterior walls"]) {
    const data = inlineHeightInterpretation();
    Object.assign(data.events[1], { targetId: null, section, area: null });
    const batch = interpretedVoiceBatch(transcript, data);
    assert.equal(batch.items[0].fields.height, 8);
    assert.equal(batch.issues.length, 0);
  }
  const data = inlineHeightInterpretation();
  data.events[1].targetId = "wrong";
  const batch = interpretedVoiceBatch(transcript, data);
  assert.equal(batch.items[0].fields.height, 9);
  assert.equal(batch.issues.length, 1);
  assert.equal(batch.issues[0].text, "Actually, it's 8-foot walls.");
  assert.equal(batch.items[1].result.parsed.unclassifiedArea, 600);
});

test("unsupported spacing survives direct parsing and cannot borrow a rectangle or supported multiplier", () => {
  for (const wording of ["14 on center", "14 inches on center", "fourteen-inch centers", "14 OC"]) {
    const wall = parseTranscript(`Exterior walls 20 bays 2 by 6 ${wording} 8-foot walls`);
    assert.equal(wall.parsed.spacing, 14);
    assert.equal(wall.parsed.squareFeet, undefined);
    assert.equal(wall.requiresReview, true);
  }
});

test("a collapsed whole-passage correction is locally separated without another provider call", () => {
  const batch = interpretedVoiceBatch(transcript, { jobNumber: null, events: [{
    id: "collapsed", kind: "correction", section: "exterior walls", area: null,
    sourceText: transcript, targetId: null, fields: emptyFields(), clarification: "Which entry?"
  }] });
  assert.equal(batch.items.length, 2);
  assert.equal(batch.issues.length, 0);
  assert.equal(batch.items[0].result.parsed.height, 8);
  assert.equal(batch.items[0].result.parsed.spacing, 14);
  assert.equal(batch.items[0].result.parsed.squareFeet, undefined);
  assert.equal(batch.items[1].result.parsed.unclassifiedArea, 600);
  assert.equal(batch.items[0].corrections.length, 1);
});

test("actual Record Stop review preserves unfinished category clarification while independently resolving wall spacing", async () => {
  const app = await voiceAppHarness(false, { browserTranscriptionAvailable: true, interpretationEnabled: true });
  app.api.transcript = transcript;
  app.api.interpretationResponse = { interpretation: inlineHeightInterpretation(), usage: null };
  await app.click("start"); await app.click("stop");
  assert.equal(app.read("state.voiceBatch.items.length"), 2);
  assert.equal(app.read("state.pendingVoiceCorrection"), null);
  assert.match(app.node("#voiceBatchReview").innerHTML, /Spacing 14.*unsupported/);
  assert.match(app.node("#voiceBatchReview").innerHTML, /600 SF/);
  assert.doesNotMatch(app.node("#voiceBatchReview").innerHTML, /Correction needs your choice/);
  await app.click("confirmVoiceBatch");
  assert.equal(app.saved.length, 0);
  app.evaluate('editBatchItem("wall", {text:"exterior walls 20 bays 2x6 16 oc 8 ft"})');
  assert.match(app.node("#voiceBatchReview").innerHTML, /4 tubes/);
  assert.match(app.node("#voiceBatchReview").innerHTML, /1 units/);
  assert.equal(app.calls.filter(c => c === "interpret").length, 1);
  assert.equal(app.saved.length, 0);
  assert.equal(app.read("state.voiceBatch.items[1].result.parsed.unclassifiedArea"), 600);
  await app.click("confirmVoiceBatch");
  assert.equal(app.saved.length,0,"unfinished surface still requires explicit classification");
});
