import {
  wallSquareFeet,
  atticTotals,
  bandJoistTotal,
  slopeSquareFeet,
  rectangleArea
} from "./calculations.js";
import { CATEGORY_PATTERNS, contextualCategoryMentions, explicitCategoryMentions, isUnclassifiedUnfinishedArea } from "./categoryVocabulary.js";
import { hasAddOnWords } from "./takeoffOptions.js";

const NUMBER_WORDS = Object.freeze({
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, "twenty four": 24,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90, hundred: 100
});

const SECTION_PATTERNS = CATEGORY_PATTERNS;

const MATERIAL_PATTERN = /\bR\s*[- ]?\s*(11|13|15|19|20|21|30|38|49)\b/i;
const WALL_SECTIONS = ["exterior walls", "basement exterior", "party walls", "garage walls"];

// A selected section must be a complete known label, not a substring in arbitrary text.
export function normalizeSectionContext(value) {
  const label = String(value ?? "").trim().toLowerCase().replace(/[-_]/g, " ").replace(/\s+/g, " ");
  return SECTION_PATTERNS.find(([, pattern]) => pattern.exec(label)?.[0] === label)?.[0] ?? null;
}

function cleanMaterial(value) {
  const match = String(value || "").match(MATERIAL_PATTERN);
  return match ? `R-${match[1]}` : null;
}

export function normalizeNumbers(input) {
  let text = String(input ?? "").toLowerCase();
  text = text
    .replace(/\b(?:two|2)[\s-]+by[\s-]+(fours|sixes)\b/g, (_, size) => `2 x ${size === "fours" ? 4 : 6}`)
    .replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[-‑](one|two|three|four|five|six|seven|eight|nine)\b/g, "$1 $2")
    .replace(/\b(\d+)\s+(\d+)\s*\/\s*(\d+)\b/g, (_, whole, numerator, denominator) => {
      const divisor = Number(denominator);
      return divisor ? String(Number(whole) + Number(numerator) / divisor) : `${whole} ${numerator}/${denominator}`;
    })
    .replace(/\b(\d+)\s*\/\s*(\d+)\b/g, (_, numerator, denominator) => {
      const divisor = Number(denominator);
      return divisor ? String(Number(numerator) / divisor) : `${numerator}/${denominator}`;
    })
    .replace(/\b(\d+(?:\.\d+)?)\s+and\s+(?:a\s+)?half\b/g, (_, whole) => String(Number(whole) + 0.5))
    .replace(/\b(?:a|one)\s+half\b/g, "0.5");
  const tens = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  text = text.replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\s+(one|two|three|four|five|six|seven|eight|nine)\b/g,
    (_, ten, unit) => String(tens[ten] + NUMBER_WORDS[unit]));
  for (const [word, number] of Object.entries(NUMBER_WORDS).sort((a, b) => b[0].length - a[0].length)) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    text = text.replace(new RegExp(`\\b${escaped}\\b`, "gi"), String(number));
  }
  return text
    .replace(/\b(\d+)\s*[-‑–]\s*point\s*[-‑–]\s*(\d+(?:\s*[-‑–]\s*\d+)*)\b/g,
      (_, whole, digits) => `${whole}.${digits.replace(/[\s\-‑–]/g, "")}`)
    .replace(/\b(\d+)\s+point\s+(\d(?:\s+\d\b)*|\d+)\b/g,
      (_, whole, digits) => `${whole}.${digits.replace(/\s/g, "")}`)
    .replace(/\b(\d+(?:\.\d+)?)\s*[-‑–]\s*(?:by|x|times)\s*[-‑–]\s*(\d+(?:\.\d+)?)\b/g, "$1 x $2")
    .replace(/\b(\d+(?:\.\d+)?)\s+and\s+0\.5\b/g, (_, whole) => String(Number(whole) + 0.5))
    .replace(/\b(\d+(?:\.\d+)?)\s+and\s+(?:a\s+)?half\b/g, (_, whole) => String(Number(whole) + 0.5))
    .replace(/\b(\d+(?:\.\d+)?)\s*[-‑–]\s*(foot|feet|ft|inches?|in)\b/g, "$1 $2")
    .replace(/\b(\d+(?:\.\d+)?)\s*(?:by|x|×|times)\s*(\d+(?:\.\d+)?)\b/g, "$1 x $2")
    .replace(/\b(16|24)\s*(?:inch(?:es)?|in\.?)?\s+or\s+(16|24)\s*(?:inch(?:es)?|in\.?)?\s*(?:(?:on|at)\s+centers?|in\s+the\s+centers?|centers?|o\.?c\.?)\b/g, "$1 oc or $2 oc")
    .replace(/\b(\d+(?:\.\d+)?)\s*[- ]?(?:inch(?:es)?|in\.?)?\s*(?:(?:on|at)\s+centers?|in\s+the\s+centers?|centers?|o\.?c\.?)\b/g, "$1 oc")
    .replace(/\b(?:(?:on|at)\s+centers?|in\s+the\s+centers?)\b/g, "oc")
    .replace(/\bfeet\b|\bfoot\b|\bft\.\b/g, "ft")
    .replace(/(\d+(?:\.\d+)?)\s*['’]/g, "$1 ft");
}

export function detectSection(input) {
  const text = String(input ?? "");
  return SECTION_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ??
    contextualCategoryMentions(text).find(m => m.section)?.section ?? null;
}

export function findSectionMentions(text) {
  const explicit = explicitCategoryMentions(text);
  return [...explicit, ...contextualCategoryMentions(text, explicit)].sort((a,b) => a.start-b.start);
}

function hasUnlabeledSectionChangeCue(text, mentions) {
  const cuePattern = /\b(?:next|another|different|other)\s+(?:area|section|room|space|spot|one)\b|\b(?:switch(?:ing)?|move(?:d|ing)?)\s+(?:over\s+)?to\b|\b(?:moving\s+on\s+to|back\s+to)\b/ig;
  for (const cue of text.matchAll(cuePattern)) {
    const cueEnd = cue.index + cue[0].length;
    if (!mentions.some(mention => mention.start >= cueEnd)) return true;
  }
  return false;
}

function hasUnassignedMeasurement(text) {
  const normalized = normalizeNumbers(text);
  return /\d|\b(?:walls?|bays?|baffles?|joists?|ceilings?|attic|slopes?|garage|sills?|foam|caulk|sprinklers?|feet?|ft|inches?|centers?|r\s*-?\s*\d{2})\b/i.test(normalized);
}

function extractDimensionPairs(text) {
  const pairPattern = /(\d+(?:\.\d+)?)\s*(?:ft\s*)?x\s*(\d+(?:\.\d+)?)(?:\s*ft)?/gi;
  const pairs = [];
  let match;
  while ((match = pairPattern.exec(text)) !== null) {
    pairs.push([Number(match[1]), Number(match[2])]);
  }
  return pairs;
}

function sumPairAreas(pairs) {
  return pairs.reduce((sum, [length, width]) => sum + length * width, 0);
}

function sectionScopedText(text, section) {
  const mentions = findSectionMentions(text);
  // A label at the end of one measurement still owns its preceding inputs.
  if (mentions.length === 1 && mentions[0].section === section) return text;
  const selectedPattern = SECTION_PATTERNS.find(([name]) => name === section)?.[1];
  if (!selectedPattern) return text;
  const selectedMatch = selectedPattern.exec(text);
  if (!selectedMatch) return text;
  const start = selectedMatch.index;
  const contentStart = start + selectedMatch[0].length;
  let end = text.length;
  for (const [name, pattern] of SECTION_PATTERNS) {
    if (name === section) continue;
    const next = pattern.exec(text.slice(contentStart));
    if (next) end = Math.min(end, contentStart + next.index);
  }
  return text.slice(start, end);
}

function parseWall(text, section, result) {
  const framingMatches = [...text.matchAll(/\b2\s*x\s*(4|6)\b/g)];
  const spacingMatches = [...text.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:oc|o\.c\.)\b/g)];
  if (
    new Set(framingMatches.map(match => match[1])).size > 1 ||
    new Set(spacingMatches.map(match => match[1])).size > 1
  ) {
    result.requiresReview = true;
    result.message = "Conflicting framing or spacing details. Review the wall measurement before calculating.";
    return;
  }
  const framing = framingMatches[0];
  const spacing = spacingMatches[0];
  const height = text.match(/\b(8|9|10)\s*ft\b/);
  const bays = text.match(/\b(\d+(?:\.\d+)?)\s*bays?\b/)
    || text.match(/\b(?:bay\s+count|bays?)\s*(?:of\s*)?(\d+(?:\.\d+)?)\b/);
  // Retain explicitly heard fields even before the wall is complete, so a
  // correction can target its bay count without inventing missing dimensions.
  result.parsed = {
    ...result.parsed,
    ...(framing ? { framing: `2x${framing[1]}` } : {}),
    ...(spacing ? { spacing: Number(spacing[1]) } : {}),
    ...(height ? { height: Number(height[1]) } : {}),
    ...(bays ? { bays: Number(bays[1]) } : {})
  };

  if (spacing && ![16, 24].includes(Number(spacing[1]))) {
    result.requiresReview = true;
    result.message = `Spacing ${spacing[1]} inches on center is unsupported. Confirm the spacing for this wall; supported calculation rules are 16 or 24 OC. No wall area was calculated.`;
    return;
  }

  if (framing && spacing && height && bays) {
    const values = {
      framing: `2x${framing[1]}`,
      spacing: Number(spacing[1]),
      height: Number(height[1]),
      bays: Number(bays[1])
    };
    result.parsed = { ...result.parsed, ...values, squareFeet: wallSquareFeet(values) };
    result.status = "calculated";
    result.message = `${result.parsed.squareFeet} sq ft calculated for ${section}.`;
    return;
  }

  const measurementText = framing ? text.replace(/\b2\s*x\s*(?:4|6)\b/, " ") : text;
  const pairs = extractDimensionPairs(measurementText);
  if (pairs.length) {
    const area = sumPairAreas(pairs);
    result.parsed = { ...result.parsed, dimensionPairs: pairs, squareFeet: area };
    result.status = "calculated";
    result.message = `${area} sq ft calculated.`;
    return;
  }

  result.status = "needs_review";
  result.message = "Wall needs complete framing, bay count, height and spacing, or length-by-width dimensions. Nothing is saved until confirmed.";
}

export function parseTranscript(rawTranscript, currentSection = null, currentMaterial = null) {
  const normalizedTranscript = normalizeNumbers(rawTranscript);
  const ambiguous = contextualCategoryMentions(normalizedTranscript, explicitCategoryMentions(normalizedTranscript), normalizeSectionContext(currentSection)).find(m => m.ambiguousCategory);
  const detectedSection = detectSection(normalizedTranscript);
  const wallMeasurement = /\bwalls?\b|\bbays?\b/.test(normalizedTranscript);
  const selectedSection = normalizeSectionContext(currentSection);
  // Generic wall wording cannot distinguish exterior, basement or party walls.
  // An incompatible current section is not reliable context for a wall takeoff.
  const section = detectedSection || (
    wallMeasurement && !WALL_SECTIONS.includes(selectedSection) ? null : selectedSection
  );
  const material = cleanMaterial(normalizedTranscript) || currentMaterial || null;
  const result = {
    rawTranscript: String(rawTranscript ?? ""),
    normalizedTranscript,
    section,
    status: "needs_review",
    requiresReview: false,
    parsed: material ? { material } : {},
    message: "Waiting for the section and measurements."
  };
  if (section === "garage ceiling" && hasAddOnWords(rawTranscript)) {
    Object.assign(result.parsed, {optionalAddOn:true, includeInTakeoff:false});
  }
  if(isUnclassifiedUnfinishedArea(rawTranscript)) {
    result.section=null;
    result.requiresReview=true;
    const pairs=extractDimensionPairs(normalizedTranscript);
    if(pairs.length===1) {
      result.parsed.unclassifiedArea=rectangleArea(pairs[0]);
      result.parsed.dimensionPairs=pairs;
    }
    result.message=`What surface does this unfinished area describe? Choose its category; it is not wall or caulk area.${pairs.length===1?` Spoken dimensions give ${result.parsed.unclassifiedArea} SF, excluded from confirmed totals.`:""}`;
    return result;
  }

  if (ambiguous) {
    result.section = null;
    result.requiresReview = true;
    result.message = ambiguous.reason;
    return result;
  }

  if (!section) {
    result.message = wallMeasurement
      ? "Choose the wall section: Exterior Walls, Basement Exterior, or Party Walls, then process this transcript again."
      : "Section not recognized. Choose a section before accepting this entry.";
    return result;
  }

  if (section === "baffles") {
    const baffleMatch = normalizedTranscript.match(/\b(\d+(?:\.\d+)?)\s*baffles?\b/i)
      || normalizedTranscript.match(/\bbaffles?\s*(\d+(?:\.\d+)?)\b/i);
    if (!baffleMatch) {
      result.message = "Baffle entry needs a piece count, for example: 16 baffles.";
      return result;
    }
    const quantity = Number(baffleMatch[1]);
    result.parsed = { material: "Baffles", quantity, unit: "pieces" };
    result.status = "calculated";
    result.message = `${quantity} baffles recorded as pieces.`;
    return result;
  }

  if (WALL_SECTIONS.includes(section)) {
    parseWall(sectionScopedText(normalizedTranscript, section), section, result);
    return result;
  }

  if (section === "band joists") {
    if (/\b\d+(?:\.\d+)?\s*(?:ft\s*)?x\s*\d+(?:\.\d+)?\b/i.test(normalizedTranscript)) {
      result.requiresReview = true;
      result.message = "Are these band-joist lengths or building dimensions? Confirm the lengths; no perimeter or extra dimension was inferred.";
      return result;
    }
    if (/\b\d+\s+(?:of\s+(?:them|those)|(?:(?:band|rim)\s+)?joists?|joisen|joystins|ribbons|pieces?|count)\b|\bcount(?:\s+(?:of|is))?\s*[:=]?\s*\d+/i.test(normalizedTranscript)) {
      result.requiresReview = true;
      result.message = "Is this a rim/band joist piece count or a length in feet? The band-joist rule needs lengths; no length was inferred from a count.";
      return result;
    }
    const measurementText = normalizedTranscript.replace(/\bR\s*[- ]?\s*(11|13|15|19|20|21|30|38|49)\b/ig, " ");
    const numbers = (measurementText.match(/\d+(?:\.\d+)?/g) || []).map(Number);
    const measurements = numbers;
    if (!measurements.length) {
      result.message = "Section and material saved. Waiting for band-joist measurements.";
      return result;
    }
    result.parsed = { ...result.parsed, measurements, squareFeet: bandJoistTotal(measurements) };
    result.status = "calculated";
    result.message = `${result.parsed.squareFeet} sq ft calculated.`;
    return result;
  }

  if (section === "attic") {
    const hasSprinklers = (
      /\b(?:with|has)\s+sprinklers?\b/.test(normalizedTranscript) ||
      /\bsprinkler\s+insulation\b/.test(normalizedTranscript)
    ) && !/\b(?:without|no)\s+sprinklers?\b/.test(normalizedTranscript);
    const pairs = extractDimensionPairs(normalizedTranscript);
    if (!pairs.length) {
      result.message = "Attic section saved. Waiting for length-by-width measurements.";
      return result;
    }
    const totals = atticTotals(pairs, hasSprinklers);
    result.parsed = { ...result.parsed, dimensionPairs: pairs, hasSprinklers, ...totals };
    result.status = "calculated";
    result.message = `${totals.area} sq ft attic area calculated.`;
    return result;
  }

  if (section === "slopes") {
    const matches = [...normalizedTranscript.matchAll(/(\d+(?:\.\d+)?)\s*(?:ft\s*)?x\s*(\d+(?:\.\d+)?)(?:\s*ft)?(?:\s*(?:x|by|times)\s*(\d+(?:\.\d+)?))?/gi)];
    if (!matches.length) {
      result.message = "Slope needs length and width; no missing dimension was guessed.";
      return result;
    }
    const dimensionPairs = [];
    const slopeFactors = [];
    for (let index = 0; index < matches.length; index += 1) {
      const match = matches[index];
      const suffix = normalizedTranscript.slice(match.index + match[0].length, matches[index + 1]?.index ?? normalizedTranscript.length);
      const statedFactor = suffix.match(/\b(?:with\s+(?:a\s+)?(1\.25|1(?:\.0+)?)\s+factor|factor\s*(?:of\s*)?(1\.25|1(?:\.0+)?)|(1\.25|1(?:\.0+)?)\s+factor)\b/i);
      const noFactor = /\b(?:no\s+(?:slope\s+)?factor|without\s+(?:a\s+)?factor)\b/i.test(suffix);
      const factor = match[3] ? Number(match[3]) : statedFactor ? Number(statedFactor[1] || statedFactor[2] || statedFactor[3]) : noFactor ? 1 : null;
      if ((factor != null && ![1, 1.25].includes(factor)) ||
          (noFactor && factor !== 1) ||
          (/\bfactor\b/i.test(suffix) && !statedFactor && !match[3] && !noFactor)) {
        result.requiresReview = true;
        result.message = "Review the stated slope factor. Only the explicitly confirmed 1.25 factor is supported.";
        return result;
      }
      dimensionPairs.push([Number(match[1]), Number(match[2])]);
      slopeFactors.push(factor);
    }
    const squareFeet = dimensionPairs.reduce((sum, pair, index) => sum + slopeSquareFeet(pair[0], pair[1], slopeFactors[index] ?? 1), 0);
    result.parsed = { ...result.parsed, dimensionPairs, slopeFactors, squareFeet };
    result.status = "calculated";
    result.message = `${squareFeet} sq ft calculated${slopeFactors.includes(1.25) ? " using the explicitly stated 1.25 factor" : slopeFactors.includes(1) ? " with no factor (multiplier 1)" : ""}.`;
    return result;
  }

  const pairs = extractDimensionPairs(normalizedTranscript);
  if (pairs.length) {
    const area = sumPairAreas(pairs);
    result.parsed = { ...result.parsed, dimensionPairs: pairs, squareFeet: area };
    result.status = "calculated";
    result.message = `${area} sq ft calculated.`;
    return result;
  }

  result.message = `Entry saved under ${section}; waiting for measurements or a configured quantity rule.`;
  return result;
}

export function parseTranscriptAreas(rawTranscript, currentSection = null, currentMaterial = null) {
  const transcript = String(rawTranscript ?? "");
  const mentions = findSectionMentions(transcript);
  const leadingText = mentions.length ? transcript.slice(0, mentions[0].start) : "";
  const distinctSections = new Set(mentions.map(mention => mention.section));
  const selectedSection = normalizeSectionContext(currentSection);
  const hasLeadingMeasurement = hasUnassignedMeasurement(leadingText);

  if (hasUnlabeledSectionChangeCue(transcript, mentions)) {
    return {
      entries: [],
      clarificationRequired: true,
      message: "I couldn't identify the section after the area change. Edit the transcript to name it before processing."
    };
  }

  const needsInitialArea = hasLeadingMeasurement && selectedSection !== mentions[0]?.section;
  if (distinctSections.size < 2 && !needsInitialArea) {
    return {
      entries: [parseTranscript(transcript, currentSection, currentMaterial)],
      clarificationRequired: false
    };
  }

  let leadingEntry = null;
  if (hasLeadingMeasurement && !selectedSection) {
    return {
      entries: [],
      clarificationRequired: true,
      message: "Some measurements come before the first clearly named section. Edit the transcript to identify their section before processing."
    };
  }
  if (hasLeadingMeasurement) {
    leadingEntry = parseTranscript(leadingText.trim(), selectedSection, currentMaterial);
    if (!leadingEntry.section || (leadingEntry.status !== "calculated" && !leadingEntry.requiresReview)) {
      return {
        entries: [],
        clarificationRequired: true,
        message: "Some measurements come before the first clearly named section. Edit the transcript to identify their section before processing."
      };
    }
  }

  const boundaries = mentions.filter((mention, index) =>
    index === 0 || mention.section !== mentions[index - 1].section
  );
  const leadingJoinsFirst = leadingEntry?.section === mentions[0]?.section;
  const entries = boundaries.map((mention, index) => {
    const start = index === 0 && leadingJoinsFirst ? 0 : mention.start;
    const end = boundaries[index + 1]?.start ?? transcript.length;
    return parseTranscript(transcript.slice(start, end).trim(), mention.section, currentMaterial);
  });
  if (leadingEntry && !leadingJoinsFirst) entries.unshift(leadingEntry);

  const incomplete = entries.find(entry =>
    !entry.section || (entry.status !== "calculated" && !entry.requiresReview)
  );
  if (incomplete) {
    return {
      entries,
      clarificationRequired: true,
      message: incomplete.message || "Review the transcript so every named section has a measurement before processing."
    };
  }

  return {
    entries,
    clarificationRequired: false,
    message: `${entries.length} clearly named section entries are ready to add.`
  };
}