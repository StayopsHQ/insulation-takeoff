import { emptyFields } from "./interpretationFixture.js";

// Reconstructed from the user's row-by-row assessment, NOT the original audio.
const event=(id,section,area,sourceText,fields,extra={})=>({
  id,kind:"measurement",section,area,sourceText,fields:{...emptyFields(),...fields},
  targetId:null,clarification:null,...extra
});
export function reportedRecordingInterpretation() {
  return {jobNumber:null,events:[
    event("second20","exterior walls","second floor walls",
      "Second floor exterior walls, 2x4, 16 on center, 8-foot walls, 20 bays.",
      {bays:20,framing:"2x4",spacing:16,height:8}),
    event("second12","exterior walls","2nd floor",
      "Now 24 on center, 12 bays.",{bays:12,spacing:16},
      {kind:"clarification",clarification:"Confirm 24-inch on-center spacing."}),
    event("second8","exterior walls","exterior walls",
      "Back to 16 on center, 8 bays.",{bays:8,spacing:16},
      {kind:"correction",targetId:"second12"}),
    event("second6","exterior walls","second floor walls",
      "Another second floor wall, 6 bays, 2x4, 16 on center, 8-foot walls.",
      {bays:6,framing:"2x4",spacing:16,height:8}),
    event("attic600","attic","attic","Attic 30 by 20, with sprinklers.",{length:30,width:20,sprinklers:true}),
    event("attic120","attic","attic","Another attic, 10 by 12, no sprinklers.",{length:10,width:12,sprinklers:false}),
    event("inaccessible","attic","inaccessible attic",
      "Attic, inaccessible, 4 bays, 8 batts.",{length:4,width:8},
      {kind:"clarification",clarification:"Clarify inaccessible attic."}),
    event("first23","exterior walls","first floor walls",
      "First floor exterior walls, 23 bays, 2x4, 16 on center, 9-foot walls.",
      {bays:23,framing:"2x4",spacing:16,height:9}),
    event("first10","exterior walls","first floor walls",
      "Now 24 on center, same floor, same height, 10 bays.",{bays:10,spacing:24}),
    event("band18","band joists","band joists","Band joists, 18 count.",{lengths:[18]}),
    event("basement","basement exterior","basement exterior",
      "Basement exterior, 2x4, 16 on center.",{framing:"2x4",spacing:16}),
    event("unfinished","basement exterior","unfinished area",
      "Unfinished area, 20 by 30.",{length:20,width:30}),
    event("garage","garage ceiling","garage ceiling","Garage ceiling, 20 by 20.",{length:20,width:20})
  ]};
}
export const reportedRecordingTranscript=()=>reportedRecordingInterpretation().events.map(e=>e.sourceText).join(" ");
