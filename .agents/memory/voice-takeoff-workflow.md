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

In Greg's second-floor wall example, "another 7 of them" / "another 7 bats"
means a separate seven-bay wall group, not seven insulation batts. The user
confirmed 2x4, 24 OC and 8-foot height for that new group, not the prior 12 bays.

**Why:** The user explicitly clarified this phrase and prohibited inferring or
altering the first group's spacing.

**How to apply:** Use reliable wall-count context to resolve this pronunciation;
never globally treat "bats" as bays, hardcode spacing for arbitrary continuations,
merge the groups or backfill the first group's missing spacing from the second.

Greg's access statements ("not accessible", "inaccessible") are notes on the
relevant attic, not measurement categories or reasons to invent zero area.
An unfinished-basement description alone does not establish exterior walls.

**Why:** The user explicitly supplied these distinctions in Greg's natural-speech
sample and prohibited guessing the surface/category of "just 60 by 9".

**How to apply:** Keep notes attached to their actual attic and retain valid
dictated dimensions. Ask a local surface/category question on ambiguous basement
dimensions; do not include them in exterior-wall caulk or foam.
