import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import worker from "../worker/index.js";
import { passwordHash, verifyPassword } from "../worker/passwords.js";

const APP_ORIGIN = "https://takeoff.test";
const VERIFIED_EMAIL = "greg@example.test";
const TEST_PASSWORD = "original-password-123";

function hashToken(token) {
  return createHash("sha256").update(token).digest("base64url");
}

async function createRecoveryHarness({ emailConfigured = true } = {}) {
  const db = new DatabaseSync(":memory:");
  for (const migration of [
    "0001_initial.sql",
    "0002_login_rate_limits.sql",
    "0003_user_correction_learning.sql",
    "0004_password_recovery.sql"
  ]) {
    db.exec(await readFile(new URL(`../worker/migrations/${migration}`, import.meta.url), "utf8"));
  }
  const salt = "test-salt-value";
  const oldPasswordHash = await passwordHash(TEST_PASSWORD, salt);
  db.prepare(`INSERT INTO users
    (id,email,display_name,password_hash,password_salt,role,created_at,email_verified_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(
    "verified-user", VERIFIED_EMAIL, "Greg", oldPasswordHash, salt, "admin", "2026-01-01", "2026-01-02"
  );
  db.prepare(`INSERT INTO users
    (id,email,display_name,password_hash,password_salt,role,created_at,email_verified_at)
    VALUES (?,?,?,?,?,?,?,NULL)`).run(
    "unverified-user", "pending@example.test", "Pending", oldPasswordHash, salt, "member", "2026-01-01"
  );
  db.prepare("INSERT INTO sessions (id,user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,?)")
    .run("verified-session", "verified-user", "stored-session-hash", "2100-01-01", "2026-01-01");

  const statement = (sql, values = []) => ({
    bind(...bound) { return statement(sql, bound); },
    async first() { return db.prepare(sql).get(...values) || null; },
    async all() { return { results: db.prepare(sql).all(...values) }; },
    async run() {
      const result = db.prepare(sql).run(...values);
      return { success: true, meta: { changes: Number(result.changes) } };
    }
  });
  const env = {
    DB: {
      prepare: sql => statement(sql),
      async batch(statements) {
        db.exec("BEGIN");
        try {
          const results = [];
          for (const query of statements) results.push(await query.run());
          db.exec("COMMIT");
          return results;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }
    }
  };
  if (emailConfigured) {
    env.RESEND_API_KEY = "mock-resend-key-never-used-outside-test";
    env.RESEND_FROM = "Insulation Takeoff <no-reply@example.test>";
    env.RESEND_VERIFIED_DOMAIN = "example.test";
    env.APP_BASE_URL = APP_ORIGIN;
  }
  return {
    db,
    env,
    async request(path, { method = "GET", body, ip = "192.0.2.10" } = {}) {
      const response = await worker.fetch(new Request(`${APP_ORIGIN}${path}`, {
        method,
        headers: {
          ...(method !== "GET" ? { Origin: APP_ORIGIN, "Content-Type": "application/json" } : {}),
          "CF-Connecting-IP": ip
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      }), env);
      return { status: response.status, headers: response.headers, data: await response.json() };
    }
  };
}

async function withResendMock(run, {
  verified = true,
  sendStatus = 200
} = {}) {
  const originalFetch = globalThis.fetch;
  const sent = [];
  const domainChecks = [];
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith("https://api.resend.com/domains")) {
      domainChecks.push(init);
      return new Response(JSON.stringify({
        data: [{
          id: "test-domain",
          name: "example.test",
          status: verified ? "verified" : "not_started",
          capabilities: { sending: verified ? "enabled" : "disabled" }
        }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (url === "https://api.resend.com/emails") {
      sent.push({ init, body: JSON.parse(init.body) });
      return new Response(JSON.stringify(sendStatus === 200 ? { id: "mock-email-id" } : { error: "provider detail must not leak" }), {
        status: sendStatus,
        headers: { "Content-Type": "application/json" }
      });
    }
    throw new Error(`Unexpected network request: ${url}`);
  };
  try {
    return await run({ sent, domainChecks });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("recovery stays disabled without Resend configuration and performs no provider request", async () => {
  const app = await createRecoveryHarness({ emailConfigured: false });
  const status = await app.request("/api/password-recovery/status");
  assert.equal(status.status, 200);
  assert.deepEqual(status.data, { available: false, requiresVerifiedEmail: true, provider: "Resend" });

  await withResendMock(async ({ sent, domainChecks }) => {
    const response = await app.request("/api/password-reset/request", {
      method: "POST", body: { email: VERIFIED_EMAIL }
    });
    assert.equal(response.status, 503);
    assert.match(response.data.error, /not configured/i);
    assert.equal(sent.length, 0);
    assert.equal(domainChecks.length, 0);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM email_action_tokens").get().count, 0);
  });
});

test("the additive migration preserves existing users as unverified and creates the required indexes", async () => {
  const db = new DatabaseSync(":memory:");
  for (const migration of ["0001_initial.sql", "0002_login_rate_limits.sql", "0003_user_correction_learning.sql"]) {
    db.exec(await readFile(new URL(`../worker/migrations/${migration}`, import.meta.url), "utf8"));
  }
  db.prepare(`INSERT INTO users (id,email,display_name,password_hash,password_salt,role,created_at)
    VALUES ('existing','existing@example.test','Existing','old-hash','salt','member','2026-01-01')`).run();
  db.exec(await readFile(new URL("../worker/migrations/0004_password_recovery.sql", import.meta.url), "utf8"));
  const user = db.prepare("SELECT id,email,password_hash,email_verified_at FROM users WHERE id='existing'").get();
  assert.deepEqual({ ...user }, {
    id: "existing", email: "existing@example.test", password_hash: "old-hash", email_verified_at: null
  });
  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(row => row.name);
  assert.ok(indexes.includes("email_action_tokens_user_purpose_idx"));
  assert.ok(indexes.includes("email_action_tokens_expiry_idx"));
  assert.ok(indexes.includes("email_action_rate_ip_idx"));
  assert.ok(indexes.includes("email_action_rate_email_idx"));
});

test("reset requests are non-enumerating and send only to a verified account", async () => {
  const app = await createRecoveryHarness();
  await withResendMock(async ({ sent, domainChecks }) => {
    const responses = [];
    for (const [email, ip] of [
      [VERIFIED_EMAIL, "192.0.2.11"],
      ["pending@example.test", "192.0.2.12"],
      ["nobody@example.test", "192.0.2.13"]
    ]) {
      responses.push(await app.request("/api/password-reset/request", {
        method: "POST", body: { email }, ip
      }));
    }
    assert.deepEqual(responses.map(response => response.status), [202, 202, 202]);
    assert.deepEqual(responses[0].data, responses[1].data);
    assert.deepEqual(responses[1].data, responses[2].data);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].body.to, [VERIFIED_EMAIL]);
    assert.equal(domainChecks.length, 3);
    assert.doesNotMatch(JSON.stringify(sent[0].body), /original-password-123/);

    const link = new URL(sent[0].body.text.match(/https:\/\/\S+/)[0]);
    assert.equal(link.search, "");
    const token = new URLSearchParams(link.hash.slice(1)).get("reset");
    assert.ok(token && token.length >= 40);
    const stored = app.db.prepare("SELECT token_hash,expires_at FROM email_action_tokens").get();
    assert.equal(stored.token_hash, hashToken(token));
    assert.notEqual(stored.token_hash, token);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM email_action_tokens WHERE token_hash=?").get(token).count, 0);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM email_action_rate_limits WHERE email_hash=?").get(VERIFIED_EMAIL).count, 0);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM email_action_rate_limits WHERE ip_hash=?").get("192.0.2.11").count, 0);
    const remainingMs = new Date(stored.expires_at).getTime() - Date.now();
    assert.ok(remainingMs > 0 && remainingMs <= 30 * 60 * 1000);
  });
});

test("recovery status checks configured settings without calling Resend or sending email", async () => {
  const app = await createRecoveryHarness();
  await withResendMock(async ({ sent, domainChecks }) => {
    const response = await app.request("/api/password-recovery/status");
    assert.equal(response.status, 200);
    assert.deepEqual(response.data, { available: true, requiresVerifiedEmail: true, provider: "Resend" });
    assert.equal(domainChecks.length, 0);
    assert.equal(sent.length, 0);
  }, { verified: false });
});

test("reset token expires, changes the password once, and revokes sessions", async () => {
  const app = await createRecoveryHarness();
  await withResendMock(async ({ sent }) => {
    const requested = await app.request("/api/password-reset/request", {
      method: "POST", body: { email: VERIFIED_EMAIL }
    });
    assert.equal(requested.status, 202);
    const link = new URL(sent[0].body.text.match(/https:\/\/\S+/)[0]);
    const token = new URLSearchParams(link.hash.slice(1)).get("reset");
    const newPassword = "new-secure-password-456";
    const completed = await app.request("/api/password-reset/complete", {
      method: "POST", body: { token, password: newPassword }
    });
    assert.equal(completed.status, 200);
    assert.match(completed.data.message, /Password updated/);
    const updated = app.db.prepare("SELECT password_hash,password_salt FROM users WHERE id='verified-user'").get();
    assert.equal(await verifyPassword(newPassword, updated.password_salt, updated.password_hash), true);
    assert.equal(await verifyPassword(TEST_PASSWORD, updated.password_salt, updated.password_hash), false);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE user_id='verified-user'").get().count, 0);
    const replay = await app.request("/api/password-reset/complete", {
      method: "POST", body: { token, password: "another-secure-password" }
    });
    assert.equal(replay.status, 400);
    assert.match(replay.data.error, /invalid or expired/i);

    const expiredToken = "expired-test-token-which-is-long-enough-to-test-123";
    app.db.prepare(`INSERT INTO email_action_tokens (token_hash,user_id,purpose,created_at,expires_at)
      VALUES (?,?,?,?,?)`).run(
      hashToken(expiredToken), "verified-user", "password_reset", "2020-01-01", "2020-01-02"
    );
    const expired = await app.request("/api/password-reset/complete", {
      method: "POST", body: { token: expiredToken, password: "yet-another-secure-password" }
    });
    assert.equal(expired.status, 400);
    assert.match(expired.data.error, /invalid or expired/i);
  });
});

test("verification requests are generic, only target existing unverified addresses, and tokens are single use", async () => {
  const app = await createRecoveryHarness();
  await withResendMock(async ({ sent }) => {
    const responses = [];
    for (const [email, ip] of [
      ["pending@example.test", "192.0.2.21"],
      ["nobody@example.test", "192.0.2.22"],
      [VERIFIED_EMAIL, "192.0.2.23"]
    ]) {
      responses.push(await app.request("/api/email-verification/request", {
        method: "POST", body: { email }, ip
      }));
    }
    assert.deepEqual(responses.map(response => response.status), [202, 202, 202]);
    assert.deepEqual(responses[0].data, responses[1].data);
    assert.deepEqual(responses[1].data, responses[2].data);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].body.to, ["pending@example.test"]);

    const link = new URL(sent[0].body.text.match(/https:\/\/\S+/)[0]);
    const token = new URLSearchParams(link.hash.slice(1)).get("verify");
    const stored = app.db.prepare("SELECT token_hash,expires_at FROM email_action_tokens WHERE purpose='email_verification'").get();
    assert.equal(stored.token_hash, hashToken(token));
    assert.equal(stored.token_hash.includes(token), false);
    const remainingMs = new Date(stored.expires_at).getTime() - Date.now();
    assert.ok(remainingMs > 0 && remainingMs <= 24 * 60 * 60 * 1000);

    const verified = await app.request("/api/email-verification/confirm", {
      method: "POST", body: { token }
    });
    assert.equal(verified.status, 200);
    assert.ok(app.db.prepare("SELECT email_verified_at FROM users WHERE id='unverified-user'").get().email_verified_at);
    const replay = await app.request("/api/email-verification/confirm", {
      method: "POST", body: { token }
    });
    assert.equal(replay.status, 400);
  });
});

test("reset and verification requests are rate-limited per address and per IP", async () => {
  const app = await createRecoveryHarness();
  await withResendMock(async ({ sent }) => {
    for (let index = 0; index < 5; index++) {
      const response = await app.request("/api/password-reset/request", {
        method: "POST", body: { email: "rate-limited@example.test" }, ip: `192.0.2.${30 + index}`
      });
      assert.equal(response.status, 202);
    }
    const byEmail = await app.request("/api/password-reset/request", {
      method: "POST", body: { email: "rate-limited@example.test" }, ip: "192.0.2.99"
    });
    assert.equal(byEmail.status, 429);
    assert.equal(sent.length, 0);
  });

  await withResendMock(async () => {
    for (let index = 0; index < 20; index++) {
      const response = await app.request("/api/email-verification/request", {
        method: "POST", body: { email: `ip-limit-${index}@example.test` }, ip: "192.0.2.88"
      });
      assert.equal(response.status, 202);
    }
    const byIp = await app.request("/api/email-verification/request", {
      method: "POST", body: { email: "ip-limit-over@example.test" }, ip: "192.0.2.88"
    });
    assert.equal(byIp.status, 429);
  });
});

test("an unverified Resend sender domain disables requests before any email is sent", async () => {
  const app = await createRecoveryHarness();
  await withResendMock(async ({ sent }) => {
    const response = await app.request("/api/password-reset/request", {
      method: "POST", body: { email: VERIFIED_EMAIL }
    });
    assert.equal(response.status, 503);
    assert.match(response.data.error, /not configured/i);
    assert.equal(sent.length, 0);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM email_action_tokens").get().count, 0);
  }, { verified: false });
});

test("provider send failures return a generic response and keep uncertain delivery tokens hash-only", async () => {
  const app = await createRecoveryHarness();
  const originalError = console.error;
  console.error = () => {};
  try {
    await withResendMock(async ({ sent }) => {
      const response = await app.request("/api/password-reset/request", {
        method: "POST", body: { email: VERIFIED_EMAIL }
      });
      assert.equal(response.status, 202);
      assert.deepEqual(response.data, {
        ok: true,
        message: "If the address belongs to a verified account and email delivery is available, password reset instructions will be sent."
      });
      assert.equal(sent.length, 1);
      // A timeout can occur after the provider accepted a message. Keep the short-lived
      // hash-only token valid in that uncertain case rather than breaking a delivered link.
      assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM email_action_tokens").get().count, 1);
      assert.doesNotMatch(JSON.stringify(response.data), /provider detail|greg@example/i);
    }, { sendStatus: 500 });
  } finally {
    console.error = originalError;
  }
});

test("password reset rejects weak passwords without changing the account", async () => {
  const app = await createRecoveryHarness();
  const response = await app.request("/api/password-reset/complete", {
    method: "POST", body: { token: "long-enough-test-token-that-does-not-exist", password: "short" }
  });
  assert.equal(response.status, 400);
  assert.match(response.data.error, /12 and 200 characters/);
  assert.equal(app.db.prepare("SELECT password_hash FROM users WHERE id='verified-user'").get().password_hash,
    await passwordHash(TEST_PASSWORD, "test-salt-value"));
});
