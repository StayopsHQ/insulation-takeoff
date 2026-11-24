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
  return { section: section || null, area: area || null, fields: pickFields(fields) };
}

export function batchItemSnapshot(item) {
  return correctionSnapshot({
    section: item.section,
    area: item.area,
    fields: { ...item.fields, ...item.result?.parsed }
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

const canonicalSource = value => String(value || "").toLocaleLowerCase()
  .replace(/[’']/g, "'").replace(/\s+/g, " ").replace(/[.,!?;:]+/g, "").trim();
const stable = value => JSON.stringify(value);

function explicitCategory(source, target) {
  return findVoiceSectionMentions(source).some(mention => mention.section === target && !mention.contextualWallArea);
}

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

  for (const event of result.events || []) {
    if (event.kind !== "measurement") continue;
    const original = correctionSnapshot({ section: event.section, area: event.area, fields: event.fields });
    const source = canonicalSource(event.sourceText);
    const matching = examples.filter(example => example.enabled &&
      canonicalSource(example.sourceText) === source &&
      stable(correctionSnapshot(example.originalJson)) === stable(original));
    if (!matching.length) continue;

    const outcomes = new Map();
    for (const example of matching) {
      const key = stable(correctionSnapshot(example.correctedJson));
      if (!outcomes.has(key)) outcomes.set(key, { correctedJson: correctionSnapshot(example.correctedJson), examples: [] });
      outcomes.get(key).examples.push(example);
    }
    if (outcomes.size > 1) {
      conflicts.push({ eventId: event.id, original, alternatives: [...outcomes.values()].map(x => x.correctedJson) });
      continue;
    }
    const [{ correctedJson, examples: matchedExamples }] = outcomes.values();
    const correctionTypes = [...new Set(matchedExamples.flatMap(example => example.correctionTypes))];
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

