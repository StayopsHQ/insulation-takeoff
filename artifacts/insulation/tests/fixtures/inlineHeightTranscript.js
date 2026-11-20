import { emptyFields } from "./interpretationFixture.js";

export const INLINE_HEIGHT_TRANSCRIPT = "All right, exterior walls, 20 bays, 2 by 6, 14 on center, 9-foot walls. Actually, it's 8-foot walls. Unfinished area, 20 by 30.";
export const inlineHeightInterpretation = () => ({
  jobNumber: null,
  events: [
    { id: "wall", kind: "measurement", section: "exterior walls", area: "exterior walls",
      sourceText: "All right, exterior walls, 20 bays, 2 by 6, 14 on center, 9-foot walls.",
      targetId: null, fields: { ...emptyFields(), bays: 20, framing: "2x6", spacing: 14, height: 9 }, clarification: null },
    { id: "height", kind: "correction", section: "exterior walls", area: "exterior walls",
      sourceText: "Actually, it's 8-foot walls.", targetId: "wall",
      fields: { ...emptyFields(), height: 8 }, clarification: null },
    { id: "unfinished", kind: "measurement", section: "exterior walls", area: "unfinished area",
      sourceText: "Unfinished area, 20 by 30.", targetId: null,
      fields: { ...emptyFields(), length: 20, width: 30 }, clarification: null }
  ]
});
