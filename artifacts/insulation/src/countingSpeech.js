import { normalizeNumbers } from "./parser.js";
import { findVoiceSectionMentions } from "./voiceBoundaries.js";

// Counting while walking is not a list of insulation lengths. Only recognize
// the characteristic ascending opening, without a measurement unit/category.
const n = "(?:one|two|three|four|five|six|seven|eight|nine|ten|\\d+)";
const run = () => new RegExp(`\\b(?:one|1)\\s*,\\s*(?:two|2)\\s*,\\s*(?:three|3)(?:\\s*,\\s*${n})*\\b|\\b(?:two|2)\\s*,\\s*(?:three|3)\\s*,\\s*(?:four|4)(?:\\s*,\\s*${n})*\\b`, "ig");
const countedReference = () => /\banother\s+(?:\d+|seven)\s+(?:of\s+them|bats)\b[.!]?/ig;

export function incidentalCountingSpans(transcript) {
  const spans = [];
  for (const match of transcript.matchAll(run())) {
    const prefix = transcript.slice(0, match.index);
    const nearby = prefix.slice(Math.max(prefix.lastIndexOf(".") + 1, prefix.lastIndexOf(";") + 1));
    const tail = transcript.slice(match.index + match[0].length);
    if (/\b(?:bands?|rim|banjoists?|joisen|joystins|ribbons|joists?|lengths|perimeter)\b/i.test(nearby) ||
        /^\s*(?:bays?|feet|foot|ft|inches|oc|on\s+center)\b/i.test(tail)) continue;
    // Preserve the known noisy counting/restart words, not a supposed 12-bay
    // measurement. The following actual measurement is a separate quotation.
    const restart = tail.match(/^[,\s]*down[,\s]*central[.\s]*\d+[.!]?/i);
    spans.push({start:match.index,end:match.index + match[0].length + (restart?.[0].length || 0)});
  }
  for (const match of transcript.matchAll(/\bI\s+counted\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+twice[.!]?/ig)) {
    const before=transcript.slice(Math.max(0,match.index-160),match.index);
    if (/\b(?:make\s+that|correction)[\s\S]*?\bbays?[.!]?\s*$/i.test(before))
      spans.push({start:match.index,end:match.index+match[0].length});
  }
  for (const match of transcript.matchAll(countedReference())) {
    const last = spans.filter(s=>s.end <= match.index).at(-1);
    if (!last) continue;
    const between = transcript.slice(last.end,match.index);
    // An actual measurement or area change ends the counting context.
    if (/\bbays?\b/i.test(between) || findVoiceSectionMentions(between).length) continue;
    if (!/[.!?]$/.test(match[0]) &&
        /\b(?:oc|on\s+centers?|ft|foot|feet|bays?)\b/i.test(transcript.slice(match.index + match[0].length).split(/[.!?]/)[0])) continue;
    spans.push({start:match.index,end:match.index+match[0].length});
  }
  return spans.sort((a,b)=>a.start-b.start);
}

export function maskCountingSpeech(text, spans = incidentalCountingSpans(text)) {
  for (const span of [...spans].sort((a,b)=>b.start-a.start)) {
    text = text.slice(0,span.start) + " ".repeat(span.end-span.start) + text.slice(span.end);
  }
  return text;
}

export function isIncidentalCountingEvent(source, start, spans) {
  const overlaps = spans.filter(s=>s.start < start + source.length && s.end > start)
    .map(s=>({start:Math.max(0,s.start-start),end:Math.min(source.length,s.end-start)}));
  if (!overlaps.length) return false;
  const remainder = maskCountingSpeech(source,overlaps)
    .replace(/\b(?:second|first|2nd|1st)\s+floor(?:\s+walls?)?\b/ig,"");
  return !/\d|\b(?:bays?|feet|foot|ft|by|height|framing|ceiling|attic|roof)\b/i.test(normalizeNumbers(remainder));
}

// A clear bay correction supersedes a false-start rectangle, not both inputs.
// Never use "days" alone as bays; require the explicit correction/restart.
export function correctedBaySource(source) {
  return normalizeNumbers(source).replace(
    /\b(\d+)\s*x\s*\d+\s*[.,]?\s*or\s+\1\s+(?:bays|days)(?:[.,]?\s*\1\s+(?:bays|days))?\s*[,.\s]*my\s+bad\b/ig,
    "$1 bays"
  );
}

// Keep offsets in the original text. A clear restart can abandon a number,
// but cannot turn an explicit height into spacing or erase the final value.
export function measurementRestartSpans(text) {
  const number = "(?:\\d+(?:\\.\\d+)?|sixteen|twenty[- ]four|eight|nine|ten)";
  const unit = "(?:on\\s+centers?|oc|feet|foot|ft)";
  const pattern = new RegExp(`\\b${number}\\s*(${unit})?[,.\\s]*(?:i\\s+mean[,.\\s]*(?:sorry[,.\\s]*)?|sorry[,.\\s]*)(?=(${number})\\s*(${unit})\\b)`, "ig");
  const spans = [];
  for (const match of text.matchAll(pattern)) {
    const unitType = value=>normalizeNumbers(`1 ${value}`).includes("oc") ? "spacing" : "height";
    if (match[1] && unitType(match[1]) !== unitType(match[3])) continue;
    spans.push({start:match.index,end:match.index+match[0].length});
  }
  return spans;
}

export function normalizedMeasurementSource(source) {
  const corrected = correctedBaySource(source);
  return maskCountingSpeech(corrected,measurementRestartSpans(corrected));
}

export function correctBayFalseStart(event, previous, canRetain) {
  if (event.kind !== "measurement" ||
      !["exterior walls","basement exterior","party walls","garage walls"].includes(event.section)) return event;
  const normalized = normalizeNumbers(event.sourceText);
  const corrected = correctedBaySource(event.sourceText);
  if (corrected === normalized) return event;
  const count = corrected.match(/\b(\d+)\s+bays\b/);
  if (!count) return event;
  const fields = {...event.fields,bays:Number(count[1]),length:null,width:null};
  // The eight in an abandoned 10x8 is not a new height. Only retain an earlier
  // height when the same-area context is reliable and the speaker says so.
  if (fields.height != null &&
      !new RegExp(`\\b${fields.height}\\s*ft\\b(?!\\s*oc)`).test(corrected) &&
      fields.height !== previous?.fields.height) {
    fields.height = canRetain && /\bsame\s+height\b/i.test(event.sourceText) ? previous.fields.height : null;
  }
  return {...event,fields};
}
