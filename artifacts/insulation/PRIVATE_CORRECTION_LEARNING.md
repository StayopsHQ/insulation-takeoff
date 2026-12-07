# Private correction learning

## What is implemented

- Deliberate, valid review edits and explicit human correction resolutions capture
  original AI inputs/source, before/after inputs, category/floor context, typed
  differences and server timestamps.
- Examples belong to the signed-in user. Shared-job teammates and administrators
  cannot list or change another user's examples. They are not added to shared
  measurement metadata or used to train a global model.
- Open **Manage private learned corrections** from a recording review or the
  existing Settings panel. Inspect paired inputs; pause learning globally;
  enable/disable or delete individual examples. Deletion asks for confirmation.
- No-op or invalid edits are not reusable. Failed private-example requests do
  not discard edited measurements or save them to the job. An explicit retry
  reuses the same action ID, including after a lost network response or reload.
- A repeated edit with the same paired source/inputs increments an observation
  count rather than creating a duplicate. Distinct examples are retained.
- The existing interpretation request retrieves at most 100 recent enabled
  examples from the user's relevant categories. If capped, review discloses
  that older examples were not considered. The manager pages through all
  examples (50 per page, maximum 500 stored examples per user).
- Matching is deterministic post-processing. No additional AI requests, prompt
  tokens, audio uploads or background polling are added.
- Only recurring category-only matches can apply automatically, and the new
  transcript must independently support that category with matching context
  and input shape. New numeric inputs are retained. Applied changes show
  before/after and Undo. Explicit spoken corrections take precedence.
- Numeric and uncertain changes remain proposals with original/proposed inputs
  and explicit acceptance/rejection. Contradictory examples apply nothing.
  All quantities still come from the existing calculation engine.
- Job measurements remain behind **Confirm & save**. Saving a private example
  during review is a separate operation, explained in the UI.
- Learning caches clear on logout/identity change. Drafts containing private
  learning snapshots are keyed to user and job. Disabled/deleted rules are
  excluded from future interpretations; they do not rewrite existing reviews
  or saved measurements.

## Database enablement status

**No schema change has been applied to an existing database.**

The additive migration is:

`worker/migrations/0003_user_correction_learning.sql`

It is in Wrangler's configured migration directory. Local startup applies it
only to local D1; deploying the Worker does not apply it to remote D1. Production
application was explicitly approved but Cloudflare rejected the remote migration
because the current token lacks D1 write permission (error 7500). Do not retry
until that permission is available.

It adds user-owned preferences, paired correction examples, and idempotent
edit observations. Atomic claims prevent duplicate counting under retries.
Deleted examples leave observation tombstones, so replaying an old request
does not recreate a deleted rule.

Until approved and enabled, interpretation/review/calculation continue normally.
Management reports unavailable storage, and attempted example saves honestly
report that nothing was learned. The edited measurement remains in the draft.

The intended production database must be verified by both configured name and
ID before applying the migration. No replacement database, data deletion,
formula change or new AI provider is required.

## Verification

- `pnpm --filter @workspace/insulation test`
- `pnpm --filter @workspace/insulation run cloudflare:build`

New regression suites:

- `tests/correctionLearning.test.js`: snapshots, typed differences, safe category
  matching, numeric counterexamples, source/floor boundaries and conflicting rules.
- `tests/privateLearningWorker.test.js`: actual Worker handlers against real
  **in-memory SQLite**, including shared-job user isolation, CRUD, preferences,
  invalid/no-op examples, idempotency, tombstones, pagination and optional schema.
- `tests/privateLearningReview.test.js`: actual application review handlers with
  mocked services: capture, explicit correction resolution, proposals, undo,
  calculation/confirmation gating, failures, reload and identity changes.

Provider responses are mocked. No paid requests or production writes are needed.
These are not physical iPhone/WhisperKit tests or a live signed-in browser test.
The existing PDF, transcription, parser, sharing and account regression suites
remain part of the full test command.
