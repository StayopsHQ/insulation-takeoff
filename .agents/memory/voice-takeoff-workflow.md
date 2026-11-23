---
name: Voice takeoff workflow
description: Greg's required primary recording flow and browser limitation.
---

The on-screen Fulcher “LET’S TAKEOFF!” microphone button is the primary workflow
in the installed iPhone app. Keyboard dictation must not replace it; Manual Entry
is a separate option.

**Why:** The user explicitly corrected the keyboard-first browser fallback and
requested actual native WhisperKit recording from the prominent button.

**How to apply:** Keep the Fulcher logo, navy oval microphone CTA, red accent and
separate Manual Entry, Saved Jobs, Results and Settings tiles. The browser must
keep native WhisperKit recording in the installed app. The user subsequently
approved direct OpenAI transcription from the browser's recording button, so
the old native-only browser restriction no longer applies. Never simulate
listening when the selected recorder is unavailable.

Recording collects recognized text for Stop → review/edit → Process measurements.
Retain the selected job and section, and do not add measurements automatically as
streaming segments arrive.

**Why:** The user asked to review and process the stopped transcript without losing
job or section context.

**How to apply:** Keep microphone/listening status based on native events, retain
unsaved text on errors, and treat the actual iPhone recording experience as a
separate hardware verification from mocked bridge tests.

Greg varies terminology and measurement order; he may say "joists", "joisen" or "bands"
instead of "band joist". Do not require a memorized script or structured pauses.

**Why:** The user said "he doesn’t always do his measurements the same" and asked
for natural variants rather than exact phrase matching.

**How to apply:** Support contextual aliases and varied field/category order.
Do not infer Band Joists from ordinary joist structure/spacing or unrelated
uses of "bands"; ask a targeted question on the ambiguous item only.

In Greg's second-floor sample, the user corrected the earlier interpretation:
"another 7 of them" and the number sequence are counting before the actual
measurement, NOT an additional seven-bay group.

**Why:** The user said "That's him counting before stating his measurement the
1 2 3 4". The earlier assumption that this established seven extra bays was wrong.

**How to apply:** Distinguish incidental counting from a clearly stated final
measurement. Do not create extra rows or clarification blockers for counting.
Keep explicit actual measurements; ask only when the actual measurement is
unclear. Never infer spacing from counting or treat "bats" globally as bays.

Greg's Maple Ridge sample can switch spacing within a floor, revisit a missed
wall, and correct a false-start rectangle to a bay count. Basement height was
not spoken; "My count is seven" at the unfinished area is not a dimension.

**Why:** The user supplied these examples and explicitly prohibited inventing
missing heights, dimensions, or batts for inaccessible ceilings.

**How to apply:** Keep floor/category context and forward spacing distinct from
corrections. Treat "joystins and ribbons" as a likely band-joist count, requiring
lengths for the existing rule; retain uncertainty when context is insufficient.
Recording labels such as "slot two, Maple Ridge, take three" are metadata, not
measurement values or a numeric job ID. A restart inside a newly announced wall
group corrects that group's input, not the preceding completed measurement.

Full source transcripts are evidence, not PDF labels or measurement summaries.
The fixed original form may use concise grouped measurement summaries while
retaining the detailed reviewed records and exact totals in the app.

**Why:** Long natural dictation must not require Greg to split his speech merely
to fit an original printed cell. The user prohibited changing the PDF format.

**How to apply:** Never truncate serialized measurement JSON or discard source
text to satisfy a short display field. Validate bounded payloads explicitly,
and summarize only the printed representation, not the stored measurements.

Review rule updates should locally recheck eligible untouched, unsaved cached
interpretations without another paid request. Never rewrite saved entries,
manual edits or resolved choices during this recheck.

**Why:** A browser draft can outlive a preview rebuild; fixing only new model
responses would leave Greg looking at the same incorrect cached review.

**How to apply:** Preserve the original transcript and spoken corrections.
Rebuild only when original source offsets and correction targets are verified;
otherwise leave the editable draft intact rather than guessing.

Greg's access statements ("not accessible", "inaccessible") are notes on the
relevant attic, not measurement categories or reasons to invent zero area.
An unfinished-basement description alone does not establish exterior walls.

**Why:** The user explicitly supplied these distinctions in Greg's natural-speech
sample and prohibited guessing the surface/category of "just 60 by 9".

**How to apply:** Keep notes attached to their actual attic and retain valid
dictated dimensions. Ask a local surface/category question on ambiguous basement
dimensions; do not include them in exterior-wall caulk or foam.
