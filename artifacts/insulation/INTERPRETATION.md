# Complete-recording interpretation

Recording and audio transcription are unchanged. After explicit Stop, the existing
transcript is sent once to the authenticated `POST /api/interpret` Worker route.
No audio goes to that route. Native WhisperKit transcripts use the same text-only
interpretation route; WhisperKit transcription itself remains on-device.

The strict JSON schema is shared between Worker and browser. It permits measurement
inputs, source quotations, corrections, clarification messages and job metadata,
but no calculated areas, totals, prices or derived quantities. The model extracts
original measurements and separate correction events with earlier target IDs.
Local validation checks order, literal nonoverlapping quotations, numeric grounding,
section/area correction scope and omitted numeric speech. Missing/ambiguous items
remain editable; they cannot silently disappear. Every quantity is produced by the
existing deterministic parser/calculation engine. Material row selection and the
original PDF mapping remain unchanged.

## Configuration and cost

Existing secret: `OPENAI_API_KEY`, server-side only. No secret changes are required
for a server already configured for OpenAI transcription.

Optional non-secret **Worker** configuration:
- `OPENAI_INTERPRETATION_MODEL`: default `gpt-6-luna`.
- `INTERPRETATION_INPUT_USD_PER_MILLION`: optional price-estimate override.
- `INTERPRETATION_OUTPUT_USD_PER_MILLION`: optional price-estimate override.

Do not use VITE-prefixed keys for any credential. A model override with no price
overrides reports cost unavailable rather than estimating at another model's price.
Configure these on the Worker when later approved for deployment; this change does
not modify production or provision anything.

OpenAI's official model documentation inspected during implementation lists
GPT-6 Luna as the current efficient model with structured outputs, at standard
uncached rates of $0.10 / million input tokens and $0.50 / million output tokens.
The cheaper older GPT-5 nano is marked deprecated. Default uses the Responses API,
strict JSON schema, no tools, `store:false`, a 90-second timeout and a 12,000-output-
token cap. No realtime session, background task, SDK retry or polling is used.

Example **assumption**, not a measured recording: 2,500 input + 3,000 output tokens
cost about **$0.00175** per recording. 24 five-minute recordings/day × 30 days cost
about **$1.26/month** for interpretation alone. Audio transcription, taxes and any
provider pricing changes are extra; token counts vary with recording and response
length, and output includes billable reasoning tokens. Cached discounts are not
assumed. A maximum-length response alone can cost $0.006 at these rates.

Usage and estimated cost appear in the review's “Interpretation usage / cost”
details, are included with confirmed measurements, and are logged as structured
`takeoff_interpretation_usage` events without transcript or credentials.

## Safety / failure behavior

- One initial interpretation per completed recording. Reviewing/editing individual
  rows and confirming never call OpenAI.
- One explicit retry maximum, including when editing the entire transcript.
  Attempt budget is stored before requesting and survives draft restoration.
- Provider refusal/error, timeout, truncated output or schema failure leaves the
  old deterministic parser visible as a labeled **unsavable comparison**.
  There is no automatic fallback saving or automatic retry.
- Semantically ambiguous/missing input is shown locally on its own item. Clear
  records remain visible. GPT review confirmation waits until every item/issue
  is resolved. A genuinely unmatched correction requires a user choice.
- The two-attempt limit is enforced by the application per saved local draft,
  not a durable server-side billing quota or cross-device idempotency ledger.
  The endpoint requires a signed-in user with write access to the job and makes
  exactly one provider request per invocation. Intentional new recordings/new
  drafts can spend again. Server-side billing caps remain an OpenAI account setting.
- There are no database writes in the interpretation endpoint.

## Natural vocabulary and context

`src/categoryVocabulary.js` is the shared alias vocabulary for every existing
category. The parser and boundary detector use its patterns; the Worker includes
the same vocabulary in its interpretation instructions. Add new confirmed
terminology there with positive AND ambiguous/negative regression examples.

Examples include outside/ext walls, shared/demising walls, rim joists/BJ,
roof space, batt/bat ceilings/CAFLAT, slanted ceilings, garage lid/GACA,
sill plates, caulking and foam sealant. Generic words do not automatically
establish a category. "Bands" and "joists" need a takeoff-length list, linear
measurement context, or a reliable immediately preceding Band Joists context.
Floor/ceiling joist spacing, depth and unrelated uses must ask a local category
question, not become a band-joist quantity.

GPT may extract fields before or after their category label, in any category
order. Source order, item ownership, explicit corrections and deterministic
calculations remain authoritative. These aliases are an expandable vocabulary,
not automatic model training or silent learning from unconfirmed guesses.

Greg's examples also cover `banjoist`, `bats` as a batts material note (never an
invented R-value/product), and `on centers` / `in the center` spacing. Explicit
wall inputs can carry to the next measurement only within the same reliable
area; retained inputs are shown in review with their preceding-item provenance.
"Going back to 16 now" is forward spacing, not a retroactive correction.
`Joisen` is another contextual Band Joists pronunciation. Counts can precede
`joists`/`joisen`; reliable perimeter or Band Joists context establishes the
category, but a piece count still requires lengths before calculation. Ordinary
floor/ceiling joists stay ambiguous. Rectangular dimensions in band context
require a length/footprint clarification, never an inferred perimeter.

The owner corrected the second-floor sample: "another 7 of them" there is
incidental counting before the actual measurement, not seven additional bays.
Walking counts do not create rows or clarification blockers. A clear final bay
statement remains a measurement; "of them" requires a reliable count referent,
not merely a wall mentioned earlier. Never backfill unknown spacing or turn
counting into batt insulation. The Maple Ridge excerpt fixture separately tests
forward spacing changes, missing basement height, corrected bay false starts,
and inaccessible attic/ceiling areas without inventing batts.
An unexplained `37`, the ambiguous `25 ... 24 on centers ... got 7 of them`, and
`basement's all unfinished ... just 60 by 9` must stay locally unresolved, never
become inferred exterior-wall/caulk area. Walking filler does not start rows.

Access notes are derived from exact original transcript offsets and retained
on their relevant attic in review, through local edits, and in the confirmed
measurement payload. They do not change attic area or create an access category.
Quoted-fragment fixtures assemble Greg's supplied wording with synthetic complete
measurements; they are not a recording of his full sample or proof of live-model
accuracy. All provider responses in tests are mocked.

## Verification scope

The second Greg fixture preserves the supplied counting/restart fragments and
60-OC / foot-unit spacing literally. Floor ordinals are area metadata, not
measurement numbers. A rim-joist piece count requires lengths before applying
the existing rule; it is not automatically a linear-foot measurement.

The Maple Ridge / slot two / take three fixture assembles the supplied excerpts
and likely groups, not a verbatim full audio transcript. It tests 16 → 24 → 16
spacing within each floor, restoring known inputs on a named floor return,
and keeping a tentative 23-bay total local to its row. Independently explicit
wall settings remain usable even if that row's bay count needs confirmation.
The corrected "10 by eight … 10 days/bays … my bad" becomes 10 bays, not 10x8
or a new 8-foot height. Basement heights remain unknown; joystins/ribbons 31
and unfinished "my count is seven" remain counts without invented lengths/area.
"All can be blown" has no sprinkler split; inaccessible attic/ceiling rectangles
retain access notes and no assumed batt product. Unknown ceiling categories
still require a local choice. Provider and storage calls in these tests are
mocked; they do not establish live transcription/interpreter accuracy.

The refined Maple Ridge fixture retains "slot two, Maple Ridge, take three" as
recording labels, never as takeoff inputs or a numeric job ID. It preserves the
new group's "16. I mean, sorry, 24 on center, 8 foot, 22" inline correction and
the subsequent "Back to 16 on center, same floor. 14" as separate wall records.
An abandoned number with an explicit unit is ignored only when the correction
has the same unit type. Bare final counts require clear same-area measurement
context, not an incidental counting sequence. A bare garage announcement does
not invent a category, option or measurement; joystins/ribbons is one category
before the basement groups. The original wording remains available in review.

## Spacing transitions and long recordings

The reported-row fixture reconstructs the user's assessment, not original audio:
second-floor groups 20/12/8/6 at 16/24/16/16 OC and eight-foot height calculate
200/192/80/60 SF; first-floor groups calculate 253/180 SF. Known exterior/wall
area is 965 SF, attics are separately 720 SF (180 sprinkler / 540 blown), caulk
19.3 tubes, foam 4.825 units. Unsupported/incomplete items stay out of these
provisional values. A 600-SF unfinished rectangle remains unclassified until
its surface is chosen, not inferred as basement or exterior walls.

Previously verified framing/height fill genuinely omitted fields in adjacent
same-floor groups, including spelling variants of that floor's label. An
explicit supported spacing does not need a redundant confirmation. Only
fully grounded wall events can clear a provider's generic clarification; true
ambiguity remains on its own editable row. An inaccessible attic's 4 bays and
8 batts retain their counts/material note, not fabricated 4x8 dimensions.
Explicit joist counts cannot become lengths, even if the provider returns them
as a length list.

Untouched unsaved GPT reviews from an earlier rules version are rechecked
locally on draft restoration or Update measurement preview. This makes no
API request, preserves the attempt counter, transcript and spoken corrections,
and never saves anything. Saved/manually edited drafts or ambiguous historical
source offsets are left unchanged. Confirmation remains blocked until genuine
unresolved items are addressed; calculated rows retain their ready state.

An explicit new spacing announcement followed by a new bay count is a new
measurement even on the same floor. The first-floor regression starts with
25 bays at 16 OC, corrects it to 23 (253 SF), then starts 10 bays at 24 OC
(180 SF), retaining 2x4 / nine-foot inputs. Collapsed provider records are split
only when the original wording independently supports the fields and targets.
The duplicate-count explanation is retained, not treated as another value.
The local comparison parser applies the same spacing boundary.

Source transcripts/quotes support up to 100,000 characters; measurement JSON
supports 1,000,000 UTF-8 bytes. Create/edit validate before writing and do not
slice raw transcripts or serialized JSON. These are application safety bounds,
not a database schema change. Above-limit text is explicitly refused, with
the unsaved review retained; valid long recordings do not need manual splitting.

The reported "too long to fit on the original form" exception came from PDF
text fitting, not a D1 field limit: the Measurements cell is only 170 points
wide and the minimum font size is 5.2 points. The original two-page layout is
unchanged. Repeated measurements use a compact multiplicity summary; a cell
that cannot hold all distinct dimensions uses a reviewed-measurement count,
with the exact calculated total in Total Footage. Full source and detailed
reviewed entries remain in the app, never dumped into the fixed-width cell.

Cathedral ceiling, flat roof and garage walls are distinct sections. Roof and
ceiling rectangles use the existing length × width calculation with no invented
slope factor; they are not attic or wall area. Garage walls use the existing
wall rules only with confirmed inputs, and are not implicitly exterior caulk
area. These new sections have no dedicated group in the original PDF: the user
must select the exact printed material row; no mapping or material is inferred.

Garage-ceiling measurements described as an add-on remain recorded and editable,
but default to excluded from main totals and the original PDF. The explicit
review checkbox selects inclusion; the choice persists with the measurement and
can also be changed on the saved entry. Other garage-ceiling workflows retain
their existing behavior unless the recording actually marks an add-on.
The second fixture contains only supplied fragments, not an invented complete
transcript. Separate synthetic cases exercise complete walls and optional
garage-ceiling dimensions without attributing those values to Greg.

Tests mock the provider, never make paid calls. Independent model-shaped fixtures
exercise the adapter and actual main.js recording/review/confirmation handlers.
Legacy parser tests explicitly keep their previous parser-only scope.
Live model accessibility and real-world extraction accuracy are NOT established by
mock responses; validate a real recording with owner authorization before relying
on the model in production. macOS/physical iPhone behavior remains a separate check.

References:
- https://developers.openai.com/api/docs/models/gpt-6-luna
- https://developers.openai.com/api/docs/models/gpt-5-nano
- https://developers.openai.com/api/docs/guides/structured-outputs
