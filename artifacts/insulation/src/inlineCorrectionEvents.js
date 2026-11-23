import { INPUT_FIELDS } from "./interpretationContract.js";
import { parseTranscript } from "./parser.js";
import { parseVoiceBatch } from "./voiceBatch.js";

const emptyFields = () => Object.fromEntries(Object.keys(INPUT_FIELDS.properties).map(key => [key, key === "lengths" ? [] : null]));

// Recover only a fully grounded local split when a provider wraps several
// measurements in one correction. Unknown/ambiguous cases retain normal gating.
export function splitCollapsedInlineCorrections(data) {
  return { ...data, events: data.events.flatMap(event => {
    if (!["correction", "clarification"].includes(event.kind) ||
        !/\bactually\b/i.test(event.sourceText) ||
        !/\bunfinished\s+area\b/i.test(event.sourceText)) return [event];
    const local = parseVoiceBatch(event.sourceText, event.section);
    if (local.issues.length || local.items.length < 2 ||
        !local.items.some(item => item.corrections.length) ||
        local.items.some(item => item.corrections.some(c => c.field !== "height") ||
          item.result.status !== "calculated" &&
          !(item.section==null && item.result.parsed.unclassifiedArea!=null && item.result.parsed.dimensionPairs?.length===1) &&
          !/^Spacing \d+(?:\.\d+)? inches on center is unsupported/.test(item.result.message))) return [event];
    const result = [];
    for (const [index, item] of local.items.entries()) {
      const parsed = parseTranscript(item.originalText, item.section).parsed;
      const fields = emptyFields();
      for (const key of ["bays", "framing", "spacing", "height"]) fields[key] = parsed[key] ?? null;
      if (parsed.dimensionPairs?.length === 1) [fields.length, fields.width] = parsed.dimensionPairs[0];
      else if (fields.bays == null) return [event];
      const id = `${event.id}-split-${index}`;
      result.push({ id, kind: "measurement", section: item.section, area: item.area,
        sourceText: item.originalText, targetId: null, fields, clarification: null });
      for (const [ci, correction] of item.corrections.entries()) {
        result.push({ id: `${id}-height-${ci}`, kind: "correction", section: item.section, area: item.area,
          sourceText: correction.utterance, targetId: id,
          fields: { ...emptyFields(), height: correction.value }, clarification: null });
      }
    }
    return result;
  }) };
}
