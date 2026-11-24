import test from "node:test";
import assert from "node:assert/strict";
import { privateLearningDb } from "./helpers/privateLearningDb.js";
import { roofCategoryExample, wallHeightExample, interpretationFrom } from "./fixtures/privateCorrectionExamples.js";

const save = (db,body,options = {}) => db.request("/api/learned-corrections",{method:"POST",body,...options});

test("private examples persist paired snapshots/types and deduplicate retries and separate repeated observations",async()=>{
  const db=await privateLearningDb();
  try {
    const payload=wallHeightExample();
    const first=await save(db,payload);
    assert.equal(first.status,201);
    assert.equal(first.data.observationRecorded,true);
    const retry=await save(db,payload);
    assert.equal(retry.data.id,first.data.id);
    assert.equal(retry.data.observationRecorded,false);
    assert.equal((await save(db,wallHeightExample("height-correction-action-0002"))).status,201);
    const list=await db.request("/api/learned-corrections");
    assert.equal(list.data.examples.length,1);
    const [stored]=list.data.examples;
    assert.deepEqual(stored.originalJson,payload.originalJson);
    assert.deepEqual(stored.beforeJson,payload.beforeJson);
    assert.deepEqual(stored.correctedJson,payload.correctedJson);
    assert.deepEqual(stored.correctionTypes,["height"]);
    assert.equal(stored.occurrenceCount,2);
    assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM measurements").get().n,0);
    assert.equal((await save(db,{...payload,correctedJson:{...payload.correctedJson,fields:{...payload.correctedJson.fields,height:10}}})).status,409);
  } finally {db.db.close();}
});

test("shared-job teammate/admin cannot read, alter or delete another user's examples; supplied ownership is ignored",async()=>{
  const db=await privateLearningDb();
  try {
    const first=await save(db,roofCategoryExample());
    const list=await db.request("/api/learned-corrections",{user:"owner-b"});
    assert.equal(list.status,200);assert.deepEqual(list.data.examples,[]);
    for (const method of ["PATCH","DELETE"]) {
      const response=await db.request(`/api/learned-corrections/${first.data.id}`,{
        user:"owner-b",method,...(method==="PATCH"?{body:{enabled:false,userId:"owner-a"}}:{})
      });
      assert.equal(response.status,404);
    }
    assert.equal((await db.request("/api/learned-corrections",{user:null})).status,401);
    assert.equal((await save(db,roofCategoryExample(),{user:null})).status,401);
    assert.equal((await save(db,roofCategoryExample(),{origin:"https://other.test"})).status,403);
    const ownB=await save(db,{...roofCategoryExample(),userId:"owner-a"},{user:"owner-b"});
    assert.equal(ownB.status,201);
    const row=db.db.prepare("SELECT user_id FROM user_correction_examples WHERE id=?").get(ownB.data.id);
    assert.equal(row.user_id,"owner-b");
    assert.notEqual(ownB.data.id,first.data.id);
  } finally {db.db.close();}
});

test("disable, global preference, delete and deleted-response retries never resurrect learned examples",async()=>{
  const db=await privateLearningDb();
  try {
    const payload=roofCategoryExample(), first=await save(db,payload);
    assert.equal((await db.request(`/api/learned-corrections/${first.data.id}`,{method:"PATCH",body:{enabled:false}})).status,200);
    await save(db,roofCategoryExample("category-correction-action-0002"));
    assert.equal((await db.request("/api/learned-corrections")).data.examples[0].enabled,false);
    assert.equal((await db.request("/api/learned-corrections/preferences",{method:"PATCH",body:{enabled:false}})).status,200);
    assert.equal((await db.request("/api/learned-corrections")).data.examples.length,1,"off examples remain manageable");
    const off=await save(db,wallHeightExample());
    assert.equal(off.data.saved,false);assert.equal(off.data.disabled,true);
    await db.request("/api/learned-corrections/preferences",{method:"PATCH",body:{enabled:true}});
    assert.equal((await db.request(`/api/learned-corrections/${first.data.id}`,{method:"DELETE"})).status,200);
    const retry=await save(db,payload);
    assert.equal(retry.data.deleted,true);
    assert.equal((await db.request("/api/learned-corrections")).data.examples.length,0);
  } finally {db.db.close();}
});

test("no-ops, unknown fields, incomplete/unsupported numbers and oversized context are rejected without writes",async()=>{
  const db=await privateLearningDb();
  try {
    const original=wallHeightExample();
    const cases=[
      {...original,correctedJson:original.beforeJson},
      {...original,correctedJson:{...original.correctedJson,fields:{...original.correctedJson.fields,squareFeet:999}}},
      {...original,correctedJson:{...original.correctedJson,fields:{...original.correctedJson.fields,spacing:14}}},
      {...original,correctedJson:{...original.correctedJson,fields:{...original.correctedJson.fields,height:null}}},
      {...original,originalJson:{...original.originalJson,area:"a".repeat(121)}},
      {...original,correctedJson:{...original.correctedJson,fields:{...original.correctedJson.fields,lengths:["18"]}}}
    ];
    for(const payload of cases) assert.equal((await save(db,payload)).status,400);
    assert.equal((await db.request("/api/learned-corrections")).data.examples.length,0);
  } finally {db.db.close();}
});

test("the proposed schema is optional; unavailable learning does not create tables or save examples",async()=>{
  const db=await privateLearningDb({storage:false});
  try {
    const list=await db.request("/api/learned-corrections");
    assert.equal(list.status,200);
    assert.equal(list.data.available,false);
    const saved=await save(db,wallHeightExample());
    assert.equal(saved.status,503);
    assert.match(saved.data.error,/no learning example was saved/i);
    assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='user_correction_examples'").get().n,0);
    assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM measurements").get().n,0);
  } finally {db.db.close();}
});

test("management can page through more than 50 examples, including disabled ones",async()=>{
  const db=await privateLearningDb();
  try {
    for(let index=0;index<52;index++) {
      const payload=wallHeightExample(`height-correction-action-${String(index).padStart(4,"0")}`);
      payload.sourceText=`Area ${index}. ${payload.sourceText}`;
      assert.equal((await save(db,payload)).status,201);
    }
    const first=(await db.request("/api/learned-corrections")).data;
    assert.equal(first.examples.length,50);assert.equal(first.nextOffset,50);
    const next=(await db.request("/api/learned-corrections?offset=50")).data;
    assert.equal(next.examples.length,2);assert.equal(next.nextOffset,null);
    assert.equal(new Set([...first.examples,...next.examples].map(x=>x.id)).size,52);
    assert.equal((await db.request("/api/learned-corrections?offset=-1")).status,400);
  } finally {db.db.close();}
});

test("actual interpretation route makes one mocked provider call and uses only the signed-in user's fresh relevant examples",async()=>{
  const db=await privateLearningDb();
  const originalFetch=globalThis.fetch;
  let requests=0;
  const payload=roofCategoryExample();
  let modelInterpretation=interpretationFrom(payload);
  globalThis.fetch=async url=>{
    requests++;
    assert.equal(url,"https://api.openai.com/v1/responses");
    return Response.json({status:"completed",usage:{input_tokens:100,output_tokens:30},
      output:[{content:[{type:"output_text",text:JSON.stringify(modelInterpretation)}]}]});
  };
  const interpret=user=>db.request("/api/interpret",{
    user,method:"POST",body:{jobId:"shared-job",transcript:payload.sourceText,section:null}
  });
  try {
    await save(db,payload);await save(db,roofCategoryExample("category-correction-action-0002"));
    const owner=await interpret("owner-a");
    assert.equal(owner.status,200);
    assert.equal(owner.data.interpretation.events[0].section,"flat roof");
    assert.equal(owner.data.learning.applied.length,1);
    assert.equal(requests,1);
    const teammate=await interpret("owner-b");
    assert.equal(teammate.data.interpretation.events[0].section,"garage ceiling");
    assert.equal(teammate.data.learning.applied.length,0);
    assert.equal(requests,2);
    const id=(await db.request("/api/learned-corrections")).data.examples[0].id;
    await db.request(`/api/learned-corrections/${id}`,{method:"PATCH",body:{enabled:false}});
    const disabled=await interpret("owner-a");
    assert.equal(disabled.data.learning.applied.length,0);
    assert.equal(requests,3);
    await db.request(`/api/learned-corrections/${id}`,{method:"PATCH",body:{enabled:true}});
    await db.request("/api/learned-corrections/preferences",{method:"PATCH",body:{enabled:false}});
    assert.equal((await interpret("owner-a")).data.learning.enabled,false);
    assert.equal(requests,4,"no save, retrieval, toggle or delete made an AI call");
    assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM measurements").get().n,0);
  } finally {globalThis.fetch=originalFetch;db.db.close();}
});
