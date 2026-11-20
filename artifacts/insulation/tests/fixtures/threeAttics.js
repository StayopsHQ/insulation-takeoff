import { parseTranscript } from "../../src/parser.js";

export const THREE_ATTICS_TRANSCRIPT = "Exterior walls 28 bays 2x4 16 on center 8 foot. Another exterior wall 18 bays 2x6 24 on center 10 foot. Basement exterior walls 13 bays 2x4 16 on center 8 foot. Party walls 10 bays 2x4 16 on center 9 foot. Attic 32 by 42 with sprinklers. Another attic 18 by 24 no sprinklers. Another attic 10 by 20 with sprinklers. Slopes 18 by 12 no factor. Band joists 12, 16, and 20. Garage ceiling 10 by 10.";

export function threeAtticEntries() {
  return [
    ["Exterior walls 28 bays 2x4 16 on center 8 foot", "ext-r13-15-2x8-fb"],
    ["Exterior walls 18 bays 2x6 24 on center 10 foot", "ext-r19-23k"],
    ["Basement exterior walls 13 bays 2x4 16 on center 8 foot", "basement-r13-15k"],
    ["Party walls 10 bays 2x4 16 on center 9 foot", "party-r11-15-25-unfaced"],
    ["Attic 32 by 42 with sprinklers", "blown-r38"],
    ["Attic 18 by 24 no sprinklers", "blown-r38"],
    ["Attic 10 by 20 with sprinklers", "blown-r38"],
    ["Slopes 18 by 12 no factor", "slopes-r38-16k"],
    ["Band joists 12, 16, and 20", "bj-r19-15-25-unfaced"],
    ["Garage ceiling 10 by 10", "garage-r19-15"]
  ].map(([text, formMaterialId], index) => {
    const entry = parseTranscript(text);
    return { ...entry, id: `attic-test-${index}`, parsed: {
      ...entry.parsed, formMaterialId,
      ...(entry.parsed.hasSprinklers ? { sprinklerFormMaterial: "R-49" } : {})
    } };
  });
}
