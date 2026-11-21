// A recorded add-on remains reviewable/savable, but is not part of the
// selected takeoff or its original PDF until the user explicitly includes it.
export const isIncludedInTakeoff = entry =>
  entry.parsed?.optionalAddOn !== true || entry.parsed?.includeInTakeoff === true;
export const hasAddOnWords = text => /\b(?:add[ -]?on|optional|extra\s+option)\b/i.test(text);
