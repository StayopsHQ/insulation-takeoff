import { validateShape, INPUT_FIELDS } from "./interpretationContract.js";
import { normalizeNumbers, parseTranscript } from "./parser.js";
import { findVoiceSectionMentions } from "./voiceBoundaries.js";
import { isBareSectionAnnouncement, removeBareAnnouncements } from "./reviewAnnouncements.js";
import { splitCollapsedInlineCorrections } from "./inlineCorrectionEvents.js";
import { contextualCategoryMentions, explicitCategoryMentions, isUnclassifiedUnfinishedArea } from "./categoryVocabulary.js";
import { rectangleArea } from "./calculations.js";
import { attachAtticAccessNotes, dictationEvidenceProblem, inheritedWallInputs, reliableWallContext, selectWallContext, unfinishedBasementAmbiguity, spokenWallFields, spokenCountFields } from "./dictationContext.js";
import { incidentalCountingSpans, maskCountingSpeech, isIncidentalCountingEvent, correctedBaySource, correctBayFalseStart, normalizedMeasurementSource, measurementRestartSpans } from "./countingSpeech.js";
import { recordingLabels, isRecordingLabelEvent } from "./dictationMetadata.js";
import { splitWallFlowEvents } from "./wallFlowEvents.js";
import { correctionSnapshot } from "./correctionLearning.js";

const wallSections = ["exterior walls", "basement exterior", "party walls", "garage walls"];
const REVIEW_RULES_VERSION=3;
const numberTokens = text => (normalizedMeasurementSource(maskCountingSpeech(text,
  [...incidentalCountingSpans(text),...recordingLabels(text).spans]))
  .replace(/\b\d+(?:st|nd|rd|th)\b/gi, "").match(/\d+(?:\.\d+)?/g) || []).map(Number);

export function measurementText(section, f) {
  const words = [section || ""];
  // Material is passed separately; Band Joists must never count R-values as lengths.
  if (f.bays != null) words.push(`${f.bays} bays`);
  if (f.framing) words.push(f.framing);
  if (f.spacing != null) words.push(`${f.spacing} oc`);
  if (f.height != null) words.push(`${f.height} ft`);
  if (f.length != null && f.width != null) words.push(`${f.length} by ${f.width}`);
  if (f.lengths.length) words.push(f.lengths.join(" and "));
  if (f.slopeFactor != null) words.push(f.slopeFactor === 1 ? "no factor" : `with a ${f.slopeFactor} factor`);
  if (f.sprinklers != null) words.push(f.sprinklers ? "with sprinklers" : "no sprinklers");
  if (f.quantity != null) words.push(`${f.quantity} ${section === "baffles" ? "baffles" : "count"}`);
  return words.join(" ");
}

function measurementResult(text, section, fields, material, problem) {
  if (!problem) return parseTranscript(text, section, material);
  // Retain extracted inputs for editing, but do not calculate ungrounded ones.
  return {
    rawTranscript: text, normalizedTranscript: normalizeNumbers(text), section,
    status: "needs_review", requiresReview: true, message: problem,
    parsed: { ...(material ? {material} : {}),
      ...Object.fromEntries(Object.entries(fields).filter(([,v]) => v != null && (!Array.isArray(v) || v.length))) }
  };
}

function fieldProblem(event, source, previousSection = null, inherited = {}) {
  const f = event.fields;
  if(wallSections.includes(event.section)) {
    const spacings=[...normalizedMeasurementSource(source).matchAll(/\b(\d+(?:\.\d+)?)\s*(?:ft\s*)?oc\b/g)];
    if(new Set(spacings.map(m=>m[1])).size>1) return "Conflicting wall spacing remains in this item. Choose the spacing for this measurement.";
  }
  const ambiguous = contextualCategoryMentions(source, explicitCategoryMentions(source), previousSection).find(m => m.ambiguousCategory);
  if (ambiguous) return ambiguous.reason;
  const numbers = numberTokens(source);
  if ([f.bays, f.spacing, f.height, f.length, f.width, f.quantity, ...f.lengths].some(v => v != null && v <= 0)) return "Review the zero or negative measurement; no positive value was guessed.";
  const values = [f.bays, f.spacing, f.height, f.length, f.width, f.quantity, ...f.lengths,
    ...(f.framing ? f.framing.split("x").map(Number) : []),
    ...(f.material ? numberTokens(f.material) : [])].filter(v => v != null);
  const inheritedValues = Object.values(inherited).flatMap(({value}) => typeof value === "string" ? value.split("x").map(Number) : [value]);
  const localOnly = [f.bays, f.length, f.width, f.quantity, ...f.lengths, ...(f.material ? numberTokens(f.material) : [])].filter(v => v != null);
  if (localOnly.some(value => !numbers.includes(value)) ||
      values.some(value => !numbers.includes(value) && !inheritedValues.includes(value))) return "An extracted value is not supported by this item's original words. Check this item.";
  if (event.kind === "measurement") {
    const extracted = [...values, ...(f.slopeFactor == null ? [] : [f.slopeFactor])];
    if (numbers.some(value => !extracted.includes(value))) return "Some spoken numbers are missing from this measurement's extracted inputs. Review this item.";
    if (event.section === "band joists") {
      const lengths = [...f.lengths];
      const spoken = numberTokens(f.material ? source.replace(/\bR\s*[- ]?\s*\d+\b/i, "") : source);
      if (spoken.length !== lengths.length) return "Some band-joist lengths were combined or omitted. Review this item.";
    }
    const pairs = normalizeNumbers(source).match(/\d+(?:\.\d+)?\s*(?:ft\s*)?x\s*\d+(?:\.\d+)?/g) || [];
    if (!wallSections.includes(event.section) && event.section !== "band joists" && pairs.length > 1) return "Separate dimensions were combined into this item. Retry interpretation before confirming.";
  }
  if (f.slopeFactor != null && !(f.slopeFactor === 1 && /\b(?:no|without)\b/i.test(source)) && !numbers.includes(f.slopeFactor)) return "The slope factor was not explicitly heard.";
  const explicitlyBlown = event.section === "attic" && /\ball\s+(?:can\s+be\s+)?blown\b/i.test(source) && !/\bsprinklers?\b/i.test(source);
  if (f.sprinklers != null && !/\bsprinklers?\b/i.test(source) && !explicitlyBlown) return "Sprinkler status was not explicitly heard.";
  const noSprinklers = /\b(?:no|without)\s+sprinklers?\b/i.test(source) || explicitlyBlown;
  if (f.sprinklers === true && noSprinklers || f.sprinklers === false && !noSprinklers) return "Review the stated sprinkler status.";
  if (f.material && !/^R-(11|13|15|19|20|21|30|38|49)$/i.test(f.material)) return "Choose the material; the extracted material is unsupported.";
  if (f.slopeFactor != null && event.section !== "slopes") return "A slope factor belongs only to a slope.";
  if (f.lengths.length && event.section !== "band joists") return "Listed lengths require the correct measurement section.";
  if (f.quantity != null && event.section !== "baffles") return "This quantity has no confirmed calculation rule.";
  if ((f.bays != null || f.framing || f.spacing != null || f.height != null) && !wallSections.includes(event.section)) return "Wall inputs were assigned to a different section.";
  const mentions = findVoiceSectionMentions(source).filter(m => !m.contextualWallArea && m.section);
  if (mentions.some(m => m.section !== event.section)) return "This item's source includes another area. Review this boundary.";
  if (event.kind === "measurement" && (correctedBaySource(source).match(/\b\d+(?:\.\d+)?\s*bays?\b/g) || []).length > 1) return "More than one wall count was returned in this item. Retry interpretation or correct this row.";
  return null;
}

export function interpretedVoiceBatch(transcript, data, material = null, usage = null) {
  validateShape(data);
  const modelInputs = new Map(data.events.filter(event => event.kind === "measurement").map(event =>
    [event.id,correctionSnapshot({ section:event.section,area:event.area,fields:event.fields })]));
  data = splitWallFlowEvents(data);
  data = splitCollapsedInlineCorrections(data);
  data = {...data, events:data.events.map(spokenWallFields).map(spokenCountFields)};
  validateShape(data);
  const batch = { sourceText: transcript, boundaryVersion: 2, reviewRulesVersion:REVIEW_RULES_VERSION, interpreter: "gpt", items: [], issues: [], metadata: {}, usage };
  const jobs = [...transcript.matchAll(/\b(?:start\s+)?job\s*(?:number\s*|#\s*)?(\d+)\b/ig)].map(m => m[1]);
  batch.metadata = { jobNumbers: [...new Set(jobs)], ...(jobs.length === 1 ? { jobNumber: jobs[0] } : {}) };
  const recording = recordingLabels(transcript);
  if (recording.labels.length) batch.metadata.recordingLabels = recording.labels;
  if (data.jobNumber && !jobs.includes(data.jobNumber)) throw new Error("Unverified job metadata.");
  let cursor = 0;
  let previousEventEnd = 0;
  const countingSpans = incidentalCountingSpans(transcript);
  const nonMeasurementSpans = [...countingSpans,...recording.spans,...measurementRestartSpans(transcript)];
  const seen = new Set();
  const addIssue = (event, reason, ids = []) => batch.issues.push({
    id: `issue-${batch.issues.length}`, text: event.sourceText, reason,
    section: event.section, candidateIds: ids, resolved: false
  });
  for (let event of data.events) {
    const start = transcript.indexOf(event.sourceText, cursor);
    if (start < 0 || !event.id || seen.has(event.id)) throw new Error("Invalid event source, order, or ID.");
    cursor = start + event.sourceText.length;
    seen.add(event.id);
    if (isRecordingLabelEvent(event.sourceText,start,recording.spans)) {
      previousEventEnd = cursor;
      continue;
    }
    if (isIncidentalCountingEvent(event.sourceText,start,countingSpans)) {
      (batch.ignoredCounting ||= []).push(event.sourceText);
      previousEventEnd = cursor;
      continue;
    }
    if (event.kind !== "correction" && isBareSectionAnnouncement(event.sourceText)) {
      (batch.ignoredAnnouncements ||= []).push(event.sourceText);
      continue;
    }
    const recoverWall = wallSections.includes(event.section) &&
      ["clarification","measurement"].includes(event.kind) &&
      !/\?|\b(?:maybe|perhaps|possibly|unclear|not\s+sure|or|actually|correction|make\s+that|i\s+mean)\b/i.test(event.sourceText) &&
      (normalizeNumbers(event.sourceText).match(/\b\d+(?:\.\d+)?\s*bays?\b/g)||[]).length===1;
    // A clarification is still an individually reviewable measurement when
    // its explicit inputs can be checked; do not let its label erase context.
    const atticCounts = event.section==="attic" && /\b(?:bays?|batts?|bats)\b/i.test(event.sourceText);
    const structuredQuestion=atticCounts || event.section==="band joists" && event.fields.quantity!=null ||
      isUnclassifiedUnfinishedArea(event.sourceText,event.area) ||
      wallSections.includes(event.section) && ["bays","framing","height","spacing"].some(key=>event.fields[key]!=null);
    if(recoverWall || event.kind==="clarification" && structuredQuestion) event={...event,kind:"measurement"};
    const {previous,gap} = selectWallContext(event,batch.items,
      maskCountingSpeech(transcript,nonMeasurementSpans).slice(previousEventEnd,start),batch.issues.length);
    if(previous && reliableWallContext(event,previous,gap)) event={...event,area:previous.area};
    event = correctBayFalseStart(event,previous,previous?.contextIssueCount === batch.issues.length && reliableWallContext(event,previous,gap));
    const inherited = previous?.contextIssueCount === batch.issues.length ? inheritedWallInputs(event, previous, gap) : {};
    if(Object.keys(inherited).length) {
      event={...event,fields:{...event.fields,...Object.fromEntries(Object.entries(inherited).map(([key,{value}])=>[key,value]))}};
    }
    const bayReference = previous?.contextIssueCount === batch.issues.length &&
      previous.fields?.bays != null &&
      (reliableWallContext(event, previous, gap) ||
        previous.section === event.section && (previous.area || previous.section) === (event.area || event.section) &&
        /^Spacing .*unsupported/.test(previous.result.message) &&
        /\b(?:bays?|walls?[\s\S]*\d+\s+of\s+them)\b/i.test(normalizeNumbers(previous.originalText)) &&
        !/\d/.test(normalizeNumbers(gap)) && !findVoiceSectionMentions(gap).length);
    const contextProblem = dictationEvidenceProblem({...event,sourceText:correctedBaySource(event.sourceText)}, transcript.slice(0, start), inherited, bayReference);
    let problem = contextProblem || fieldProblem(event, event.sourceText, previous?.section, inherited);
    if(recoverWall && !problem) {
      const checked=parseTranscript(measurementText(event.section,event.fields),event.section,event.fields.material || material);
      if(checked.status==="calculated" && !checked.requiresReview) event={...event,clarification:null};
    }
    previousEventEnd = cursor;
    if (event.kind === "clarification") {
      addIssue(event, event.clarification || "Clarify this part of the recording.");
      continue;
    }
    if (event.kind === "correction") {
      let target = batch.items.find(item => item.id === event.targetId);
      // Only a short, field-specific inline height correction can use adjacency.
      // Explicit targets and named area changes must never be guessed across.
      const inlineHeight = !event.targetId && event.fields.height != null &&
        /^(?:actually|correction|i mean)\b/i.test(event.sourceText.trim()) &&
        /^(?:actually|correction|i mean)[,\s]*(?:it['’]s|it is|make (?:that|it))?\s*\d+(?:\.\d+)?\s*ft\s*(?:walls?|height)?[.!]?\s*$/i.test(normalizeNumbers(event.sourceText)) &&
        Object.entries(event.fields).every(([key, value]) => key === "height" || value == null || Array.isArray(value) && !value.length);
      const previous = batch.items.at(-1);
      if (inlineHeight && previous && wallSections.includes(previous.section) &&
          (!event.section || event.section === previous.section) &&
          (!event.area || event.area === previous.area || event.area === previous.section) &&
          !findVoiceSectionMentions(transcript.slice(transcript.indexOf(previous.originalText) + previous.originalText.length, start)).length) {
        target = previous;
        problem = fieldProblem({ ...event, section: target.section }, event.sourceText);
      }
      const scopeMatches = target && (inlineHeight && target === previous ||
        target.section === event.section && (target.area || target.section) === (event.area || event.section));
      const changed = Object.entries(event.fields).filter(([, value]) => value != null && (!Array.isArray(value) || value.length));
      if (problem || event.clarification || !scopeMatches || !changed.length) {
        addIssue(event, problem || event.clarification || "Choose the earlier measurement this correction belongs to.", target ? [target.id] : []);
        continue;
      }
      const previousText = target.text;
      const fields = { ...target.fields, ...Object.fromEntries(changed) };
      target.fields = fields;
      target.text = measurementText(target.section, fields);
      target.result = measurementResult(target.text, target.section, fields, fields.material || target.material, target.validationMessage);
      if (target.validationMessage) {
        target.result.status = "needs_review";
        target.result.requiresReview = true;
        target.result.message = target.validationMessage;
      }
      target.corrections.push({ utterance: event.sourceText, previousText, finalText: target.text, targetId: target.id, section: target.section });
      continue;
    }
    if (event.targetId) throw new Error("A measurement cannot overwrite a target.");
    const unclassifiedUnfinished=isUnclassifiedUnfinishedArea(event.sourceText,event.area);
    const section = unclassifiedUnfinished || unfinishedBasementAmbiguity(event.sourceText, transcript.slice(0, start)) ? null : event.section;
    const text = measurementText(section, event.fields);
    const validationMessage = problem || event.clarification || (!section ? "Choose the section for this measurement." : null);
    const item = {
      id: event.id, section, area: event.area, fields: event.fields, inheritedInputs: inherited, contextIssueCount: batch.issues.length,
      material: event.fields.material || material, text, originalText: event.sourceText,
      corrections: [], saved: false, result: measurementResult(text, section, event.fields, event.fields.material || material, validationMessage)
    };
    if (problem || event.clarification || !section) {
      item.validationMessage = problem || event.clarification || "Choose the section for this measurement.";
      item.result.status = "needs_review";
      item.result.requiresReview = true;
      item.result.message = problem || event.clarification || "Choose the section for this measurement.";
    }
    if(unclassifiedUnfinished && event.fields.length!=null && event.fields.width!=null) {
      const pair=[event.fields.length,event.fields.width];
      const escaped=pair.map(n=>String(n).replace(".","\\."));
      if(new RegExp(`\\b${escaped[0]}\\s*(?:ft\\s*)?x\\s*${escaped[1]}\\b`).test(normalizeNumbers(event.sourceText))) {
        item.result.parsed.unclassifiedArea=rectangleArea(pair);
        item.result.message+=` Spoken dimensions give ${item.result.parsed.unclassifiedArea} SF; this area is not included in confirmed totals.`;
      }
    }
    batch.items.push(item);
  }
  // Catch silent omissions: numeric measurement speech may not disappear from review.
  let consumed = transcript;
  for (const event of data.events) consumed = consumed.replace(event.sourceText, " ".repeat(event.sourceText.length));
  consumed = maskCountingSpeech(consumed,nonMeasurementSpans);
  consumed = consumed.replace(/\b\d+(?:st|nd|rd|th)\s+floor\b/ig," ");
  consumed = consumed.replace(/\b(?:start\s+)?job\s*(?:number\s*|#\s*)?\d+\b/ig, " ");
  if (/\d/.test(normalizeNumbers(consumed))) {
    addIssue({ sourceText: consumed.trim(), section: null }, "Some numeric speech was not assigned. Review these words before confirming.");
  }
  attachAtticAccessNotes(batch, transcript, data.events);
  for (const item of batch.items) {
    if (!item.originalInterpreted) {
      item.originalInterpreted = modelInputs.get(item.id) ||
        correctionSnapshot({ section:item.section, area:item.area, fields:item.fields });
    }
  }
  return removeBareAnnouncements(batch);
}

// Recheck untouched, unsaved cached reviews locally after a rules update.
// No provider request, no new transcription, and no automatic save.
export function refreshInterpretedReview(batch, material=null) {
  if(!batch || batch.interpreter!=="gpt" || batch.reviewRulesVersion===REVIEW_RULES_VERSION ||
      batch.validationBlocked || batch.items.some(i=>i.saved || i.learningCategoryNeedsChoice || i.learnedCorrection || i.learningSuggestion || i.learningCaptures?.length || i.corrections?.some(c=>c.utterance==="Edited during review")) ||
      batch.issues.some(i=>i.resolved || i.candidateIds?.length)) return batch;
  const empty=()=>Object.fromEntries(Object.keys(INPUT_FIELDS.properties).map(k=>[k,k==="lengths"?[]:null]));
  const inputs=parsed=>{
    const fields=empty();
    for(const key of Object.keys(fields)) if(parsed?.[key]!=null) fields[key]=parsed[key];
    if(parsed?.dimensionPairs?.length===1) [fields.length,fields.width]=parsed.dimensionPairs[0];
    if(parsed?.measurements) fields.lengths=parsed.measurements;
    return fields;
  };
  try {
    const events=[];
    let cursor=0, serial=0;
    for(const item of batch.items) {
      const start=batch.sourceText.indexOf(item.originalText,cursor);
      if(start<0) return batch;
      cursor=start+item.originalText.length;
      events.push({start,event:{id:item.id,kind:"measurement",section:item.section,area:item.area || null,
        sourceText:item.originalText,targetId:null,fields:{...empty(),...item.fields},clarification:item.validationMessage || null}});
      for(const c of item.corrections || []) {
        const position=batch.sourceText.indexOf(c.utterance,cursor);
        if(position<0 || !c.previousText || !c.finalText) return batch;
        const before=inputs(parseTranscript(c.previousText,item.section).parsed);
        const after=inputs(parseTranscript(c.finalText,item.section).parsed);
        const fields=empty();
        for(const key of Object.keys(fields)) if(JSON.stringify(before[key])!==JSON.stringify(after[key])) fields[key]=after[key];
        events.push({start:position,event:{id:`${item.id.slice(0,50)}-cached-correction-${serial++}`,kind:"correction",
          section:item.section,area:item.area || null,sourceText:c.utterance,targetId:item.id,fields,clarification:null}});
      }
    }
    for(const issue of batch.issues) {
      const start=batch.sourceText.indexOf(issue.text);
      if(start<0) return batch;
      const section=issue.section || null;
      events.push({start,event:{id:`cached-question-${serial++}`,kind:"clarification",section,area:section,
        sourceText:issue.text,targetId:null,fields:inputs(parseTranscript(issue.text,section).parsed),clarification:issue.reason}});
    }
    events.sort((a,b)=>a.start-b.start);
    if(events.some((e,i)=>i && e.start<events[i-1].start+events[i-1].event.sourceText.length)) return batch;
    const checked=interpretedVoiceBatch(batch.sourceText,{jobNumber:batch.metadata?.jobNumber || null,
      events:events.map(e=>e.event)},material,batch.usage);
    return {...batch,...checked};
  } catch {
    // Ambiguous old shapes retain their original editable review intact.
    return batch;
  }
}
