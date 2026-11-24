import { correctionSnapshot } from "../../src/correctionLearning.js";

export function roofCategoryExample(actionId = "category-correction-action-0001") {
  const originalJson=correctionSnapshot({
    section:"garage ceiling",area:"roof area",fields:{length:20,width:30}
  });
  return {
    actionId,sourceText:"Flat roof 20 by 30.",
    originalJson,beforeJson:structuredClone(originalJson),
    correctedJson:{...structuredClone(originalJson),section:"flat roof"}
  };
}

export function wallHeightExample(actionId = "height-correction-action-0001") {
  const originalJson=correctionSnapshot({
    section:"exterior walls",area:"second floor walls",
    fields:{bays:20,framing:"2x4",spacing:16,height:9}
  });
  return {
    actionId,sourceText:"Exterior walls 20 bays 2x4 16 on center 9 foot.",
    originalJson,beforeJson:structuredClone(originalJson),
    correctedJson:{...structuredClone(originalJson),fields:{...originalJson.fields,height:8}}
  };
}

export function interpretationFrom(example) {
  return {jobNumber:null,events:[{
    id:"measurement-1",kind:"measurement",section:example.originalJson.section,
    area:example.originalJson.area,sourceText:example.sourceText,targetId:null,
    fields:structuredClone(example.originalJson.fields),clarification:null
  }]};
}
