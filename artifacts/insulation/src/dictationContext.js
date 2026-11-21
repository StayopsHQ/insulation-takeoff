import { normalizeNumbers } from "./parser.js";
import { findVoiceSectionMentions } from "./voiceBoundaries.js";
import { hasAddOnWords } from "./takeoffOptions.js";

const WALLS = ["exterior walls", "basement exterior", "party walls", "garage walls"];
const unfinishedBasement = text => /\bbasement(?:['’]s|\s+is)?\s+(?:all\s+)?unfinished\b/i.test(text);
export const unfinishedBasementAmbiguity = (source, precedingText = "") =>
  unfinishedBasement(source) || /^\s*(?:and\s+)?just\s+\d+(?:\.\d+)?\s*x\s*\d+/i.test(normalizeNumbers(source)) &&
    unfinishedBasement(precedingText.slice(-250));

export function spokenWallFields(event) {
  if (!WALLS.includes(event.section)) return event;
  const text = normalizeNumbers(event.sourceText);
  const spacings = [...text.matchAll(/\b(\d+(?:\.\d+)?)\s*(ft\s*)?oc\b/g)];
  if (spacings.length !== 1) return event;
  const spacing = spacings[0];
  const fields = {...event.fields, spacing:Number(spacing[1])};
  // A foot unit attached to spacing is not a spoken wall height.
  if (spacing[2] && fields.height === Number(spacing[1]) &&
      !/\b\d+(?:\.\d+)?\s*ft\b/.test(text.replace(spacing[0], ""))) fields.height = null;
  return {...event,fields};
}

// Only previously explicit wall inputs can carry forward within the same area.
// Never inherit bays, dimensions, quantities, sprinklers or material.
export function reliableWallContext(event, previous, gap = "") {
  return !(event.kind !== "measurement" || !previous || previous.validationMessage ||
      previous.result.requiresReview || !WALLS.includes(event.section) ||
      event.section !== previous.section || (event.area || event.section) !== (previous.area || previous.section) ||
      /\d/.test(normalizeNumbers(gap)) || findVoiceSectionMentions(gap).length);
}

export function inheritedWallInputs(event, previous, gap = "") {
  if (!reliableWallContext(event, previous, gap)) return {};
  const source = normalizeNumbers(event.sourceText);
  const result = {};
  for (const key of ["framing", "height", "spacing"]) {
    const value = event.fields[key];
    if (value == null || previous.fields?.[key] !== value) continue;
    const values = key === "framing" ? value.split("x").map(Number) : [value];
    const heard = (source.match(/\d+(?:\.\d+)?/g) || []).map(Number);
    if (values.some(v => !heard.includes(v))) result[key] = { value, fromId: previous.id };
  }
  return result;
}

// A counted "another ... of them" continues an established bay group; it does
// not announce a new insulation product or replace the preceding measurement.
export function wallBayContinuation(event, previous, gap = "") {
  const source = normalizeNumbers(event.sourceText);
  const count = source.match(/\banother\s+(\d+(?:\.\d+)?)\s+(?:of\s+them|bats)\b/i);
  if (!count || !previous?.fields?.bays || !WALLS.includes(previous.section) ||
      /\b(?:actually|correction|make that|instead|replace)\b/i.test(source) ||
      /\d/.test(normalizeNumbers(gap)) || findVoiceSectionMentions(gap).length ||
      findVoiceSectionMentions(event.sourceText).some(m =>
        m.section && m.section !== previous.section ||
        m.area && m.area !== m.section && m.area !== previous.area)) return {event,matched:false};
  const candidate = {...event,kind:"measurement",section:previous.section,area:previous.area,
    targetId:null,clarification:null};
  if (!reliableWallContext(candidate,previous,gap)) return {event,matched:false};
  const fields = {...event.fields,bays:Number(count[1]),quantity:null,lengths:[]};
  const framing = source.match(/\b2\s*x\s*([46])\b/);
  const height = source.replace(/\b\d+(?:\.\d+)?\s*ft\s*oc\b/g,"").match(/\b(\d+(?:\.\d+)?)\s*ft\b/);
  fields.framing = framing ? `2x${framing[1]}` : fields.framing ?? previous.fields.framing;
  fields.height = height ? Number(height[1]) : fields.height ?? previous.fields.height;
  // Never backfill the first group's spacing from the following group.
  fields.spacing = fields.spacing ?? previous.fields.spacing;
  return {event:spokenWallFields({...candidate,fields}),matched:true};
}

export function dictationEvidenceProblem(event, precedingText = "", inherited = {}, bayReference = false) {
  const text = normalizeNumbers(event.sourceText);
  const f = event.fields;
  const ambiguousRun = text.match(/\b(\d+)\s+and\s+then\s+(\d+)\s*oc\b[\s\S]*?\bgot\s+(\d+)\s+of\s+them\b/i);
  if (ambiguousRun) return `What does ${ambiguousRun[1]} refer to, and is ${ambiguousRun[3]} a bay count? Confirm this measurement and its spacing.`;
  if (event.kind === "correction" && /\bgoing\s+back\s+to\s+\d+\s+now\b/i.test(text)) {
    return "This sounds like spacing for the next wall, not a correction to the previous wall. Confirm which measurement it belongs to.";
  }
  if (event.kind !== "measurement") return null;
  if (unfinishedBasementAmbiguity(event.sourceText, precedingText)) {
    return "Does this unfinished basement measurement describe walls, a ceiling, or another surface? Choose its category; it is not exterior-wall caulk area.";
  }
  if (event.section === "band joists" && /\b\d+(?:\.\d+)?\s*(?:ft\s*)?x\s*\d+(?:\.\d+)?\b/i.test(text)) {
    return "Are these band-joist lengths or building dimensions? Confirm the lengths; no perimeter or extra dimension was inferred.";
  }
  if (event.section === "band joists" && /\b\d+\s+(?:of\s+them|joists?|joisen|pieces?)\b/i.test(text)) {
    return "Is this rim/band joist number a piece count or a length in feet? Confirm lengths before applying the existing band-joist rule.";
  }
  if (!WALLS.includes(event.section)) return null;
  const spacing = text.match(/\b(\d+(?:\.\d+)?)\s*(ft\s*)?oc\b/);
  if (spacing && (spacing[2] || ![16,24].includes(Number(spacing[1])))) {
    return `Spacing ${spacing[1]} ${spacing[2] ? "foot" : "inches"} on center is unsupported. Confirm 16 or 24 inches on center for this wall group; no wall area was calculated.`;
  }
  const counts = [...text.matchAll(/\b(?:\d+(?:\.\d+)?\s*bays?|(?:bay\s+count|bays?)\s*(?:of\s*)?\d+(?:\.\d+)?)\b/g)];
  const reference = (bayReference || /\bwalls?\b/i.test(text)) &&
    new RegExp(`\\b(?:got\\s+|another\\s+)?${String(f.bays).replace(".", "\\.")}\\s+(?:of\\s+them|bats)\\b`, "i").test(text);
  if (f.bays != null && !counts.length && !reference) {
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
    if (!item || !["attic","flat roof","cathedral ceiling"].includes(item.section)) continue;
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
    if (item.section && batt && !item.bayContinuation) item.materialNotes = [`Batts (spoken "${batt[0]}"); no R-value or product inferred.`];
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
