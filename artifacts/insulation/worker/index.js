import { MAX_TRANSCRIPT_CHARS, MAX_MEASUREMENT_JSON_BYTES } from "../src/dictationLimits.js";
import { passwordHash, verifyPassword } from "./passwords.js";
import { interpretRecording } from "./interpretation.js";
import { SECTIONS } from "../src/interpretationContract.js";
import { applyLearnedCorrections, correctionSnapshot, correctionTypesBetween, correctionSourceKey, CORRECTION_TYPES, LEARNABLE_INPUT_FIELDS } from "../src/correctionLearning.js";
import { measurementText } from "../src/interpretedBatch.js";
import { parseTranscript } from "../src/parser.js";

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const SESSION_COOKIE = "takeoff_session";
const NATIVE_APP_ORIGIN = "capacitor://localhost";
const encoder = new TextEncoder();
const MAX_TRANSCRIPTION_BYTES = 24 * 1024 * 1024;
const TRANSCRIPTION_PROMPT = "Insulation construction takeoff. Terms may include exterior walls, basement exterior, party walls, band joists, batt ceilings, attic, baffles, slopes, garage ceiling, sill, caulk, foam, R-values, bays, 2x4, 2x6, and inches on center.";

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}
function nowIso() { return new Date().toISOString(); }
function makeId() { return crypto.randomUUID(); }
function normalizeEmail(email) { return String(email || "").trim().toLowerCase(); }
function requestIp(request) { return request.headers.get("CF-Connecting-IP") || "unknown"; }
async function rateLimitKeys(request, email) {
  return {
    ip: await sha256(`login-ip:${requestIp(request)}`),
    email: await sha256(`login-email:${normalizeEmail(email)}`)
  };
}
async function enforceSameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return;
  let parsed;
  try { parsed = new URL(origin); } catch { throw new HttpError(403, "Invalid request origin."); }
  if (parsed.origin !== new URL(request.url).origin && parsed.origin !== NATIVE_APP_ORIGIN) {
    throw new HttpError(403, "Cross-origin request blocked.");
  }
}
function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return {};
  const requestOrigin = new URL(request.url).origin;
  if (origin !== requestOrigin && origin !== NATIVE_APP_ORIGIN) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin"
  };
}
function withCors(request, response) {
  const headers = corsHeaders(request);
  if (!Object.keys(headers).length) return response;
  const merged = new Headers(response.headers);
  for (const [name, value] of Object.entries(headers)) merged.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: merged });
}
function validEmail(email) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email); }
function parseCookies(request) {
  return Object.fromEntries((request.headers.get("Cookie") || "").split(";").map(part => {
    const index = part.indexOf("=");
    return index < 0 ? ["", ""] : [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(([key]) => key));
}
function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
async function sha256(value) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}
const EMAIL_ACTION_WINDOW_MS = 60 * 60 * 1000;
const EMAIL_ACTION_EMAIL_LIMIT = 5;
const EMAIL_ACTION_IP_LIMIT = 20;
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_REQUEST_MESSAGE = "If the address belongs to a verified account and email delivery is available, password reset instructions will be sent.";
const VERIFICATION_REQUEST_MESSAGE = "If the address belongs to an account and email delivery is available, verification instructions will be sent.";
function emailDeliveryConfig(request, env) {
  const from = String(env.RESEND_FROM || "").trim();
  const address = from.match(/<([^<>]+)>/)?.[1] || from;
  if (!env.RESEND_API_KEY || !validEmail(address)) return null;
  let appUrl;
  try {
    appUrl = new URL(String(env.APP_BASE_URL || ""));
    if (appUrl.protocol !== "https:" || appUrl.username || appUrl.password ||
        appUrl.search || appUrl.hash || appUrl.pathname !== "/") return null;
    if (appUrl.origin !== new URL(request.url).origin) return null;
  } catch { return null; }
  const senderDomain = address.slice(address.lastIndexOf("@") + 1).toLowerCase();
  const verifiedDomain = String(env.RESEND_VERIFIED_DOMAIN || "").trim().toLowerCase();
  if (!verifiedDomain || senderDomain !== verifiedDomain) return null;
  return { from, address, senderDomain, baseUrl: appUrl.origin };
}
async function resendDomainIsVerified(env, expectedDomain) {
  try {
    const response = await fetch("https://api.resend.com/domains?limit=100", {
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}` },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return false;
    const payload = await response.json();
    return (payload.data || []).some(domain =>
      String(domain.name || "").toLowerCase() === expectedDomain &&
      String(domain.status || "").toLowerCase() === "verified" &&
      String(domain.capabilities?.sending || "").toLowerCase() === "enabled"
    );
  } catch {
    return false;
  }
}
async function sendResendEmail(env, { from, to, subject, text, html, idempotencyKey }) {
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey
      },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(8000)
    });
    return { ok: response.ok, status: response.status };
  } catch {
    return { ok: false, status: 0 };
  }
}
async function emailActionRateLimit(request, env, email, purpose) {
  const keys = {
    ip: await sha256(`email-action-ip:${requestIp(request)}`),
    email: await sha256(`email-action-email:${normalizeEmail(email)}`)
  };
  const now = Date.now();
  const since = new Date(now - EMAIL_ACTION_WINDOW_MS).toISOString();
  await env.DB.prepare("DELETE FROM email_action_rate_limits WHERE created_at < ?")
    .bind(new Date(now - 86400000).toISOString()).run();
  const counts = await env.DB.prepare(`
    SELECT
      SUM(CASE WHEN ip_hash = ? THEN 1 ELSE 0 END) AS ip_count,
      SUM(CASE WHEN email_hash = ? THEN 1 ELSE 0 END) AS email_count
    FROM email_action_rate_limits WHERE created_at > ?
  `).bind(keys.ip, keys.email, since).first();
  if (Number(counts?.ip_count || 0) >= EMAIL_ACTION_IP_LIMIT ||
      Number(counts?.email_count || 0) >= EMAIL_ACTION_EMAIL_LIMIT) {
    throw new HttpError(429, "Too many recovery requests. Wait an hour and try again.");
  }
  await env.DB.prepare(`
    INSERT INTO email_action_rate_limits (id,ip_hash,email_hash,purpose,created_at) VALUES (?,?,?,?,?)
  `).bind(makeId(), keys.ip, keys.email, purpose, nowIso()).run();
}
async function createEmailActionToken(env, userId, purpose, ttlMs) {
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256(token);
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + ttlMs).toISOString();
  await env.DB.prepare("DELETE FROM email_action_tokens WHERE expires_at <= ?").bind(createdAt).run();
  await env.DB.prepare(`
    INSERT INTO email_action_tokens (token_hash,user_id,purpose,created_at,expires_at)
    VALUES (?,?,?,?,?)
  `).bind(tokenHash, userId, purpose, createdAt, expiresAt).run();
  return { token, tokenHash };
}
function emailActionLink(baseUrl, purpose, token) {
  const action = purpose === "password_reset" ? "reset" : "verify";
  return `${baseUrl}/#${action}=${encodeURIComponent(token)}`;
}
async function sendPasswordResetEmail(env, user, config) {
  const { token, tokenHash } = await createEmailActionToken(env, user.id, "password_reset", PASSWORD_RESET_TTL_MS);
  const link = emailActionLink(config.baseUrl, "password_reset", token);
  const delivery = await sendResendEmail(env, {
    from: config.from,
    to: user.email,
    subject: "Reset your Insulation Takeoff password",
    text: `Use this single-use link within 30 minutes to set a new password: ${link}\n\nIf you did not request this, you can ignore this email.`,
    html: `<p>Use this single-use link within 30 minutes to set a new password:</p><p><a href="${link}">Reset password</a></p><p>If you did not request this, you can ignore this email.</p>`,
    idempotencyKey: `password-reset-${tokenHash}`
  });
  if (!delivery.ok) {
    console.error("Resend password-reset delivery failed.", { status: delivery.status });
  }
}
async function sendEmailVerification(env, user, config) {
  const { token, tokenHash } = await createEmailActionToken(env, user.id, "email_verification", EMAIL_VERIFICATION_TTL_MS);
  const link = emailActionLink(config.baseUrl, "email_verification", token);
  const delivery = await sendResendEmail(env, {
    from: config.from,
    to: user.email,
    subject: "Verify your Insulation Takeoff email",
    text: `Use this link within 24 hours to verify your email address: ${link}\n\nIf you did not request this, you can ignore this email.`,
    html: `<p>Use this link within 24 hours to verify your email address:</p><p><a href="${link}">Verify email</a></p><p>If you did not request this, you can ignore this email.</p>`,
    idempotencyKey: `email-verification-${tokenHash}`
  });
  if (!delivery.ok) {
    console.error("Resend email-verification delivery failed.", { status: delivery.status });
  }
}
function secureCookie(request, token, maxAge) {
  const nativeOrigin = request.headers.get("Origin") === NATIVE_APP_ORIGIN;
  const secure = new URL(request.url).protocol === "https:" || nativeOrigin ? "; Secure" : "";
  const sameSite = nativeOrigin ? "None" : "Lax";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=${sameSite}; Max-Age=${maxAge}${secure}`;
}
function clearCookie(request) {
  const nativeOrigin = request.headers.get("Origin") === NATIVE_APP_ORIGIN;
  const secure = new URL(request.url).protocol === "https:" || nativeOrigin ? "; Secure" : "";
  const sameSite = nativeOrigin ? "None" : "Lax";
  return `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=${sameSite}; Max-Age=0${secure}`;
}
async function bodyJson(request) {
  try { return await request.json(); }
  catch { throw new HttpError(400, "Request body must be valid JSON."); }
}
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function requireString(value, label, max = 500) {
  const result = String(value ?? "").trim();
  if (!result || result.length > max) throw new HttpError(400, `${label} is required and must be at most ${max} characters.`);
  return result;
}
function measurementTranscript(value) {
  const text=String(value ?? "");
  if(text.length>MAX_TRANSCRIPT_CHARS) throw new HttpError(413,"Recording text exceeds the supported size. Nothing was truncated or saved; your review draft remains available.");
  return text;
}
function measurementJson(value) {
  if(value==null) return null;
  const text=JSON.stringify(value);
  if(new TextEncoder().encode(text).byteLength>MAX_MEASUREMENT_JSON_BYTES)
    throw new HttpError(413,"Measurement details exceed the supported storage size. Nothing was truncated or saved; your review draft remains available.");
  return text;
}
async function currentUser(request, env) {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token) return null;
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare(`
    SELECT u.id, u.email, u.display_name AS displayName, u.role, s.expires_at AS expiresAt
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).bind(tokenHash, nowIso()).first();
  return row || null;
}
async function requireUser(request, env) {
  const user = await currentUser(request, env);
  if (!user) throw new HttpError(401, "Please sign in.");
  return user;
}
async function requireAdmin(request, env) {
  const user = await requireUser(request, env);
  if (user.role !== "admin") throw new HttpError(403, "Administrator permission required.");
  return user;
}
function isMissingCorrectionLearningStore(error) {
  return /no such table:\s*(?:correction_learning_preferences|user_correction_examples|user_correction_example_observations)|does not exist.*(?:correction_learning|user_correction)/i.test(String(error));
}
async function correctionLearningState(env, userId, { includeExamples = false, offset = 0 } = {}) {
  try {
    const preference = await env.DB.prepare("SELECT enabled FROM correction_learning_preferences WHERE user_id = ?").bind(userId).first();
    const enabled = preference?.enabled !== 0;
    const result = { available: true, enabled, examples: [] };
    if (includeExamples) {
      const rows = await env.DB.prepare(`
        SELECT e.id,e.source_text AS sourceText,e.original_json AS originalJson,
          e.before_json AS beforeJson,e.corrected_json AS correctedJson,e.section,e.area,
          e.correction_types_json AS correctionTypesJson,e.occurrence_count AS occurrenceCount,
          e.enabled,e.created_at AS createdAt
        FROM user_correction_examples e WHERE e.user_id = ?
        ORDER BY e.updated_at DESC,e.id LIMIT 51 OFFSET ?
      `).bind(userId,offset).all();
      result.nextOffset = rows.results?.length > 50 ? offset + 50 : null;
      result.examples = (rows.results || []).slice(0,50).map(row => ({
        id: row.id, sourceText: row.sourceText,
        originalJson: JSON.parse(row.originalJson),
        beforeJson: JSON.parse(row.beforeJson),
        correctedJson: JSON.parse(row.correctedJson),
        section: row.section, area: row.area,
        correctionTypes: JSON.parse(row.correctionTypesJson),
        occurrenceCount: Number(row.occurrenceCount) || 0,
        enabled: row.enabled === 1, createdAt: row.createdAt
      }));
    }
    return result;
  } catch (error) {
    if (isMissingCorrectionLearningStore(error)) return { available: false, enabled: false, examples: [] };
    throw error;
  }
}
function validatedCorrectionSnapshot(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, `${label} must be a measurement snapshot.`);
  const section = value.section == null ? null : String(value.section);
  if (section && !SECTIONS.includes(section)) throw new HttpError(400, `${label} has an unsupported section.`);
  const area = value.area == null ? null : requireString(value.area, `${label} area`, 120);
  if (!value.fields || typeof value.fields !== "object" || Array.isArray(value.fields)) throw new HttpError(400, `${label} needs measurement inputs.`);
  for (const key of Object.keys(value.fields)) if (!LEARNABLE_INPUT_FIELDS.includes(key)) throw new HttpError(400, `${label} has an unsupported input.`);
  const fields = {};
  for (const key of LEARNABLE_INPUT_FIELDS) {
    const input = value.fields[key];
    if (key === "lengths") {
      if (input != null && (!Array.isArray(input) || input.length > 100 || input.some(n => !Number.isFinite(n) || n <= 0))) {
        throw new HttpError(400, `${label} has invalid lengths.`);
      }
      fields[key] = input || [];
    } else if (input == null) fields[key] = null;
    else if (["framing","material"].includes(key)) {
      if (typeof input !== "string" || input.length > 20) throw new HttpError(400, `${label} has an invalid ${key}.`);
      fields[key] = input;
    } else if (key === "sprinklers") {
      if (typeof input !== "boolean") throw new HttpError(400, `${label} has invalid sprinkler status.`);
      fields[key] = input;
    } else {
      if (!Number.isFinite(input) || input <= 0) throw new HttpError(400, `${label} has an invalid ${key}.`);
      fields[key] = input;
    }
  }
  return correctionSnapshot({ section, area, fields });
}
async function addPrivateCorrectionExample(env, userId, body) {
  const sourceText = requireString(body.sourceText, "Original measurement words", MAX_TRANSCRIPT_CHARS);
  const actionId = requireString(body.actionId, "Correction action ID", 100);
  if (!/^[a-zA-Z0-9_-]{16,100}$/.test(actionId)) throw new HttpError(400, "Invalid correction action ID.");
  const originalJson = validatedCorrectionSnapshot(body.originalJson, "Original interpretation");
  const beforeJson = validatedCorrectionSnapshot(body.beforeJson, "Previous review value");
  const correctedJson = validatedCorrectionSnapshot(body.correctedJson, "Corrected review value");
  const correctionTypes = correctionTypesBetween(beforeJson, correctedJson);
  if (!correctionTypes.length || correctionTypes.some(type => !CORRECTION_TYPES.includes(type))) {
    throw new HttpError(400, "This edit does not contain a supported correction.");
  }
  const calculated = parseTranscript(measurementText(correctedJson.section,correctedJson.fields),
    correctedJson.section,correctedJson.fields.material);
  if (!correctedJson.section || calculated.section !== correctedJson.section ||
      calculated.status !== "calculated" || calculated.requiresReview) {
    throw new HttpError(400,"An incomplete or unsupported correction cannot become a reusable example. Your draft edit is unchanged.");
  }
  const fingerprint = await sha256(JSON.stringify([
    correctionSourceKey(sourceText),
    originalJson,beforeJson,correctedJson,correctionTypes
  ]));
  const observed = await env.DB.prepare("SELECT example_id AS exampleId,fingerprint,status FROM user_correction_example_observations WHERE user_id=? AND action_id=?")
    .bind(userId,actionId).first();
  if (observed) {
    if (observed.fingerprint !== fingerprint) throw new HttpError(409,"That correction action was already recorded with different values.");
    if (observed.status === "recorded") return { id:observed.exampleId, duplicate:true, observationRecorded:false, deleted:observed.exampleId == null };
  }
  const existing = await env.DB.prepare("SELECT id FROM user_correction_examples WHERE user_id = ? AND fingerprint = ?")
    .bind(userId, fingerprint).first();
  const id = existing?.id || makeId();
  if (!existing) {
    const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM user_correction_examples WHERE user_id = ?").bind(userId).first();
    if (Number(count?.count || 0) >= 500) throw new HttpError(429, "Your private correction list is full. Remove an old example before adding another.");
  }
  const now = nowIso();
  const requestId = makeId();
  const result = await env.DB.batch([
    env.DB.prepare(`INSERT INTO user_correction_example_observations
      (user_id,example_id,action_id,fingerprint,request_id,status,created_at) VALUES (?,NULL,?,?,?,'pending',?)
      ON CONFLICT(user_id,action_id) DO UPDATE SET request_id=excluded.request_id
      WHERE status='pending' AND fingerprint=excluded.fingerprint`).bind(userId,actionId,fingerprint,requestId,now),
    env.DB.prepare(`INSERT OR IGNORE INTO user_correction_examples
      (id,user_id,source_text,original_json,before_json,corrected_json,section,area,correction_types_json,fingerprint,occurrence_count,enabled,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,0,1,?,?
      WHERE EXISTS (SELECT 1 FROM user_correction_example_observations WHERE user_id=? AND action_id=? AND request_id=? AND status='pending')
      AND (SELECT COUNT(*) FROM user_correction_examples WHERE user_id=?)<500`)
      .bind(id,userId,sourceText,JSON.stringify(originalJson),JSON.stringify(beforeJson),JSON.stringify(correctedJson),
        correctedJson.section,correctedJson.area,JSON.stringify(correctionTypes),fingerprint,now,now,userId,actionId,requestId,userId),
    env.DB.prepare(`UPDATE user_correction_example_observations SET
      example_id=(SELECT id FROM user_correction_examples WHERE user_id=? AND fingerprint=?),
      status=CASE WHEN EXISTS(SELECT 1 FROM user_correction_examples WHERE user_id=? AND fingerprint=?) THEN 'recorded' ELSE 'pending' END
      WHERE user_id=? AND action_id=? AND request_id=? AND status='pending'`)
      .bind(userId,fingerprint,userId,fingerprint,userId,actionId,requestId),
    env.DB.prepare(`UPDATE user_correction_examples SET
      occurrence_count=(SELECT COUNT(*) FROM user_correction_example_observations o WHERE o.user_id=? AND o.example_id=user_correction_examples.id),
      updated_at=? WHERE user_id=? AND fingerprint=?`).bind(userId,now,userId,fingerprint)
  ]);
  const row = await env.DB.prepare("SELECT example_id AS id,fingerprint,status FROM user_correction_example_observations WHERE user_id=? AND action_id=?")
    .bind(userId,actionId).first();
  if (row?.fingerprint !== fingerprint) throw new HttpError(409,"That correction action was already recorded with different values.");
  if (!row || row.status !== "recorded") throw new HttpError(429, "Your private correction list is full. Remove an old example and explicitly retry; your draft edit remains intact.");
  return { id:row.id,duplicate:Boolean(existing),deleted:row.id==null,observationRecorded:Number(result?.[2]?.meta?.changes || 0)===1 };
}
async function hasJobAccess(env, jobId, userId, write = false) {
  const row = await env.DB.prepare(`
    SELECT jm.permission FROM job_members jm
    WHERE jm.job_id = ? AND jm.user_id = ?
  `).bind(jobId, userId).first();
  if (!row) throw new HttpError(404, "Job not found.");
  if (write && row.permission === "viewer") throw new HttpError(403, "This account has read-only access.");
  return row.permission;
}
async function createSession(request, env, userId) {
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = base64url(tokenBytes);
  const tokenHash = await sha256(token);
  const days = Math.max(1, Math.min(30, Number(env.SESSION_DAYS || 14)));
  const expiresAt = new Date(Date.now() + days * 86400000).toISOString();
  await env.DB.prepare("INSERT INTO sessions (id,user_id,token_hash,expires_at,created_at) VALUES (?,?,?,?,?)")
    .bind(makeId(), userId, tokenHash, expiresAt, nowIso()).run();
  return secureCookie(request, token, days * 86400);
}
async function createUser(env, { email, password, displayName, role = "member" }) {
  const normalized = normalizeEmail(email);
  if (!validEmail(normalized)) throw new HttpError(400, "Enter a valid email address.");
  if (typeof password !== "string" || password.length < 12 || password.length > 200) {
    throw new HttpError(400, "Password must be between 12 and 200 characters.");
  }
  const name = requireString(displayName, "Display name", 100);
  const salt = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await passwordHash(password, salt);
  const id = makeId();
  try {
    await env.DB.prepare("INSERT INTO users (id,email,display_name,password_hash,password_salt,role,created_at) VALUES (?,?,?,?,?,?,?)")
      .bind(id, normalized, name, hash, salt, role, nowIso()).run();
  } catch (error) {
    if (String(error).toLowerCase().includes("unique")) throw new HttpError(409, "An account with that email already exists.");
    throw error;
  }
  return { id, email: normalized, displayName: name, role };
}
function emailActionUnavailableMessage(action) {
  return action === "password_reset"
    ? "Password recovery email is not configured. No email was sent."
    : "Email verification is not configured. No email was sent.";
}
function invalidEmailActionLinkMessage() {
  return "This link is invalid or expired. Request a new link and try again.";
}
async function getRecoveryStatus(request, env) {
  const config = emailDeliveryConfig(request, env);
  return json({
    available: Boolean(config),
    requiresVerifiedEmail: true,
    provider: "Resend"
  });
}
async function requestPasswordReset(request, env) {
  const generic = { ok: true, message: RESET_REQUEST_MESSAGE };
  const body = await bodyJson(request);
  const email = normalizeEmail(body.email);
  if (!validEmail(email) || email.length > 254) return json(generic, 202);
  const config = emailDeliveryConfig(request, env);
  if (!config) throw new HttpError(503, emailActionUnavailableMessage("password_reset"));
  await emailActionRateLimit(request, env, email, "password_reset");
  if (!await resendDomainIsVerified(env, config.senderDomain)) {
    throw new HttpError(503, emailActionUnavailableMessage("password_reset"));
  }
  const user = await env.DB.prepare(`
    SELECT id,email FROM users WHERE email=? COLLATE NOCASE AND email_verified_at IS NOT NULL
  `).bind(email).first();
  if (user) await sendPasswordResetEmail(env, user, config);
  return json(generic, 202);
}
async function requestEmailVerification(request, env) {
  const generic = { ok: true, message: VERIFICATION_REQUEST_MESSAGE };
  const body = await bodyJson(request);
  const email = normalizeEmail(body.email);
  if (!validEmail(email) || email.length > 254) return json(generic, 202);
  const config = emailDeliveryConfig(request, env);
  if (!config) throw new HttpError(503, emailActionUnavailableMessage("email_verification"));
  await emailActionRateLimit(request, env, email, "email_verification");
  if (!await resendDomainIsVerified(env, config.senderDomain)) {
    throw new HttpError(503, emailActionUnavailableMessage("email_verification"));
  }
  const user = await env.DB.prepare(`
    SELECT id,email,email_verified_at AS emailVerifiedAt FROM users WHERE email=? COLLATE NOCASE
  `).bind(email).first();
  if (user && !user.emailVerifiedAt) await sendEmailVerification(env, user, config);
  return json(generic, 202);
}
async function confirmEmailVerification(env, token) {
  if (typeof token !== "string" || token.length < 32 || token.length > 128) {
    throw new HttpError(400, invalidEmailActionLinkMessage());
  }
  const tokenHash = await sha256(token);
  const now = nowIso();
  const claimId = makeId();
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE email_action_tokens SET used_at=?,claim_id=?
      WHERE token_hash=? AND purpose='email_verification' AND used_at IS NULL AND expires_at>?`)
      .bind(now, claimId, tokenHash, now),
    env.DB.prepare(`UPDATE users SET email_verified_at=COALESCE(email_verified_at,?)
      WHERE id=(SELECT user_id FROM email_action_tokens
        WHERE token_hash=? AND purpose='email_verification' AND used_at=? AND claim_id=?)`)
      .bind(now, tokenHash, now, claimId),
    env.DB.prepare(`UPDATE email_action_tokens SET used_at=?,claim_id=?
      WHERE user_id=(SELECT user_id FROM email_action_tokens
        WHERE token_hash=? AND purpose='email_verification' AND used_at=? AND claim_id=?)
        AND purpose='email_verification' AND used_at IS NULL`)
      .bind(now, claimId, tokenHash, now, claimId)
  ]);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1 ||
      Number(results?.[1]?.meta?.changes || 0) !== 1) {
    throw new HttpError(400, invalidEmailActionLinkMessage());
  }
  return json({ ok: true, message: "Email verified. You can now request a password reset." });
}
async function completePasswordReset(request, env) {
  const body = await bodyJson(request);
  const token = body.token;
  if (typeof token !== "string" || token.length < 32 || token.length > 128) {
    throw new HttpError(400, invalidEmailActionLinkMessage());
  }
  if (typeof body.password !== "string" || body.password.length < 12 || body.password.length > 200) {
    throw new HttpError(400, "Password must be between 12 and 200 characters.");
  }
  const tokenHash = await sha256(token);
  const salt = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await passwordHash(body.password, salt);
  const now = nowIso();
  const claimId = makeId();
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE email_action_tokens SET used_at=?,claim_id=?
      WHERE token_hash=? AND purpose='password_reset' AND used_at IS NULL AND expires_at>?`)
      .bind(now, claimId, tokenHash, now),
    env.DB.prepare(`UPDATE users SET password_hash=?,password_salt=?
      WHERE id=(SELECT user_id FROM email_action_tokens
        WHERE token_hash=? AND purpose='password_reset' AND used_at=? AND claim_id=?)
        AND email_verified_at IS NOT NULL`)
      .bind(hash, salt, tokenHash, now, claimId),
    env.DB.prepare(`UPDATE email_action_tokens SET used_at=?,claim_id=?
      WHERE user_id=(SELECT t.user_id FROM email_action_tokens t
        JOIN users u ON u.id=t.user_id
        WHERE t.token_hash=? AND t.purpose='password_reset' AND t.used_at=? AND t.claim_id=?
          AND u.password_hash=? AND u.password_salt=?)
        AND purpose='password_reset' AND used_at IS NULL`)
      .bind(now, claimId, tokenHash, now, claimId, hash, salt),
    env.DB.prepare(`DELETE FROM sessions WHERE user_id=(SELECT t.user_id FROM email_action_tokens t
      JOIN users u ON u.id=t.user_id
      WHERE t.token_hash=? AND t.purpose='password_reset' AND t.used_at=? AND t.claim_id=?
        AND u.password_hash=? AND u.password_salt=?)`)
      .bind(tokenHash, now, claimId, hash, salt)
  ]);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1 ||
      Number(results?.[1]?.meta?.changes || 0) !== 1) {
    throw new HttpError(400, invalidEmailActionLinkMessage());
  }
  return json({ ok: true, message: "Password updated. Sign in with your new password." }, 200, {
    "Set-Cookie": clearCookie(request)
  });
}
function serializeJob(row) {
  return { id: row.id, name: row.name, builder: row.builder, subdivision: row.subdivision, lot: row.lot, address: row.address, status: row.status, permission: row.permission || null, createdAt: row.created_at, updatedAt: row.updated_at };
}
function serializeMeasurement(row) {
  let parsed = null;
  try { parsed = row.parsed_json ? JSON.parse(row.parsed_json) : null; } catch {}
  return { id: row.id, section: row.section, rawTranscript: row.raw_transcript, parsed, status: row.status, message: row.message, createdAt: row.created_at, updatedAt: row.updated_at };
}
async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  if (path === "/api/health" && method === "GET") return json({ ok: true, service: "insulation-takeoff" });

  if (path === "/api/password-recovery/status" && method === "GET") {
    return getRecoveryStatus(request, env);
  }
  if (path === "/api/password-reset/request" && method === "POST") {
    return requestPasswordReset(request, env);
  }
  if (path === "/api/password-reset/complete" && method === "POST") {
    return completePasswordReset(request, env);
  }
  if (path === "/api/email-verification/request" && method === "POST") {
    return requestEmailVerification(request, env);
  }
  if (path === "/api/email-verification/confirm" && method === "POST") {
    const body = await bodyJson(request);
    return confirmEmailVerification(env, body.token);
  }

  if (path === "/api/transcription-status" && method === "GET") {
    await requireUser(request, env);
    return json({ available: Boolean(env.OPENAI_API_KEY), provider: "OpenAI", model: "gpt-transcribe" });
  }

  if (path === "/api/learned-corrections" && method === "GET") {
    const user = await requireUser(request, env);
    const offset = Number(url.searchParams.get("offset") || 0);
    if (!Number.isInteger(offset) || offset < 0 || offset > 500) throw new HttpError(400,"Invalid private correction page.");
    return json(await correctionLearningState(env, user.id, { includeExamples:true, offset }));
  }

  if (path === "/api/learned-corrections" && method === "POST") {
    const user = await requireUser(request, env);
    if (Number(request.headers.get("Content-Length") || 0) > MAX_MEASUREMENT_JSON_BYTES) throw new HttpError(413, "Correction example is too large.");
    const body = await bodyJson(request);
    if (new TextEncoder().encode(JSON.stringify(body)).byteLength > MAX_MEASUREMENT_JSON_BYTES) throw new HttpError(413,"Correction example is too large.");
    try {
      const state = await correctionLearningState(env,user.id);
      if (!state.available) throw new HttpError(503,"Private correction learning storage is not enabled yet. Your measurement edit remains in the draft; no learning example was saved.");
      if (!state.enabled) return json({ available:true,saved:false,disabled:true });
      const saved = await addPrivateCorrectionExample(env, user.id, body);
      return json({ available:true, saved:!saved.deleted, ...saved },201);
    } catch (error) {
      if (isMissingCorrectionLearningStore(error)) throw new HttpError(503, "Private correction learning storage is not enabled yet. Your measurement edit remains in the draft; no learning example was saved.");
      throw error;
    }
  }

  if (path === "/api/learned-corrections/preferences" && method === "PATCH") {
    const user = await requireUser(request, env);
    const body = await bodyJson(request);
    if (typeof body.enabled !== "boolean") throw new HttpError(400, "Choose whether private correction learning is enabled.");
    try {
      await env.DB.prepare(`INSERT INTO correction_learning_preferences (user_id,enabled,updated_at) VALUES (?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at`)
        .bind(user.id,body.enabled ? 1 : 0,nowIso()).run();
      return json({ available: true, enabled: body.enabled });
    } catch (error) {
      if (isMissingCorrectionLearningStore(error)) throw new HttpError(503, "Private correction learning storage is not enabled yet. No preference was changed.");
      throw error;
    }
  }

  const learningExampleMatch = path.match(/^\/api\/learned-corrections\/([^/]+)$/);
  if (learningExampleMatch) {
    const user = await requireUser(request, env);
    const id = decodeURIComponent(learningExampleMatch[1]);
    try {
      if (method === "PATCH") {
        const body = await bodyJson(request);
        if (typeof body.enabled !== "boolean") throw new HttpError(400, "Choose whether this correction is enabled.");
        const result = await env.DB.prepare("UPDATE user_correction_examples SET enabled=?,updated_at=? WHERE id=? AND user_id=?")
          .bind(body.enabled ? 1 : 0,nowIso(),id,user.id).run();
        if (!Number(result.meta?.changes || 0)) throw new HttpError(404, "Private correction example not found.");
        return json({ id, enabled: body.enabled });
      }
      if (method === "DELETE") {
        const result = await env.DB.prepare("DELETE FROM user_correction_examples WHERE id=? AND user_id=?").bind(id,user.id).run();
        if (!Number(result.meta?.changes || 0)) throw new HttpError(404, "Private correction example not found.");
        return json({ ok: true });
      }
    } catch (error) {
      if (isMissingCorrectionLearningStore(error)) throw new HttpError(503, "Private correction learning storage is not enabled yet. No example was changed.");
      throw error;
    }
  }

  if (path === "/api/interpret" && method === "POST") {
    const user = await requireUser(request, env);
    if (!env.OPENAI_API_KEY) throw new HttpError(503, "OpenAI interpretation is not configured on this Worker.");
    if (Number(request.headers.get("Content-Length") || 0) > MAX_MEASUREMENT_JSON_BYTES) throw new HttpError(413, "Transcript request too large. Nothing was saved.");
    const body = await bodyJson(request);
    const transcript = requireString(body.transcript, "Transcript", MAX_TRANSCRIPT_CHARS);
    const jobId = requireString(body.jobId, "Job ID", 200);
    if (body.section != null && !SECTIONS.includes(body.section)) throw new HttpError(400, "Unsupported section context.");
    await hasJobAccess(env, jobId, user.id, true);
    const result = await interpretRecording({ transcript, section: body.section }, env);
    let learning = { available: false, enabled: false, applied: [], suggestions: [], conflicts: [] };
    try {
      const state = await correctionLearningState(env,user.id);
      learning = { available: state.available, enabled: state.enabled, applied: [], suggestions: [], conflicts: [] };
      if (state.available && state.enabled) {
        const sections = [...new Set((result.interpretation?.events || []).filter(event => event.kind==="measurement" && event.section).map(event => event.section))];
        const examples = result.interpretation ? await env.DB.prepare(`
          SELECT id,source_text AS sourceText,original_json AS originalJson,corrected_json AS correctedJson,
            before_json AS beforeJson,correction_types_json AS correctionTypesJson,occurrence_count AS occurrenceCount,enabled
          FROM user_correction_examples WHERE user_id=? AND enabled=1
            AND (json_extract(original_json,'$.section') IS NULL ${sections.length ? `OR json_extract(original_json,'$.section') IN (${sections.map(()=>"?").join(",")})` : ""})
          ORDER BY updated_at DESC,id LIMIT 101
        `).bind(user.id,...sections).all() : {results:[]};
        const reusable = (examples.results || []).slice(0,100).map(row => ({
          id:row.id,sourceText:row.sourceText,originalJson:JSON.parse(row.originalJson),
          beforeJson:JSON.parse(row.beforeJson),
          correctedJson:JSON.parse(row.correctedJson),correctionTypes:JSON.parse(row.correctionTypesJson),
          occurrenceCount:Number(row.occurrenceCount)||0,enabled:row.enabled===1
        }));
        if (result.interpretation) {
          const matched = applyLearnedCorrections(result.interpretation,reusable,true);
          result.interpretation = matched.interpretation;
          learning = { ...learning, applied:matched.applied, suggestions:matched.suggestions, conflicts:matched.conflicts,
            examplesConsidered:reusable.length,limited:(examples.results || []).length>100 };
        }
      }
    } catch {
      // Learning is optional; never make the paid interpretation fail because
      // this user's separate private example store is unavailable.
      learning = { available:false, enabled:false, applied:[], suggestions:[], conflicts:[] };
    }
    return json({ ...result, learning });
  }

  if (path === "/api/transcribe" && method === "POST") {
    const user = await requireUser(request, env);
    if (!env.OPENAI_API_KEY) throw new HttpError(503, "OpenAI transcription is not configured on this Worker.");

    const contentLength = Number(request.headers.get("Content-Length") || 0);
    if (contentLength > MAX_TRANSCRIPTION_BYTES + 64 * 1024) {
      throw new HttpError(413, "This recording is too large. Stop and submit a shorter recording.");
    }
    if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("multipart/form-data")) {
      throw new HttpError(415, "Upload the recording as multipart audio.");
    }

    let form;
    try { form = await request.formData(); }
    catch { throw new HttpError(400, "The audio upload could not be read. Please try recording again."); }
    const audio = form.get("audio");
    const jobId = requireString(form.get("jobId"), "Job ID", 200);
    if (!audio || typeof audio.arrayBuffer !== "function" || typeof audio.size !== "number") {
      throw new HttpError(400, "An audio recording is required.");
    }
    if (!audio.size) throw new HttpError(400, "The recording is empty.");
    if (audio.size > MAX_TRANSCRIPTION_BYTES) {
      throw new HttpError(413, "This recording is too large. Stop and submit a shorter recording.");
    }
    const mimeType = String(audio.type || "").split(";")[0].toLowerCase();
    const supportedAudioTypes = new Set([
      "audio/flac", "audio/mp3", "audio/mpeg", "audio/mpga", "audio/mp4",
      "audio/m4a", "audio/x-m4a", "audio/ogg", "audio/wav", "audio/x-wav",
      "audio/webm"
    ]);
    if (!supportedAudioTypes.has(mimeType)) {
      throw new HttpError(415, "This browser audio format is not supported. Use a current Safari or Chrome browser.");
    }
    await hasJobAccess(env, jobId, user.id, true);

    const upstreamForm = new FormData();
    upstreamForm.set("file", audio, audio.name || (mimeType === "audio/mp4" ? "takeoff.m4a" : "takeoff.webm"));
    upstreamForm.set("model", "gpt-transcribe");
    upstreamForm.set("prompt", TRANSCRIPTION_PROMPT);
    let upstream;
    try {
      upstream = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` },
        body: upstreamForm
      });
    } catch {
      throw new HttpError(502, "OpenAI could not be reached. Check the connection and retry the recording.");
    }

    let result;
    try { result = await upstream.json(); }
    catch { throw new HttpError(502, "OpenAI returned an unreadable transcription response."); }
    if (!upstream.ok) {
      if (upstream.status === 429) throw new HttpError(429, "OpenAI rejected the request because of a rate or billing limit.");
      if (upstream.status === 401 || upstream.status === 403) throw new HttpError(502, "OpenAI rejected the configured API credential.");
      throw new HttpError(502, "OpenAI transcription failed. Retry the recording.");
    }
    const transcript = String(result?.text || "").trim();
    if (!transcript) throw new HttpError(422, "OpenAI did not recognize speech in this recording.");
    if (transcript.length > MAX_TRANSCRIPT_CHARS) {
      throw new HttpError(422, "Recording text exceeds the supported size. No text was truncated or saved; keep your recording and review text.");
    }
    return json({ transcript, model: "gpt-transcribe" });
  }

  if (path === "/api/setup" && method === "POST") {
    const body = await bodyJson(request);
    if (!env.SETUP_TOKEN || typeof body.setupToken !== "string" || body.setupToken !== env.SETUP_TOKEN) {
      throw new HttpError(403, "Invalid setup token.");
    }
    const normalized = normalizeEmail(body.email);
    if (!validEmail(normalized)) throw new HttpError(400, "Enter a valid email address.");
    if (typeof body.password !== "string" || body.password.length < 12 || body.password.length > 200) {
      throw new HttpError(400, "Password must be between 12 and 200 characters.");
    }
    const displayName = requireString(body.displayName, "Display name", 100);
    const salt = base64url(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await passwordHash(body.password, salt);
    const id = makeId();
    // A single conditional INSERT makes first-admin creation atomic under concurrent requests.
    const inserted = await env.DB.prepare(`
      INSERT INTO users (id,email,display_name,password_hash,password_salt,role,created_at)
      SELECT ?,?,?,?,?, 'admin', ? WHERE NOT EXISTS (SELECT 1 FROM users)
    `).bind(id, normalized, displayName, hash, salt, nowIso()).run();
    if (!Number(inserted.meta?.changes || 0)) {
      throw new HttpError(409, "Initial setup has already been completed.");
    }
    const user = { id, email: normalized, displayName, role: "admin" };
    const cookie = await createSession(request, env, user.id);
    return json({ user }, 201, { "Set-Cookie": cookie });
  }

  if (path === "/api/login" && method === "POST") {
    const body = await bodyJson(request);
    const email = normalizeEmail(body.email);
    if (!validEmail(email) || typeof body.password !== "string" || body.password.length > 200) {
      throw new HttpError(401, "Email or password is incorrect.");
    }
    const keys = await rateLimitKeys(request, email);
    await env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at < ?").bind(new Date(Date.now() - 86400000).toISOString()).run();
    const recent = await env.DB.prepare(`
      SELECT
        SUM(CASE WHEN ip_key = ? THEN 1 ELSE 0 END) AS ip_count,
        SUM(CASE WHEN email_key = ? THEN 1 ELSE 0 END) AS email_count
      FROM login_attempts WHERE attempted_at > ?
    `).bind(keys.ip, keys.email, new Date(Date.now() - 15 * 60000).toISOString()).first();
    if (Number(recent?.ip_count || 0) >= 20 || Number(recent?.email_count || 0) >= 8) {
      throw new HttpError(429, "Too many sign-in attempts. Wait 15 minutes and try again.");
    }
    const row = await env.DB.prepare("SELECT id,email,display_name,password_hash,password_salt,role FROM users WHERE email = ?").bind(email).first();
    const validPassword = row ? await verifyPassword(body.password, row.password_salt, row.password_hash) : false;
    if (!validPassword) {
      await env.DB.prepare("INSERT INTO login_attempts (ip_key,email_key,attempted_at) VALUES (?,?,?)")
        .bind(keys.ip, keys.email, nowIso()).run();
      throw new HttpError(401, "Email or password is incorrect.");
    }
    await env.DB.prepare("DELETE FROM login_attempts WHERE ip_key = ? OR email_key = ?").bind(keys.ip, keys.email).run();
    const cookie = await createSession(request, env, row.id);
    return json({ user: { id: row.id, email: row.email, displayName: row.display_name, role: row.role } }, 200, { "Set-Cookie": cookie });
  }

  if (path === "/api/logout" && method === "POST") {
    const token = parseCookies(request)[SESSION_COOKIE];
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    return json({ ok: true }, 200, { "Set-Cookie": clearCookie(request) });
  }

  if (path === "/api/me" && method === "GET") {
    const user = await currentUser(request, env);
    if (!user) {
      const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM users").first();
      if (!Number(count?.count || 0)) throw new HttpError(428, "SETUP_REQUIRED");
      throw new HttpError(401, "Please sign in.");
    }
    return json({ user: { id: user.id, email: user.email, displayName: user.displayName, role: user.role } });
  }

  if (path === "/api/users" && method === "POST") {
    await requireAdmin(request, env);
    const body = await bodyJson(request);
    const user = await createUser(env, body);
    return json({ user }, 201);
  }

  if (path === "/api/jobs" && method === "GET") {
    const user = await requireUser(request, env);
    const result = await env.DB.prepare(`
      SELECT j.*,jm.permission FROM jobs j JOIN job_members jm ON jm.job_id = j.id
      WHERE jm.user_id = ? ORDER BY j.updated_at DESC
    `).bind(user.id).all();
    return json({ jobs: (result.results || []).map(serializeJob) });
  }

  if (path === "/api/jobs" && method === "POST") {
    const user = await requireUser(request, env);
    const body = await bodyJson(request);
    const id = makeId(), now = nowIso();
    const name = requireString(body.name, "Job name");
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO jobs (id,name,builder,subdivision,lot,address,status,created_by,created_at,updated_at)
        VALUES (?,?,?,?,? ,?,'In progress',?,?,?)`).bind(id, name, body.builder || "", body.subdivision || "", body.lot || "", body.address || "", user.id, now, now),
      env.DB.prepare("INSERT INTO job_members (job_id,user_id,permission) VALUES (?,?,?)").bind(id, user.id, "owner")
    ]);
    const row = await env.DB.prepare("SELECT * FROM jobs WHERE id = ?").bind(id).first();
    return json({ job: serializeJob(row) }, 201);
  }

  const jobMatch = path.match(/^\/api\/jobs\/([^/]+)$/);
  if (jobMatch && method === "DELETE") {
    const user = await requireUser(request,env);
    const id = decodeURIComponent(jobMatch[1]);
    const permission = await hasJobAccess(env,id,user.id);
    if (permission !== "owner") throw new HttpError(403,"Only the job owner can delete this saved job and its takeoff.");
    const result = await env.DB.prepare("DELETE FROM jobs WHERE id=?").bind(id).run();
    if (!Number(result?.meta?.changes ?? result?.changes ?? 0)) throw new HttpError(404,"Job not found.");
    return json({ok:true,deletedJobId:id});
  }
  if (jobMatch && method === "PATCH") {
    const user = await requireUser(request, env);
    const id = decodeURIComponent(jobMatch[1]);
    await hasJobAccess(env, id, user.id, true);
    const body = await bodyJson(request);
    const allowed = ["name", "builder", "subdivision", "lot", "address", "status"];
    const assignments = [];
    const values = [];
    for (const key of allowed) {
      if (Object.hasOwn(body, key)) {
        if (key === "status" && !["In progress", "Completed"].includes(body[key])) throw new HttpError(400, "Invalid job status.");
        if (key === "name") requireString(body[key], "Job name");
        assignments.push(`${key} = ?`);
        values.push(key === "name" ? String(body[key]).trim() : String(body[key] ?? ""));
      }
    }
    if (!assignments.length) throw new HttpError(400, "No supported fields provided.");
    assignments.push("updated_at = ?");
    values.push(nowIso(), id);
    await env.DB.prepare(`UPDATE jobs SET ${assignments.join(", ")} WHERE id = ?`).bind(...values).run();
    const row = await env.DB.prepare("SELECT * FROM jobs WHERE id = ?").bind(id).first();
    return json({ job: serializeJob(row) });
  }

  const shareMatch = path.match(/^\/api\/jobs\/([^/]+)\/members$/);
  if (shareMatch && method === "POST") {
    const user = await requireUser(request, env);
    const jobId = decodeURIComponent(shareMatch[1]);
    const permission = await hasJobAccess(env, jobId, user.id, true);
    if (permission !== "owner" && user.role !== "admin") throw new HttpError(403, "Only the job owner or an administrator can share this job.");
    const body = await bodyJson(request);
    const email = normalizeEmail(body.email);
    if (!validEmail(email)) throw new HttpError(400, "Enter a valid team member email.");
    const member = await env.DB.prepare("SELECT id,email,display_name FROM users WHERE email = ?").bind(email).first();
    if (!member) throw new HttpError(404, "No registered account uses that email. Create the team account first.");
    const memberPermission = body.permission === "viewer" ? "viewer" : "editor";
    await env.DB.prepare(`INSERT INTO job_members (job_id,user_id,permission) VALUES (?,?,?)
      ON CONFLICT(job_id,user_id) DO UPDATE SET permission=excluded.permission`)
      .bind(jobId, member.id, memberPermission).run();
    return json({ ok: true, member: { email: member.email, displayName: member.display_name, permission: memberPermission } });
  }

  const measurementsMatch = path.match(/^\/api\/jobs\/([^/]+)\/measurements$/);
  if (measurementsMatch) {
    const user = await requireUser(request, env);
    const jobId = decodeURIComponent(measurementsMatch[1]);
    await hasJobAccess(env, jobId, user.id, method !== "GET");
    if (method === "GET") {
      const result = await env.DB.prepare("SELECT * FROM measurements WHERE job_id = ? ORDER BY created_at ASC").bind(jobId).all();
      return json({ measurements: (result.results || []).map(serializeMeasurement) });
    }
    if (method === "POST") {
      const body = await bodyJson(request);
      const id = makeId(), now = nowIso();
      const transcript = measurementTranscript(body.rawTranscript);
      const section = body.section ? String(body.section).slice(0, 100) : null;
      const parsedJson = measurementJson(body.parsed);
      const status = String(body.status || "needs_review").slice(0, 40);
      const message = String(body.message || "").slice(0, 1000);
      await env.DB.prepare(`INSERT INTO measurements (id,job_id,section,raw_transcript,parsed_json,status,message,created_by,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(id, jobId, section, transcript, parsedJson, status, message, user.id, now, now).run();
      await env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE id = ?").bind(now, jobId).run();
      const row = await env.DB.prepare("SELECT * FROM measurements WHERE id = ?").bind(id).first();
      return json({ measurement: serializeMeasurement(row) }, 201);
    }
  }

  const measurementMatch = path.match(/^\/api\/measurements\/([^/]+)$/);
  if (measurementMatch) {
    const user = await requireUser(request, env);
    const id = decodeURIComponent(measurementMatch[1]);
    const row = await env.DB.prepare("SELECT * FROM measurements WHERE id = ?").bind(id).first();
    if (!row) throw new HttpError(404, "Measurement not found.");
    await hasJobAccess(env, row.job_id, user.id, true);
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM measurements WHERE id = ?").bind(id).run();
      await env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE id = ?").bind(nowIso(), row.job_id).run();
      return json({ ok: true });
    }
    if (method === "PATCH") {
      const body = await bodyJson(request);
      const section = body.section == null ? row.section : String(body.section).slice(0, 100);
      const transcript = body.rawTranscript == null ? row.raw_transcript : measurementTranscript(body.rawTranscript);
      const parsedJson = body.parsed === undefined ? row.parsed_json : measurementJson(body.parsed);
      const status = body.status == null ? row.status : String(body.status).slice(0, 40);
      const message = body.message == null ? row.message : String(body.message).slice(0, 1000);
      const now = nowIso();
      await env.DB.prepare(`UPDATE measurements SET section=?,raw_transcript=?,parsed_json=?,status=?,message=?,updated_at=? WHERE id=?`)
        .bind(section, transcript, parsedJson, status, message, now, id).run();
      await env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE id = ?").bind(now, row.job_id).run();
      const updated = await env.DB.prepare("SELECT * FROM measurements WHERE id = ?").bind(id).first();
      return json({ measurement: serializeMeasurement(updated) });
    }
  }

  return json({ error: "API route not found." }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (request.method === "OPTIONS") {
        const headers = corsHeaders(request);
        if (!headers["Access-Control-Allow-Origin"]) {
          return json({ error: "Cross-origin request blocked." }, 403);
        }
        return new Response(null, { status: 204, headers });
      }
      let response;
      try {
        if (!["GET", "HEAD"].includes(request.method)) await enforceSameOrigin(request);
        response = await handleApi(request, env, url);
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 500;
        response = json({ error: status === 500 ? "Internal server error." : error.message }, status);
      }
      return withCors(request, response);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Application assets are not configured.", { status: 503 });
  }
};