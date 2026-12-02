import test from "node:test";
import assert from "node:assert/strict";
import { renderChoiceField, readChoiceValue } from "../src/choiceField.js";
import { renderVoiceBatchReview } from "../src/voiceBatchView.js";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";

const choices=count=>Array.from({length:count},(_,index)=>({
  value:`choice-${index+1}`,label:`Choice ${index+1}`
}));

test("choice fields use buttons for one to four actual options and selects otherwise",()=>{
  const zero=renderChoiceField({id:"zero",label:"Zero",options:[],placeholder:"Choose…" });
  assert.match(zero,/<select/);
  assert.match(zero,/Choose…/);

  const one=renderChoiceField({id:"one",label:"One",options:choices(1),selected:"choice-1"});
  assert.match(one,/<fieldset/);
  assert.match(one,/type="radio"/);
  assert.match(one,/checked/);

  const two=renderChoiceField({id:"two",label:"Two",options:choices(2)});
  assert.equal((two.match(/type="radio"/g)||[]).length,2);
  assert.match(two,/Choose an option…/);
  assert.doesNotMatch(two,/checked/);

  const four=renderChoiceField({id:"four",label:"Four",options:choices(4),selected:"choice-4",placeholder:"Pick one"});
  assert.equal((four.match(/type="radio"/g)||[]).length,4);
  assert.match(four,/value="choice-4" checked/);
  assert.doesNotMatch(four,/<select/);

  const five=renderChoiceField({id:"five",label:"Five",options:choices(5),selected:"choice-5"});
  assert.match(five,/<select/);
  assert.match(five,/value="choice-5" selected/);
});

test("small choice groups preserve labels, disabled and required semantics",()=>{
  const longLabel="A long option label that should wrap rather than overflow the mobile review";
  const html=renderChoiceField({
    id:"material",label:"Choose a material",
    options:[{value:"r38",label:longLabel},{value:"r49",label:"R-49"}],
    selected:"r38",disabled:true,required:true,data:{"data-form-material":"entry-1"}
  });
  assert.match(html,/aria-required="true"/);
  assert.match(html,/<fieldset[^>]*disabled/);
  assert.match(html,/required/);
  assert.match(html,/data-form-material="entry-1"/);
  assert.match(html,new RegExp(longLabel));
  assert.match(html,/choice-check/);
});

test("choice value reading works for radio groups and native selects",()=>{
  const radioRoot={
    tagName:"FIELDSET",
    querySelector(selector) {
      if(selector.includes(":checked"))return {value:"viewer"};
      return null;
    }
  };
  const selectRoot={tagName:"SELECT",value:"choice-5"};
  const doc={querySelector(selector){return selector==="#radios"?radioRoot:selectRoot;}};
  assert.equal(readChoiceValue("#radios",doc),"viewer");
  assert.equal(readChoiceValue("#select",doc),"choice-5");
});

test("dynamic correction targets use buttons up to four and preserve the selected target",()=>{
  const makeBatch=count=>({
    interpreter:"gpt",validationBlocked:false,sourceText:"",
    items:Array.from({length:count},(_,index)=>({
      id:`measurement-${index+1}`,section:"exterior walls",text:`${index+1} bays`,
      originalText:"spoken measurement",saved:false,result:{section:"exterior walls",status:"needs-review",requiresReview:true,message:"Needs review"},
      corrections:[],optionalAddOn:false,accessNotes:[],materialNotes:[],inheritedInputs:{}
    })),
    issues:[{id:"issue-1",resolved:false,section:"exterior walls",candidateIds:[],text:"Correction",reason:"Choose the target"}]
  });
  const four=renderVoiceBatchReview(makeBatch(4),{"batchTarget-issue-1":"measurement-3"});
  assert.match(four,/<fieldset id="batchTarget-issue-1"/);
  assert.match(four,/value="measurement-3" checked/);
  const five=renderVoiceBatchReview(makeBatch(5),{"batchTarget-issue-1":"measurement-5"});
  assert.match(five,/<select id="batchTarget-issue-1"/);
  assert.match(five,/value="measurement-5" selected/);
});

test("main review renders permission choices as radios and keeps large section lists as selects",async()=>{
  const app=await voiceAppHarness();
  const html=app.node("#app").innerHTML;
  assert.match(html,/<fieldset id="sharePermission"/);
  assert.match(html,/value="editor" checked/);
  assert.match(html,/value="viewer"/);
  assert.match(html,/<select id="sectionSelect"/);
  assert.match(html,/data-choice-name="sharePermission"/);
});

test("permission button selection reaches the existing share request unchanged",async()=>{
  const app=await voiceAppHarness();
  const permission=app.node('[data-choice-name="sharePermission"]');
  permission.dataset.choiceName="sharePermission";
  permission.value="viewer";
  await permission.events.change({target:permission});
  app.node("#shareEmail").value="teammate@example.com";
  await app.click("shareJob");
  assert.deepEqual(app.api.lastShare,{jobId:"job-1",email:"teammate@example.com",permission:"viewer"});
});

test("material review uses buttons only for small row lists",async()=>{
  const app=await voiceAppHarness();
  app.evaluate(`state.entries=[
    {id:"attic-1",section:"attic",status:"calculated",rawTranscript:"Attic 20 by 20",parsed:{area:400,material:"R-38",blownInsulation:400}},
    {id:"band-1",section:"band joists",status:"calculated",rawTranscript:"18 band joists",parsed:{quantity:18}},
    {id:"wall-1",section:"exterior walls",status:"calculated",rawTranscript:"Exterior walls",parsed:{material:"R-38"}},
    {id:"sprinkler-1",section:"attic",status:"calculated",rawTranscript:"Attic with sprinklers",parsed:{area:400,material:"R-38",sprinklerInsulation:120,blownInsulation:280}}
  ]; renderJob();`);
  const html=app.node("#app").innerHTML;
  assert.match(html,/<fieldset id="form-material-attic-1"/);
  assert.match(html,/<fieldset id="form-material-band-1"/);
  assert.match(html,/<select id="form-material-wall-1"/);
  assert.match(html,/<fieldset id="sprinkler-material-sprinkler-1"/);
  assert.match(html,/value="R-38"/);
});
