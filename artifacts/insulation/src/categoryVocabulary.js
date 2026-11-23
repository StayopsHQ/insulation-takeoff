// One vocabulary for the local parser, boundary detector and GPT instructions.
// Aliases identify inputs only; they never supply dimensions or formulas.
export function isUnclassifiedUnfinishedArea(source, area = "") {
  return /\bunfinished\s+(?:area|space|portion)\b/i.test(`${source} ${area}`) &&
    !/\b(?:walls?|bays?|ceilings?|attics?|roofs?|slopes?)\b/i.test(source);
}

export const CATEGORY_VOCABULARY = [
  { section: "basement exterior", aliases: ["basement exterior walls", "exterior basement", "basement outside walls", "bsmt ext walls"],
    pattern: /\b(?:(?:basement|bsmt)\s+(?:exterior|external|outside|ext\.?)|exterior\s+(?:basement|bsmt))(?:\s+walls?)?\b/i },
  { section: "exterior walls", aliases: ["exterior wall", "outside walls", "external walls", "ext walls"],
    pattern: /\b(?:exterior|external|outside|ext\.?)\s+walls?\b/i },
  { section: "party walls", aliases: ["party wall", "shared walls", "demising wall", "common walls"],
    pattern: /\b(?:party|shared|demising|common)\s+walls?\b/i },
  { section: "band joists", aliases: ["band joist", "band joists", "banjoist", "banjoists", "rim joist", "rim joists", "band joice", "BJ", "B.J.", "bee jay"],
    contextualAliases: ["bands", "band", "joists", "joist", "joisen", "joystins", "ribbons"],
    pattern: /\b(?:(?:band|rim)[ -]+(?:joists?|joices?)|banjoists?|b\s*\.?\s*j|bee\s+jay)\b\.?/i },
  { section: "attic", aliases: ["attic", "attics", "attic space", "roof space", "sprinkler insulation"],
    pattern: /\b(?:attics?|roof\s+space|sprinkler\s+insulation)\b/i },
  { section: "batt ceilings", aliases: ["batt ceiling", "batt ceilings", "bat ceiling", "bats ceilings", "CA flat", "CAFLAT"],
    contextualAliases: ["batts", "bats"],
    pattern: /\b(?:(?:batts?|bats?)\s+ceilings?|ca\s*flat)\b/i },
  { section: "baffles", aliases: ["baffle", "baffles", "baffels"],
    pattern: /\b(?:baffles?|baffels)\b/i },
  { section: "slopes", aliases: ["slope", "slopes", "sloped ceiling", "slanted ceiling", "slope ceiling"],
    pattern: /\b(?:slop(?:e|es|ed)(?:\s+ceilings?)?|slanted\s+ceilings?)\b/i },
  { section: "garage ceiling", aliases: ["garage ceiling", "garage ceilings", "garage lid", "GACA", "GA ceiling"],
    pattern: /\b(?:garage\s+(?:ceilings?|lids?)|gaca|ga\s+ceilings?)\b/i },
  { section: "garage walls", aliases: ["garage wall", "garage walls"],
    pattern: /\bgarage\s+walls?\b/i },
  { section: "cathedral ceiling", aliases: ["cathedral ceiling", "cathedral ceilings"],
    pattern: /\bcathedral\s+ceilings?\b/i },
  { section: "flat roof", aliases: ["flat roof", "flat roofs"],
    pattern: /\bflat\s+roofs?\b/i },
  { section: "sill", aliases: ["sill", "sills", "sill plate", "sill plates", "seal plate"],
    pattern: /\b(?:sills?(?:\s+plates?)?|seal\s+plates?)\b/i },
  { section: "caulk", aliases: ["caulk", "caulking", "caulk tubes"],
    pattern: /\b(?:caulk(?:ing)?)(?:\s+tubes?)?\b/i },
  { section: "foam", aliases: ["foam", "foam sealant", "spray foam"],
    pattern: /\b(?:spray\s+)?foam(?:\s+sealant)?\b/i }
];

export const CATEGORY_PATTERNS = CATEGORY_VOCABULARY.map(({section, pattern}) => [section, pattern]);
export const CATEGORY_ALIAS_GUIDANCE = CATEGORY_VOCABULARY.map(({section, aliases, contextualAliases}) =>
  `${section}: ${aliases.join(", ")}${contextualAliases ? `; CONTEXT REQUIRED: ${contextualAliases.join(", ")}` : ""}`).join("\n");

const NUMBER = "(?:\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty)";
const numbers = text => text.match(new RegExp(`\\b${NUMBER}\\b`, "ig")) || [];

export function contextualCategoryMentions(text, explicitMentions = [], selectedSection = null) {
  const result = [];
  for (const match of text.matchAll(/\b(?:bands?|joists?|joisen|joystins|ribbons)\b/ig)) {
    if (explicitMentions.some(m => m.start <= match.index && m.end > match.index)) continue;
    const start = match.index;
    const end = start + match[0].length;
    const previous = explicitMentions.filter(m => m.end <= start).at(-1);
    const next = explicitMentions.find(m => m.start >= end);
    const before = text.slice(Math.max(previous?.end || 0, text.lastIndexOf(".", start - 1) + 1), start);
    const after = text.slice(end, next?.start ?? text.length).split(/[;!?]|\.(?!\d)/)[0];
    const span = `${before} ${match[0]} ${after}`;
    const structural = /\b(?:floor|ceiling|roof|deck|truss|music|rubber|wrist|strap|saw)\s*$/i.test(before) ||
      /\b(?:on\s+centers?|in\s+the\s+center|centers?|oc|bays?|floor|ceiling|roof|deck|truss|framing|hangers?|blocking|depth|deep|tall|wide|inch(?:es)?|music|perform\w*|singers?|concert|rubber|elastic|wrist|guitar)\b/i.test(after);
    const heading = /^\s*(?:(?:and\s+then|and|then|now|next|another|additional|for|the|takeoff|measurements?|lengths?|are|were|of|my|our|we\s+have|we\s+have\s+the|actually|correction|make\s+(?:that|it))[,\s:]*)*$/i.test(before);
    const list = numbers(after).length >= 2 &&
      new RegExp(`\\b${NUMBER}\\b\\s*(?:feet|foot|ft|linear\\s+feet|lf)?(?:\\s*[,;]\\s*(?:and\\s+)?|\\s+(?:and\\s+)?|\\s*and\\s+)\\b${NUMBER}\\b`, "i").test(after);
    const linear = /\b(?:linear\s*(?:feet|foot|ft)|lineal\s*(?:feet|foot|ft)|lf|perimeter)\b/i.test(span) && numbers(span).length > 0;
    const bandContext = (previous?.section || selectedSection) === "band joists";
    const prefixCount = new RegExp(`^\\s*(?:(?:another|got|about)\\s+)?${NUMBER}\\s*(?:feet|foot|ft)?\\s*$`, "i").test(before);
    const pronunciation = /^(?:joisen|joystins)$/i.test(match[0]);
    const dimensions = new RegExp(`${NUMBER}\\s*(?:by|x|×)\\s*${NUMBER}`, "i").test(span);
    const perimeter = linear && /\bperimeter\b/i.test(span);
    const continuation = bandContext && (numbers(after).length > 0 || prefixCount);
    const pairContext = text.slice(Math.max(0,start-40),Math.min(next?.start ?? text.length,end+120));
    const gregPair = /\bjoystins\s+and\s+ribbons\b/i.test(pairContext) &&
      /\b\d+\s+of\s+(?:those|them)\b/i.test(pairContext);
    const supported = !structural && (gregPair || heading && (list || linear || continuation) ||
      prefixCount && (bandContext || pronunciation) ||
      pronunciation && heading && numbers(after).length > 0 ||
      perimeter ||
      dimensions && bandContext ||
      linear && new RegExp(`^\\s*${NUMBER}\\s+(?:linear|lineal)\\s+(?:feet|foot|ft)\\s+(?:of\\s+)?(?:the\\s+)?$`, "i").test(before) ||
      /\bfor\s+(?:the\s+)?$/i.test(before) && numbers(before).length >= 2);
    result.push({ start, end, section: supported ? "band joists" : null,
      ambiguousCategory: !supported,
      reason: `Does “${match[0]}” mean Band Joists? Confirm this item's category.`,
      area: supported ? "band joists" : null });
  }
  return result;
}

export function explicitCategoryMentions(text) {
  const mentions = [];
  for (const [section, pattern] of CATEGORY_PATTERNS) {
    for (const match of text.matchAll(new RegExp(pattern.source, "ig"))) {
      mentions.push({section, start: match.index, end: match.index + match[0].length});
    }
  }
  mentions.sort((a,b) => a.start - b.start || b.end - a.end);
  return mentions.filter((m,i) => !mentions.slice(0,i).some(other => other.start <= m.start && other.end > m.start));
}
