import { findVoiceSectionMentions } from "./voiceBoundaries.js";

export const LEARNABLE_INPUT_FIELDS = [
  "bays", "framing", "spacing", "height", "length", "width", "lengths",
  "slopeFactor", "sprinklers", "quantity", "material"
];
export const CORRECTION_TYPES = [
  "category", "area", "bay_count", "framing", "spacing", "height",
  "dimension", "slope_factor", "sprinkler_status", "quantity", "material"
];

const clone = value => JSON.parse(JSON.stringify(value));
const pickFields = fields => Object.fromEntries(LEARNABLE_INPUT_FIELDS
  .map(key => [key, fields?.[key] ?? (key === "lengths" ? [] : null)]));

export function correctionSnapshot({ section = null, area = null, fields = {} } = {}) {
  return { section: section || null, area: area || null, fields: clone(pickFields(fields)) };
}

export function describeCorrectionSnapshot(snapshot) {
  const f = snapshot?.fields || {};
  return [
    snapshot?.section || "Unassigned",
    snapshot?.area && snapshot.area !== snapshot.section ? snapshot.area : null,
    f.bays != null ? `${f.bays} bays` : null,
    f.framing,
    f.spacing != null ? `${f.spacing}" OC` : null,
    f.height != null ? `${f.height} ft high` : null,
    f.length != null ? `length ${f.length} ft` : null,
    f.width != null ? `width ${f.width} ft` : null,
    f.lengths?.length ? `lengths ${f.lengths.join(", ")} ft` : null,
    f.slopeFactor != null ? `factor ${f.slopeFactor}` : null,
    f.sprinklers != null ? `${f.sprinklers ? "with" : "no"} sprinklers` : null,
    f.quantity != null ? `count ${f.quantity}` : null,
    f.material
  ].filter(value => value != null && value !== "").join(" · ");
}
export function batchItemSnapshot(item) {
  const fields = { ...(item.result?.parsed || item.fields) };
  if (fields.dimensionPairs?.length === 1) [fields.length, fields.width] = fields.dimensionPairs[0];
  if (fields.measurements) fields.lengths = fields.measurements;
  if (fields.slopeFactors?.length === 1) fields.slopeFactor = fields.slopeFactors[0];
  if (/\bsprinklers?\b/i.test(item.text || "") && typeof fields.hasSprinklers === "boolean") fields.sprinklers = fields.hasSprinklers;
  return correctionSnapshot({
    section: item.section,
    area: item.area,
    fields
  });
}

export function correctionTypesBetween(before, after) {
  const types = [];
  if (before.section !== after.section) types.push("category");
  if (before.area !== after.area) types.push("area");
  const mapping = {
    bays: "bay_count",
    framing: "framing",
    spacing: "spacing",
    height: "height",
    length: "dimension",
    width: "dimension",
    lengths: "dimension",
    slopeFactor: "slope_factor",
    sprinklers: "sprinkler_status",
    quantity: "quantity",
    material: "material"
  };
  for (const [field, type] of Object.entries(mapping)) {
    if (JSON.stringify(before.fields[field]) !== JSON.stringify(after.fields[field]) && !types.includes(type)) types.push(type);
  }
  return types;
}

export function makeCorrectionExample(item, before, after, actionId) {
  const original = item.originalInterpreted;
  if (!original || !item.originalText || !actionId || !item.result ||
      item.result.status !== "calculated" || item.result.requiresReview) return null;
  const originalJson = correctionSnapshot(original);
  const beforeJson = correctionSnapshot(before);
  const correctedJson = correctionSnapshot(after);
  const correctionTypes = correctionTypesBetween(beforeJson, correctedJson);
  if (!correctionTypes.length) return null;
  return {
    actionId,
    sourceText: String(item.originalText),
    originalJson,
    beforeJson,
    correctedJson,
    section: correctedJson.section,
    area: correctedJson.area,
    correctionTypes
  };
}

export const correctionSourceKey = value => String(value || "").toLocaleLowerCase()
  .replace(/[’']/g, "'").replace(/\s+/g, " ").replace(/[.,!?;:]+/g, "").trim();
const stable = value => JSON.stringify(value);

function explicitCategory(source, target) {
  const mentions = findVoiceSectionMentions(source).filter(mention => mention.section && !mention.contextualWallArea);
  return mentions.length > 0 && mentions.every(mention => mention.section === target && !mention.ambiguousCategory);
}

function changesFor(example) {
  const before = correctionSnapshot(example.beforeJson || example.originalJson);
  const after = correctionSnapshot(example.correctedJson);
  return {
    ...(before.section !== after.section ? { section:after.section } : {}),
    ...(before.area !== after.area ? { area:after.area } : {}),
    fields:Object.fromEntries(LEARNABLE_INPUT_FIELDS.filter(key => stable(before.fields[key]) !== stable(after.fields[key]))
      .map(key => [key,after.fields[key]]))
  };
}
const sourcePattern = source => correctionSourceKey(source).replace(/\b\d+(?:\.\d+)?\b/g,"#");
const inputShape = fields => LEARNABLE_INPUT_FIELDS.filter(key =>
  fields[key] != null && (!Array.isArray(fields[key]) || fields[key].length)).join(",");
const floorWords = source => correctionSourceKey(source).match(/\b(?:first|second|third|\d+(?:st|nd|rd|th)?)\s*floor\b|\bfloor\s*\d+\b/g)?.join("|") || "";

/**
 * Apply only repeated, exact-source category corrections that are independently
 * supported by an explicit category phrase. All numeric/value changes remain
 * suggestions for the user; examples never become blanket value replacements.
 */
export function applyLearnedCorrections(interpretation, examples = [], enabled = true) {
  const result = clone(interpretation);
  const applied = [];
  const suggestions = [];
  const conflicts = [];
  if (!enabled || !Array.isArray(examples)) return { interpretation: result, applied, suggestions, conflicts };
  const correctedTargets = new Set((result.events || []).filter(event => event.kind === "correction" && event.targetId).map(event => event.targetId));
  for (let index=0; index<(result.events || []).length; index++) {
    if (result.events[index].kind !== "correction" || result.events[index].targetId) continue;
    const previous = result.events.slice(0,index).findLast(event => event.kind === "measurement");
    if (previous) correctedTargets.add(previous.id);
  }

  for (const event of result.events || []) {
    if (event.kind !== "measurement" || correctedTargets.has(event.id)) continue;
    const original = correctionSnapshot({ section: event.section, area: event.area, fields: event.fields });
    const source = correctionSourceKey(event.sourceText);
    const matching = examples.filter(example => {
      if (!example.enabled) return false;
      const saved = correctionSnapshot(example.originalJson);
      if (saved.section !== original.section || saved.area !== original.area) return false;
      if (correctionSourceKey(example.sourceText) === source && stable(saved) === stable(original)) return true;
      const changes = changesFor(example);
      return Object.hasOwn(changes,"section") && !Object.hasOwn(changes,"area") &&
        !Object.keys(changes.fields).length &&
        sourcePattern(example.sourceText) === sourcePattern(event.sourceText) &&
        floorWords(example.sourceText) === floorWords(event.sourceText) &&
        inputShape(saved.fields) === inputShape(original.fields);
    });
    if (!matching.length) continue;

    const outcomes = new Map();
    for (const example of matching) {
      const changes = changesFor(example);
      const proposal = correctionSnapshot({ ...original, ...changes, fields:{ ...original.fields, ...changes.fields } });
      const key = stable(proposal);
      if (!outcomes.has(key)) outcomes.set(key, { correctedJson:proposal, examples:[] });
      outcomes.get(key).examples.push(example);
    }
    if (outcomes.size > 1) {
      conflicts.push({ eventId: event.id, original, alternatives: [...outcomes.values()].map(x => x.correctedJson) });
      continue;
    }
    const [{ correctedJson, examples: matchedExamples }] = outcomes.values();
    const correctionTypes = correctionTypesBetween(original, correctedJson);
    const occurrenceCount = matchedExamples.reduce((sum, example) => sum + Math.max(1, Number(example.occurrenceCount) || 0), 0);
    if (correctionTypes.length === 1 && correctionTypes[0] === "category" &&
        occurrenceCount >= 2 && correctedJson.section !== event.section &&
        explicitCategory(event.sourceText, correctedJson.section)) {
      const previousSection = event.section;
      event.section = correctedJson.section;
      applied.push({
        eventId: event.id, originalSection: previousSection, correctedSection: event.section,
        originalArea: event.area || null, originalFields: original.fields,
        correctedFields: event.fields, exampleCount: occurrenceCount
      });
    } else {
      suggestions.push({
        eventId: event.id,
        exampleId: matchedExamples[0].id,
        originalJson: original,
        correctedJson,
        correctionTypes,
        exampleCount: occurrenceCount
      });
    }
  }
  return { interpretation: result, applied, suggestions, conflicts };
}

