ALTER TABLE users ADD COLUMN email_verified_at TEXT;

CREATE TABLE IF NOT EXISTS email_action_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('password_reset', 'email_verification')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  claim_id TEXT,
  CHECK ((used_at IS NULL AND claim_id IS NULL) OR (used_at IS NOT NULL AND claim_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS email_action_tokens_user_purpose_idx
  ON email_action_tokens(user_id, purpose, expires_at);
CREATE INDEX IF NOT EXISTS email_action_tokens_expiry_idx
  ON email_action_tokens(expires_at);

CREATE TABLE IF NOT EXISTS email_action_rate_limits (
  id TEXT PRIMARY KEY,
  ip_hash TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('password_reset', 'email_verification')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS email_action_rate_ip_idx
  ON email_action_rate_limits(ip_hash, created_at);
CREATE INDEX IF NOT EXISTS email_action_rate_email_idx
  ON email_action_rate_limits(email_hash, created_at);
