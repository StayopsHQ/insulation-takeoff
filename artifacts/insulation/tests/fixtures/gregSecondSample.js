import { emptyFields } from "./interpretationFixture.js";

// Exact supplied fragments, assembled in one recording-style string. No full
// audio/transcript was attached; dimensions/counts not quoted by the user are
// deliberately NOT added to this fixture.
const event = (id, section, sourceText, fields = {}, area = section, clarification = null) => ({
  id,section,sourceText,area,kind:"measurement",targetId:null,
  fields:{...emptyFields(),...fields},clarification
});
export const GREG_SECOND_EVENTS = [
  {...event("counting",null,"2nd floor, one, two, 3, 5, 7, down, Central. 12.",{},"second floor walls",
    "What is the second-floor bay count and spacing? The counting/restart is unclear."),kind:"clarification"},
  {...event("restart",null,"12, 2 by four, 8 foot.",{framing:"2x4",height:8},"second floor walls",
    "Does 12 mean bays for the second-floor walls, and what spacing applies?"),kind:"clarification"},
  event("another","exterior walls","Another 7 of them.",{bays:7},"second floor walls"),
  event("cathedral","cathedral ceiling","Cathedral ceiling is 20 by 12.",{length:20,width:12}),
  event("roof","flat roof","Flat roof over here is accessible. So it's 20 by 20.",{length:20,width:20}),
  event("first","exterior walls","1st floor walls, 9 foot, All 60 on center, 32 of them.",
    {bays:32,height:9,spacing:60},"first floor walls"),
  event("rim","band joists","Rim joists, I'd say there's 25 of them.",{quantity:25}),
  event("garage","garage walls","Garage walls are 2 by six, 10 foot on center, and 30 of them.",
    {framing:"2x6",spacing:10,bays:30})
];
export const GREG_SECOND_TRANSCRIPT = GREG_SECOND_EVENTS.map(e=>e.sourceText)
  .map((text,i)=>i===7?`Garage ceiling is gonna be an add-on. ${text}`:text).join(" ");
export const gregSecondInterpretation = () => ({jobNumber:null,events:structuredClone(GREG_SECOND_EVENTS)});

// Owner-confirmed context example, separate from the original unclear restart.
// New-group inputs are explicit here, not inferred back onto the first group.
export function confirmedSecondFloorGroups(firstSpacing = null, phrase = "Another 7 of them.") {
  const area = "second floor walls";
  const first = event("first12","exterior walls",
    `2nd floor exterior walls, 12 bays, 2 by four, 8 foot${firstSpacing ? `, ${firstSpacing} on center` : ""}.`,
    {bays:12,framing:"2x4",height:8,spacing:firstSpacing},area);
  const next = event("next7","exterior walls",
    `${phrase} 2 by four, 24 on center, 8 foot.`,
    {bays:7,framing:"2x4",height:8,spacing:24},area);
  return {transcript:`${first.sourceText} ${next.sourceText}`,interpretation:{jobNumber:null,events:[first,next]}};
}
