import { normalizeNumbers } from "./parser.js";

// Recording labels identify the sample, not a numeric job ID or a takeoff.
// Require the explicit slot / site / take cluster; do not swallow measurements.
export function recordingLabels(text) {
  const labels = [], spans = [];
  const pattern = /\bslot\s+([\p{L}\d-]+)\s*,\s*([^,;.\n]+?)\s*,\s*take\s+([\p{L}\d-]+)\b/igu;
  for (const match of text.matchAll(pattern)) {
    const slot = normalizeNumbers(match[1]), take = normalizeNumbers(match[3]);
    const site = match[2].trim();
    if (!/^\d+$/.test(slot) || !/^\d+$/.test(take) ||
        /\b(?:bays?|feet|ft|oc|on\s+center|walls?|attic|ceiling|by)\b/i.test(site)) continue;
    labels.push({slot:Number(slot),site,take:Number(take)});
    spans.push({start:match.index,end:match.index+match[0].length});
  }
  return {labels,spans};
}

export function isRecordingLabelEvent(source, start, spans) {
  return spans.some(span=>span.start <= start && span.end >= start + source.replace(/[.!?\s]+$/g,"").length);
}
