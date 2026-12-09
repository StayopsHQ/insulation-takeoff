import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import worker from "../worker/index.js";
import { passwordHash, verifyPassword } from "../worker/passwords.js";

const APP_ORIGIN = "https://takeoff.test";
const RESET_PIN = "84519273";
const ORIGINAL_PASSWORD = "original-password-123";
const NEW_PASSWORD = "new-secure-password-456";
const GENERIC_FAILURE = "Recovery could not be completed. Check the PIN and try again.";

async function createResetHarness({ pin = RESET_PIN, includePin = true, includeAdmins = true } = {}) {
  const db = new DatabaseSync(":memory:");
  for (const migration of ["0001_initial.sql", "0002_login_rate_limits.sql"]) {
    db.exec(await readFile(new URL(`../worker/migrations/${migration}`, import.meta.url), "utf8"));
  }
  const salt = "test-salt-value";
  const oldHash = await passwordHash(ORIGINAL_PASSWORD, salt);
  const addUser = (id, email, role, createdAt) => {
    db.prepare(`INSERT INTO users
      (id,email,display_name,password_hash,password_salt,role,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(id, email, id, oldHash, salt, role, createdAt);
  };
  if (includeAdmins) {
    addUser("owner", "owner@example.test", "admin", "2026-01-01");
    addUser("later-admin", "later@example.test", "admin", "2026-02-01");
    for (const id of ["owner", "later-admin"]) {
      db.prepare("INSERT INTO sessions (id,user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,?)")
        .run(`${id}-session`, id, `${id}-session-hash`, "2100-01-01", "2026-01-01");
    }
  }
  addUser("member", "member@example.test", "member", "2026-03-01");
  db.prepare("INSERT INTO sessions (id,user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,?)")
    .run("member-session", "member", "member-session-hash", "2100-01-01", "2026-01-01");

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
  if (includePin) env.PASSWORD_RESET_PIN = pin;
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

const resetBody = (recoveryPin = RESET_PIN, password = NEW_PASSWORD) => ({ recoveryPin, password });

test("PIN recovery is unavailable without a secret or with a weak secret", async () => {
  const missing = await createResetHarness({ includePin: false });
  assert.deepEqual((await missing.request("/api/password-recovery/status")).data, {
    available: false,
    method: "pin"
  });
  const missingAttempt = await missing.request("/api/password-reset/pin", {
    method: "POST", body: resetBody()
  });
  assert.equal(missingAttempt.status, 503);
  assert.match(missingAttempt.data.error, /unavailable/i);
  assert.equal(missing.db.prepare("SELECT COUNT(*) AS count FROM login_attempts").get().count, 0);

  for (const weakPin of ["1234567", "short"]) {
    const weak = await createResetHarness({ pin: weakPin });
    assert.deepEqual((await weak.request("/api/password-recovery/status")).data, {
      available: false,
      method: "pin"
    });
  }
});

test("8-digit PINs and long passphrases enable recovery without revealing the secret", async () => {
  for (const pin of ["84519273", "private owner recovery passphrase"]) {
    const app = await createResetHarness({ pin });
    const status = await app.request("/api/password-recovery/status");
    assert.deepEqual(status.data, { available: true, method: "pin" });
    assert.doesNotMatch(JSON.stringify(status.data), new RegExp(pin));
  }
});

test("valid PIN resets only the first administrator and revokes that account's sessions", async () => {
  const app = await createResetHarness();
  const response = await app.request("/api/password-reset/pin", {
    method: "POST", body: resetBody()
  });
  assert.equal(response.status, 200);
  assert.match(response.data.message, /Password updated/);
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/);

  const owner = app.db.prepare("SELECT password_hash,password_salt FROM users WHERE id='owner'").get();
  assert.equal(await verifyPassword(NEW_PASSWORD, owner.password_salt, owner.password_hash), true);
  assert.equal(await verifyPassword(ORIGINAL_PASSWORD, owner.password_salt, owner.password_hash), false);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE user_id='owner'").get().count, 0);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE user_id='later-admin'").get().count, 1);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE user_id='member'").get().count, 1);
});

test("wrong PIN and missing owner return the same generic response", async () => {
  const app = await createResetHarness();
  const wrongPin = await app.request("/api/password-reset/pin", {
    method: "POST", body: resetBody("84519274"), ip: "192.0.2.11"
  });
  const noOwner = await createResetHarness({ includeAdmins: false });
  const missingOwner = await noOwner.request("/api/password-reset/pin", {
    method: "POST", body: resetBody(), ip: "192.0.2.12"
  });

  assert.equal(wrongPin.status, 400);
  assert.equal(missingOwner.status, 400);
  assert.equal(wrongPin.data.error, GENERIC_FAILURE);
  assert.equal(missingOwner.data.error, GENERIC_FAILURE);
  assert.equal(app.db.prepare("SELECT password_hash FROM users WHERE id='owner'").get().password_hash,
    noOwner.db.prepare("SELECT password_hash FROM users WHERE id='member'").get().password_hash);
});

test("PIN lockout is global, per-IP, and expires after fifteen minutes", async () => {
  const perIp = await createResetHarness();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await perIp.request("/api/password-reset/pin", {
      method: "POST", body: resetBody("00000000"), ip: "192.0.2.20"
    });
    assert.equal(response.status, 400);
  }
  const locked = await perIp.request("/api/password-reset/pin", {
    method: "POST", body: resetBody(), ip: "192.0.2.20"
  });
  assert.equal(locked.status, 429);
  assert.match(locked.data.error, /temporarily locked/i);

  const global = await createResetHarness();
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const response = await global.request("/api/password-reset/pin", {
      method: "POST", body: resetBody("00000000"), ip: `198.51.100.${attempt + 1}`
    });
    assert.equal(response.status, 400);
  }
  const globalLock = await global.request("/api/password-reset/pin", {
    method: "POST", body: resetBody(), ip: "203.0.113.99"
  });
  assert.equal(globalLock.status, 429);

  global.db.prepare("UPDATE login_attempts SET attempted_at=?")
    .run(new Date(Date.now() - 16 * 60 * 1000).toISOString());
  const afterCooldown = await global.request("/api/password-reset/pin", {
    method: "POST", body: resetBody(), ip: "203.0.113.99"
  });
  assert.equal(afterCooldown.status, 200);
});

test("invalid PIN and success logs never include the PIN or account data", async () => {
  const app = await createResetHarness();
  const messages = [];
  const originalWarn = console.warn;
  const originalInfo = console.info;
  console.warn = (...args) => messages.push(args.join(" "));
  console.info = (...args) => messages.push(args.join(" "));
  try {
    await app.request("/api/password-reset/pin", {
      method: "POST", body: resetBody("wrong-private-pin"), ip: "192.0.2.30"
    });
    await app.request("/api/password-reset/pin", {
      method: "POST", body: resetBody(), ip: "192.0.2.31"
    });
  } finally {
    console.warn = originalWarn;
    console.info = originalInfo;
  }
  assert.ok(messages.length >= 2);
  assert.doesNotMatch(messages.join("\n"), /wrong-private-pin|84519273|owner@example\.test/);
});

test("weak passwords are rejected and legacy email reset endpoints no longer exist", async () => {
  const app = await createResetHarness();
  const weakPassword = await app.request("/api/password-reset/pin", {
    method: "POST", body: resetBody(RESET_PIN, "too-short")
  });
  assert.equal(weakPassword.status, 400);
  assert.match(weakPassword.data.error, /12 and 200/);

  for (const [path, body] of [
    ["/api/password-reset/request", { email: "owner@example.test" }],
    ["/api/password-reset/complete", { token: "legacy-token", password: NEW_PASSWORD }],
    ["/api/email-verification/request", { email: "owner@example.test" }],
    ["/api/email-verification/confirm", { token: "legacy-token" }]
  ]) {
    const response = await app.request(path, { method: "POST", body });
    assert.equal(response.status, 404, `${path} must not leave an email recovery route`);
  }
});
