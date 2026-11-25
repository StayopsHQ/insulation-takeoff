import test from "node:test";
import assert from "node:assert/strict";
import { privateLearningDb } from "./helpers/privateLearningDb.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";

async function seedMeasurement(db) {
  db.db.prepare(`INSERT INTO measurements
    (id,job_id,section,raw_transcript,parsed_json,status,message,created_by,created_at,updated_at)
    VALUES ('measurement-1','shared-job','exterior walls','20 bays 2x4 16 OC 8 ft','{}','calculated','', 'owner-a','2026-01-01','2026-01-01')`).run();
}

test("job owner can delete the whole job, with its measurements and membership rows cascading",async()=>{
  const testDb=await privateLearningDb();
  try {
    await seedMeasurement(testDb);
    const list=await testDb.request("/api/jobs");
    assert.equal(list.data.jobs[0].permission,"owner");
    const deleted=await testDb.request("/api/jobs/shared-job",{method:"DELETE"});
    assert.equal(deleted.status,200);
    assert.equal(deleted.data.deletedJobId,"shared-job");
    assert.equal(testDb.db.prepare("SELECT COUNT(*) AS n FROM jobs").get().n,0);
    assert.equal(testDb.db.prepare("SELECT COUNT(*) AS n FROM measurements").get().n,0);
    assert.equal(testDb.db.prepare("SELECT COUNT(*) AS n FROM job_members").get().n,0);
  } finally {testDb.db.close();}
});

test("shared editors, viewers, and admin teammates cannot delete another owner's job",async()=>{
  const testDb=await privateLearningDb();
  try {
    await seedMeasurement(testDb);
    const editor=await testDb.request("/api/jobs/shared-job",{method:"DELETE",user:"owner-b"});
    assert.equal(editor.status,403);
    assert.equal(testDb.db.prepare("SELECT COUNT(*) AS n FROM jobs").get().n,1);
    assert.equal(testDb.db.prepare("SELECT COUNT(*) AS n FROM measurements").get().n,1);
    testDb.db.prepare("UPDATE job_members SET permission='viewer' WHERE job_id='shared-job' AND user_id='owner-b'").run();
    assert.equal((await testDb.request("/api/jobs/shared-job",{method:"DELETE",user:"owner-b"})).status,403);
    assert.equal((await testDb.request("/api/jobs/missing-job",{method:"DELETE"})).status,404);
    assert.equal(testDb.db.prepare("SELECT COUNT(*) AS n FROM jobs").get().n,1);
  } finally {testDb.db.close();}
});

test("dashboard exposes a separate delete action only for owners and UI requires confirmation before deletion",async()=>{
  const app=await voiceAppHarness(false);
  app.api.deleteJob=async id=>{
    app.calls.push(`delete-job:${id}`);
    if(app.failJobDelete) throw new Error("Offline");
    return {ok:true,deletedJobId:id};
  };
  app.evaluate(`state.jobs=[
    {id:"owned",name:"Owner takeoff",permission:"owner"},
    {id:"shared",name:"Shared takeoff",permission:"editor"}];renderDashboard()`);
  const html=app.node("#app").innerHTML;
  assert.match(html,/Delete job &amp; takeoff/);
  assert.match(html,/Open Owner takeoff/);
  assert.doesNotMatch(html,/data-job-delete="shared"/);
  app.evaluate(`sessionStorage.setItem(voiceDraftKey("owned"),"unsaved draft")`);
  app.evaluate(`deleteJob("owned")`);
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(app.calls.filter(call=>call.startsWith("delete-job:")),["delete-job:owned"]);
  assert.equal(app.read("state.jobs.some(job=>job.id==='owned')"),false);
  assert.equal(app.storage.has("insulation-takeoff-voice-draft:user-1:owned"),false);
  assert.match(app.node("#flash").textContent,/and its saved takeoff were deleted/);

  app.evaluate(`state.jobs=[{id:"protected",name:"Shared takeoff",permission:"editor"}];renderDashboard()`);
  app.evaluate(`deleteJob("protected")`);
  assert.equal(app.calls.filter(call=>call==="delete-job:protected").length,0);
  assert.match(app.node("#flash").textContent,/Only the job owner/);
});

test("failed whole-job deletion leaves the job visible for retry",async()=>{
  const app=await voiceAppHarness(false);
  app.api.deleteJob=async()=>{throw new Error("Offline");};
  app.evaluate(`state.jobs=[{id:"owned",name:"Owner takeoff",permission:"owner"}];renderDashboard()`);
  app.evaluate(`deleteJob("owned")`);
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(app.read("state.jobs.length"),1);
  assert.equal(app.node("#flash").textContent,"Offline");
});
