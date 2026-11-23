import { normalizeNumbers } from "./parser.js";
import { findVoiceSectionMentions } from "./voiceBoundaries.js";
import { hasAddOnWords } from "./takeoffOptions.js";
import { incidentalCountingSpans, normalizedMeasurementSource, measurementRestartSpans } from "./countingSpeech.js";
import { isUnclassifiedUnfinishedArea } from "./categoryVocabulary.js";

const WALLS = ["exterior walls", "basement exterior", "party walls", "garage walls"];
const floorKey = text => /\b(?:second|2nd)\s+floor\b/i.test(text) ? "second floor" :
  /\b(?:first|1st)\s+floor\b/i.test(text) ? "first floor" : null;
const areaKey = area => String(area || "").toLowerCase().trim()
  .replace(/\b1st\b/g,"first").replace(/\b2nd\b/g,"second").replace(/\b3rd\b/g,"third")
  .replace(/^((?:first|second|third)\s+floor)(?:\s+(?:exterior\s+)?walls?)?$/,"$1");
const sameWallArea = (event,previous) => {
  const current=areaKey(event.area || event.section), prior=areaKey(previous.area || previous.section);
  const named=floorKey(event.sourceText);
  if(named && named!==floorKey(previous.area || "")) return false;
  return current===prior || current===event.section && floorKey(prior) &&
    /\b(?:now|back\s+to|same\s+floor|next\s+group)\b/i.test(event.sourceText);
};
const unfinishedBasement = text => /\bbasement(?:['’]s|\s+is)?\s+(?:all\s+)?unfinished\b/i.test(text);
export const unfinishedBasementAmbiguity = (source, precedingText = "") =>
  unfinishedBasement(source) || /^\s*(?:and\s+)?just\s+\d+(?:\.\d+)?\s*x\s*\d+/i.test(normalizeNumbers(source)) &&
    unfinishedBasement(precedingText.slice(-250));

export function spokenCountFields(event) {
  const text=normalizeNumbers(event.sourceText);
  const batt=text.match(/\b(\d+)\s+(?:batts?|bats)\b/i);
  const bays=text.match(/\b(\d+)\s+bays?\b/i);
  if(event.section==="attic" && (batt || bays) &&
      !/\b\d+(?:\.\d+)?\s*(?:ft\s*)?x\s*\d+(?:\.\d+)?\b/i.test(text)) {
    return {...event,fields:{...event.fields,length:null,width:null,
      ...(bays?{bays:Number(bays[1])}:{}),...(batt?{quantity:Number(batt[1])}:{})}};
  }
  const count=text.match(/\b(\d+)\s+(?:count|pieces?|of\s+(?:them|those)|(?:(?:band|rim)\s+)?joists?|joisen|joystins|ribbons)\b/i) ||
    text.match(/\bcount(?:\s+(?:of|is))?\s*[:=]?\s*(\d+)/i);
  if(event.section==="band joists" && count) {
    return {...event,fields:{...event.fields,lengths:[],length:null,width:null,quantity:Number(count[1])}};
  }
  return event;
}

export function spokenWallFields(event) {
  if (!WALLS.includes(event.section)) return event;
  const text = normalizedMeasurementSource(event.sourceText);
  // "These will be 16. I mean ... 24 OC ... 22" starts a NEW group
  // with its own inline restart, not a replacement of the previous wall.
  if (event.kind === "correction" && event.fields.bays != null &&
      /^\s*(?:these\s+will\s+be|next\s+(?:wall|group)|another\s+wall)\b/i.test(event.sourceText) &&
      measurementRestartSpans(event.sourceText).length) {
    event = {...event,kind:"measurement",targetId:null};
  }
  const fields={...event.fields};
  for(const [key,pattern] of [
    ["bays",/\b(\d+(?:\.\d+)?)\s*bays?\b/g],
    ["framing",/\b(2\s*x\s*[46])\b/g],
    ["height",/\b(\d+(?:\.\d+)?)\s*ft\b(?!\s*oc)/g]
  ]) {
    const matches=[...text.matchAll(pattern)];
    if(matches.length===1) fields[key]=key==="framing"?matches[0][1].replace(/\s/g,""):Number(matches[0][1]);
  }
  const spacings = [...text.matchAll(/\b(\d+(?:\.\d+)?)\s*(ft\s*)?oc\b/g)];
  event={...event,fields};
  if (spacings.length !== 1) return event;
  const spacing = spacings[0];
  fields.spacing=Number(spacing[1]);
  if(event.kind==="correction" && /\b(?:now|back\s+to)\s+\d+\s*oc\b/i.test(text) &&
      /\b\d+\s*bays?\b/.test(text) && !/\b(?:actually|correction|make\s+that|i\s+mean)\b/i.test(text)) {
    event={...event,kind:"measurement",targetId:null};
  }
  // A foot unit attached to spacing is not a spoken wall height.
  if (spacing[2] && fields.height === Number(spacing[1]) &&
      !/\b\d+(?:\.\d+)?\s*ft\b/.test(text.replace(spacing[0], ""))) fields.height = null;
  return {...event,fields};
}

// Only previously explicit wall inputs can carry forward within the same area.
// Never inherit bays, dimensions, quantities, sprinklers or material.
export function reliableWallContext(event, previous, gap = "") {
  const countOnlyQuestion = /^Is \d+(?:\.\d+)? a bay count\?/.test(previous?.validationMessage || "");
  return !(event.kind !== "measurement" || !previous || previous.validationMessage && !countOnlyQuestion ||
      !WALLS.includes(event.section) ||
      event.section !== previous.section || !sameWallArea(event,previous) ||
      /\d/.test(normalizeNumbers(gap)) || findVoiceSectionMentions(gap).length);
}

export function selectWallContext(event, items, gap, issueCount) {
  const previous = items.at(-1);
  if (reliableWallContext(event,previous,gap)) return {previous,gap};
  // Returning to a NAMED floor can restore its known wall settings after
  // inspecting an attic. "Same floor" alone after another area is insufficient.
  const floor = floorKey(event.sourceText);
  if (event.kind !== "measurement" || !WALLS.includes(event.section) ||
      !floor || floor !== floorKey(event.area || "") ||
      !/\b(?:back|return|missed|didn['’]t\s+see)\b/i.test(event.sourceText)) return {previous,gap};
  const candidate = [...items].reverse().find(item=>item.section === event.section &&
    item.area === event.area && floorKey(item.area || "") === floor &&
    item.contextIssueCount === issueCount && reliableWallContext(event,item,""));
  return candidate ? {previous:candidate,gap:""} : {previous,gap};
}

export function inheritedWallInputs(event, previous, gap = "") {
  if (!reliableWallContext(event, previous, gap)) return {};
  const source = normalizeNumbers(event.sourceText);
  const result = {};
  for (const key of ["framing", "height", "spacing"]) {
    const value = event.fields[key] ?? previous.fields?.[key];
    if (value == null || previous.fields?.[key] !== value) continue;
    // A doubtful bay total need not erase independently explicit framing,
    // spacing or height. Do not inherit any other unverified provider value.
    if (previous.validationMessage) {
      const prior = normalizeNumbers(previous.originalText);
      const explicit = key === "framing" ? new RegExp(`\\b${value.replace("x","\\s*x\\s*")}\\b`).test(prior) :
        new RegExp(`\\b${value}\\s*${key === "spacing" ? "oc\\b" : "ft\\b(?!\\s*oc)"}`).test(prior);
      if (!explicit) continue;
    }
    const explicitlyHeard = key === "framing" ?
      new RegExp(`\\b${value.replace("x","\\s*x\\s*")}\\b`).test(source) :
      new RegExp(`\\b${value}\\s*${key==="spacing"?"oc\\b":"ft\\b(?!\\s*oc)"}`).test(source);
    if (!explicitlyHeard) result[key] = { value, fromId: previous.id };
  }
  return result;
}

export function dictationEvidenceProblem(event, precedingText = "", inherited = {}, bayReference = false) {
  const text = normalizedMeasurementSource(event.sourceText);
  const f = event.fields;
  const ambiguousRun = text.match(/\b(\d+)\s+and\s+then\s+(\d+)\s*oc\b[\s\S]*?\bgot\s+(\d+)\s+of\s+them\b/i);
  if (ambiguousRun) return `What does ${ambiguousRun[1]} refer to, and is ${ambiguousRun[3]} a bay count? Confirm this measurement and its spacing.`;
  if (event.kind === "correction" && /\bgoing\s+back\s+to\s+\d+\s+now\b/i.test(text)) {
    return "This sounds like spacing for the next wall, not a correction to the previous wall. Confirm which measurement it belongs to.";
  }
  if (event.kind !== "measurement") return null;
  if(event.section==="attic" && /\b(?:bays?|batts?|bats)\b/i.test(text) &&
      !/\b\d+(?:\.\d+)?\s*(?:ft\s*)?x\s*\d+(?:\.\d+)?\b/i.test(text)) {
    return "This attic has bay/batt counts, not length-by-width dimensions. Counts and material notes are retained; confirm the dimensions before calculating attic square footage.";
  }
  if (f.quantity != null && /\bmy\s+count\s+is\s+\d+\b/i.test(text) &&
      /\bunfinished\s+area\b/i.test(`${precedingText.slice(-150)} ${text}`)) {
    return `What does the count ${f.quantity} represent, and what are this unfinished area's dimensions? No area was inferred.`;
  }
  if (unfinishedBasementAmbiguity(event.sourceText, precedingText)) {
    return "Does this unfinished basement measurement describe walls, a ceiling, or another surface? Choose its category; it is not exterior-wall caulk area.";
  }
  if(isUnclassifiedUnfinishedArea(event.sourceText,event.area)) {
    return "What surface does this unfinished area describe? Choose its category; it is not included in wall square footage, caulk or foam.";
  }
  if (event.section === "band joists" && /\b\d+(?:\.\d+)?\s*(?:ft\s*)?x\s*\d+(?:\.\d+)?\b/i.test(text)) {
    return "Are these band-joist lengths or building dimensions? Confirm the lengths; no perimeter or extra dimension was inferred.";
  }
  if (event.section === "band joists" && (f.quantity!=null ||
      /\b\d+\s+(?:of\s+(?:them|those)|(?:(?:band|rim)\s+)?joists?|joisen|joystins|ribbons|pieces?|count)\b|\bcount(?:\s+(?:of|is))?\s*[:=]?\s*\d+/i.test(text))) {
    return "Is this rim/band joist number a piece count or a length in feet? Confirm lengths before applying the existing band-joist rule.";
  }
  if (!WALLS.includes(event.section)) return null;
  const spacing = text.match(/\b(\d+(?:\.\d+)?)\s*(ft\s*)?oc\b/);
  if (spacing && (spacing[2] || ![16,24].includes(Number(spacing[1])))) {
    return `Spacing ${spacing[1]} ${spacing[2] ? "foot" : "inches"} on center is unsupported. Confirm 16 or 24 inches on center for this wall group; no wall area was calculated.`;
  }
  const counts = [...text.matchAll(/\b(?:\d+(?:\.\d+)?\s*bays?|(?:bay\s+count|bays?)\s*(?:of\s*)?\d+(?:\.\d+)?)\b/g)];
  const reference = (bayReference || /\bwalls?\b/i.test(text)) &&
    new RegExp(`\\b(?:(?:got\\s+|another\\s+)?${String(f.bays).replace(".", "\\.")}\\s+(?:of\\s+them|bats)|my\\s+count\\s+is\\s+${String(f.bays).replace(".", "\\.")})\\b`, "i").test(text);
  const finalCount = text.match(/\b(\d+(?:\.\d+)?)\s*[.!?]?\s*$/);
  const ownWallSettings = /\bwalls?\b/i.test(text) && /\b2\s*x\s*[46]\b/.test(text);
  const contextualFinalCount = finalCount && Number(finalCount[1]) === f.bays &&
    (bayReference || ownWallSettings) && /\b\d+\s*oc\b/.test(text) &&
    /\b(?:oc|ft(?:\s+(?:walls?|tall))?|same\s+(?:floor|height))[.,:\s]*$/i.test(text.slice(0,finalCount.index)) &&
    !incidentalCountingSpans(event.sourceText).length;
  if (f.bays != null && !counts.length && !reference && !contextualFinalCount) {
    return `Is ${f.bays} a bay count? State the bay count and spacing for this wall before calculating.`;
  }
  if (f.bays == null && !counts.length && f.framing && f.height != null) {
    return "Which number is the bay count, and what is the spacing for this wall? Unlabeled numbers were not used as bays.";
  }
  if (f.spacing != null && !inherited.spacing) {
    const escaped = String(f.spacing).replace(".", "\\.");
    if (!new RegExp(`\\b${escaped}\\s*oc\\b|\\bgoing\\s+back\\s+to\\s+${escaped}\\s+now\\b`, "i").test(text)) {
      return `Was ${f.spacing} the wall spacing? Confirm the on-center spacing for this item.`;
    }
  }
  return null;
}

// Notes can fall between provider event quotations. Attach them by original
// offsets, never by proximity to a distant attic across another area cue.
export function attachAtticAccessNotes(batch, transcript, events) {
  let cursor = 0;
  const positioned = events.map(event => {
    const start = transcript.indexOf(event.sourceText, cursor);
    cursor = start + event.sourceText.length;
    return { ...event, start, end: cursor };
  });
  for (const match of transcript.matchAll(/\b(?:not\s+accessible|inaccessible|accessible)\b/ig)) {
    const event = positioned.filter(e => e.start <= match.index).at(-1);
    if (!event) continue;
    const item = batch.items.find(i => i.id === (event.kind === "correction" ? event.targetId : event.id));
    if (!item || !["attic","flat roof","cathedral ceiling","garage ceiling","batt ceilings"].includes(item.section) &&
        !/\bceiling\b/i.test(item.area || "")) continue;
    const intervening = transcript.slice(event.end, match.index);
    if (findVoiceSectionMentions(intervening).length) continue;
    (item.accessNotes ||= []).push(match[0]);
  }
  for (const item of batch.items) {
    if (item.section === "garage ceiling") {
      const position = positioned.find(e=>e.id===item.id);
      const prefix = transcript.slice(0,position?.start ?? 0);
      const cues = findVoiceSectionMentions(prefix);
      const cue = cues.at(-1);
      const otherArea = cues.filter(c=>c.section !== "garage ceiling").at(-1);
      if (hasAddOnWords(item.originalText) ||
          cue?.section === "garage ceiling" && hasAddOnWords(prefix.slice(otherArea?.end || 0))) {
        item.optionalAddOn = true;
        item.includeInTakeoff = false;
      }
    }
    const batt = item.originalText.match(/\b(?:batts?|bats)\b/i);
    const battCount = normalizeNumbers(item.originalText).match(/\b(\d+)\s+(?:batts?|bats)\b/i);
    if (item.section && batt) item.materialNotes = [`${battCount ? `${battCount[1]} batts` : "Batts"} (spoken "${batt[0]}"); no R-value or product inferred.`];
    retainDictationMetadata(item);
  }
}

export function retainDictationMetadata(item) {
  if (item.optionalAddOn) Object.assign(item.result.parsed, {
    optionalAddOn:true, includeInTakeoff:item.includeInTakeoff === true
  });
  if (item.accessNotes?.length) item.result.parsed.accessNotes = [...item.accessNotes];
  if (item.materialNotes?.length) item.result.parsed.materialNotes = [...item.materialNotes];
  if (item.inheritedInputs) {
    item.inheritedInputs = Object.fromEntries(Object.entries(item.inheritedInputs)
      .filter(([key, {value}]) => item.result.parsed[key] === value));
  }
  if (item.inheritedInputs && Object.keys(item.inheritedInputs).length) {
    item.result.parsed.inheritedInputs = item.inheritedInputs;
  }
}
