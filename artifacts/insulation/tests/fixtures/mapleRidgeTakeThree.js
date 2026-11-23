import { emptyFields } from "./interpretationFixture.js";

// Maple Ridge / slot two / take three: assembled from the owner's excerpts
// and listed likely groups, NOT a verbatim complete recording or live GPT output.
// Complete scaffolding is explicit where needed; missing/uncertain values stay so.
const e=(id,section,sourceText,fields,area=section,clarification=null)=>({
  id,kind:"measurement",section,area,sourceText,fields:{...emptyFields(),...fields},
  targetId:null,clarification
});
export const MAPLE_RIDGE_EVENTS=[
  e("second23","exterior walls","2nd floor exterior walls. 16 on center, 8 feet tall, two by fours. Two, three, four, five. 23.",
    {bays:23,framing:"2x4",spacing:16,height:8},"second floor walls"),
  e("second22","exterior walls","These will be 16. I mean, sorry, 24 on center, 8 foot, 22.",
    {bays:22,framing:"2x4",spacing:24,height:8},"second floor walls"),
  e("second14","exterior walls","Back to 16 on center, same floor. 14.",
    {bays:14,framing:"2x4",spacing:16,height:8},"second floor walls"),
  e("attic","attic","Attic is 20 by 40. It's all can be blown.",{length:20,width:40,sprinklers:false}),
  e("attic4","attic","This attic section is inaccessible, 4 by 8.",{length:4,width:8}),
  e("attic20","attic","Another inaccessible ceiling that is 20 by six.",{length:20,width:6},"attic ceiling"),
  e("missed","exterior walls","Back to 2nd floor exterior walls. I didn't see that I had this wall. Same floor, same height, 16 on center, 6 bays.",
    {bays:6,framing:"2x4",height:8,spacing:16},"second floor walls"),
  e("first21","exterior walls","1st floor exterior walls, 2 by four, 9 feet tall, 16 on center, 21 bays.",
    {bays:21,framing:"2x4",height:9,spacing:16},"first floor walls"),
  e("first10","exterior walls","24 on center, same floor, same height. 10 by eight. or 10 days. 10 days, my bad.",
    {bays:10,framing:"2x4",height:9,spacing:24},"first floor walls"),
  e("first6","exterior walls","Back to 16 on center, same floor, 6 bays.",
    {bays:6,framing:"2x4",height:9,spacing:16},"first floor walls"),
  e("joists","band joists","Then you got the joystins and ribbons. You've got 31 of those.",{quantity:31}),
  e("base30","basement exterior","Basement exterior walls, 2 by four, 24 on center, 30 bays.",
    {bays:30,framing:"2x4",spacing:24}),
  e("base4","basement exterior","Back to 16 on center, 4 bays.",
    {bays:4,framing:"2x4",spacing:16}),
  e("unfinished",null,"Unfinished area. One, two, three, four. My count is seven.",{quantity:7},"unfinished area")
];
export const MAPLE_RIDGE_LABEL="slot two, Maple Ridge, take three";
export const MAPLE_RIDGE_TRANSCRIPT=`${MAPLE_RIDGE_LABEL}. `+
  MAPLE_RIDGE_EVENTS.map(e=>e.sourceText).map((text,i)=>MAPLE_RIDGE_EVENTS[i].id==="joists"?`Garage. ${text}`:text).join(" ");
export const mapleRidgeInterpretation=()=>({jobNumber:null,events:structuredClone(MAPLE_RIDGE_EVENTS)});
