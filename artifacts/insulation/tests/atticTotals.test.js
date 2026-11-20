import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { takeoffTotals } from "../src/calculations.js";
import { renderTakeoffTotals } from "../src/takeoffTotalsView.js";
import { parseVoiceBatch, recalculateBatchItem } from "../src/voiceBatch.js";
import { renderVoiceBatchReview } from "../src/voiceBatchView.js";
import { prepareOriginalFormRows, createCompletedTakeoffPdf } from "../src/takeoffPdf.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";
import { threeAtticEntries, THREE_ATTICS_TRANSCRIPT } from "./fixtures/threeAttics.js";

test("three separate attics roll up separately from walls, caulk and foam without double counting allocations", () => {
  const entries = threeAtticEntries();
  const attics = entries.filter(e => e.section === "attic");
  assert.deepEqual(attics.map(e => [e.parsed.area, e.parsed.sprinklerInsulation, e.parsed.blownInsulation]), [
    [1344, 403.2, 940.8], [432, 0, 432], [200, 60, 140]
  ]);
  assert.deepEqual(takeoffTotals(entries), {
    wallSF:880, atticSF:1976, totalMeasuredArea:3412, bafflesLF:60,
    exteriorWallSF:640, caulkTubes:12.8, foamUnits:3.2, sprinklerArea:463.2, blownArea:1512.8
  });
  const noAttics = takeoffTotals(entries.filter(e => e.section !== "attic"));
  assert.equal(noAttics.wallSF, 880);
  assert.equal(noAttics.caulkTubes, 12.8);
  assert.equal(noAttics.foamUnits, 3.2);
  assert.equal(noAttics.atticSF, 0);
  assert.equal(takeoffTotals(attics).wallSF, 0);
  const html = renderTakeoffTotals(entries);
  for (const [key, value] of [["walls","880 SF"],["attic","1976 SF"],["attic-sprinkler","463.2 SF"],["attic-blown","1512.8 SF"]]) {
    assert.ok(html.includes(`data-total="${key}">${value}</dd>`));
  }
  assert.match(html, /All measured areas \(not wall total\)/);
});

test("continuous dictation retains three attic measurements and review edits update only relevant categories", () => {
  const batch = parseVoiceBatch(THREE_ATTICS_TRANSCRIPT);
  assert.equal(batch.items.filter(i => i.section === "attic").length, 3);
  const html = renderVoiceBatchReview(batch);
  assert.match(html, /data-total="walls">880 SF/);
  assert.match(html, /data-total="attic">1976 SF/);
  const attic = batch.items.find(i => i.section === "attic");
  attic.text = "Attic 20 by 10 no sprinklers";
  recalculateBatchItem(attic);
  const totals = takeoffTotals(batch.items.map(i => i.result));
  assert.equal(totals.atticSF, 832);
  assert.equal(totals.wallSF, 880);
  assert.equal(totals.caulkTubes, 12.8);
  assert.equal(totals.sprinklerArea, 60);
  assert.equal(totals.blownArea, 772);
});

test("original PDF retains two pages and original streams, separates material rows and displays category totals", async () => {
  const entries = threeAtticEntries();
  const rows = prepareOriginalFormRows(entries);
  assert.equal(rows.find(r => r.row.id === "blown-r38").quantity, 1512.8);
  assert.equal(rows.find(r => r.row.id === "other-sprinkler-prep").quantity, 463.2);
  assert.equal(rows.find(r => r.row.id === "ext-r13-15-2x8-fb").quantity, 280);
  assert.equal(rows.find(r => r.row.id === "ext-r19-23k").quantity, 360);
  assert.equal(rows.find(r => r.row.id === "other-caulk").quantity, 12.8);
  const template = new Uint8Array(await readFile(new URL("../public/takeoff-form.pdf", import.meta.url)));
  const output = await createCompletedTakeoffPdf(template, { entries });
  const doc = await PDFDocument.load(output);
  assert.equal(doc.getPageCount(), 2);
  const original = await PDFDocument.load(template);
  for (const [ref, obj] of original.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      assert.deepEqual(doc.context.lookup(ref).contents, obj.contents);
    }
  }
  const overlay = doc.context.enumerateIndirectObjects().filter(([,obj]) => obj instanceof PDFRawStream)
    .map(([,obj]) => { try { return Buffer.from(decodePDFRawStream(obj).decode()).toString(); } catch { return ""; } }).join("\n");
  for (const text of ["Wall square footage: 880 SF", "Attic square footage: 1976 SF", "sprinkler 463.2 SF / blown 1512.8 SF"]) {
    assert.ok(overlay.includes(Buffer.from(text).toString("hex").toUpperCase()), text);
  }
});

test("saved measurement summary and restored job render the same separate categories", async () => {
  const app = await voiceAppHarness();
  app.evaluate(`state.entries=${JSON.stringify(threeAtticEntries())};renderJob();`);
  const html = app.node("#app").innerHTML;
  assert.match(html, /id="savedTakeoffTotals"/);
  assert.match(html, /data-total="walls">880 SF/);
  assert.match(html, /data-total="attic">1976 SF/);
  assert.match(html, /data-total="caulk">12.8 tubes/);
  const absent = renderTakeoffTotals(threeAtticEntries().filter(e => e.section !== "attic"));
  assert.match(absent, /data-total="attic">Not applicable/);
  assert.doesNotMatch(absent, /data-total="attic-sprinkler"/);
});
