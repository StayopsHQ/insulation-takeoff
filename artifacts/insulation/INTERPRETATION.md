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

In a reliable wall-bay context, "another 7 of them" (or Greg's "another 7 bats")
is a new seven-bay wall group, not batt insulation or a replacement count.
The owner-confirmed second-floor example uses 2x4, 24 OC and 8-foot height on
the new group, giving 112 SF. That confirmation does not supply spacing for
the preceding 12-bay group. Regression fixtures keep new-group spacing explicit
and also verify a standalone continuation cannot invent missing spacing.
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
