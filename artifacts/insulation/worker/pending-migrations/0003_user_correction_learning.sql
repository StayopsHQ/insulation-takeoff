-- Proposal only: this file is intentionally outside wrangler.toml's
-- migrations_dir and is never applied by preview startup or deployment.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS correction_learning_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_correction_examples (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_text TEXT NOT NULL,
  original_json TEXT NOT NULL,
  before_json TEXT NOT NULL,
  corrected_json TEXT NOT NULL,
  section TEXT,
  area TEXT,
  correction_types_json TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  occurrence_count INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS user_correction_examples_owner_idx
  ON user_correction_examples(user_id, enabled, updated_at DESC);

CREATE TABLE IF NOT EXISTS user_correction_example_observations (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  example_id TEXT REFERENCES user_correction_examples(id) ON DELETE SET NULL,
  action_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  request_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','recorded')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, action_id)
);
CREATE INDEX IF NOT EXISTS user_correction_observations_example_idx
  ON user_correction_example_observations(example_id);
