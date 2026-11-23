import { emptyFields } from "./interpretationFixture.js";

export const SPACING_CORRECTION_TRANSCRIPT = "First floor, exterior walls, two by four, 9-foot walls, 16 on center. 25 bays. Actually make that 23 bays. I counted two twice. Now 24 on center, same floor, same height. 10 bays.";
// Simulate the actual failure: one collapsed provider clarification, not the
// three correct events that the app should have received.
export const collapsedWallInterpretation = (sourceText=SPACING_CORRECTION_TRANSCRIPT,section="exterior walls",area="first floor walls") => ({
  jobNumber:null,events:[{id:"merged",kind:"clarification",section,area,sourceText,
    fields:emptyFields(),targetId:null,clarification:"Conflicting wall details"}]
});
export const longSpacingTranscript=()=>SPACING_CORRECTION_TRANSCRIPT.replace("25 bays.",
  `25 bays. ${"Walking around and checking the rest of the same wall. ".repeat(550)}`);
