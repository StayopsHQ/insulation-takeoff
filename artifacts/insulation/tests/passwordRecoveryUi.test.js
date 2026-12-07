import test from "node:test";
import assert from "node:assert/strict";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";

test("login links expose reset and email-verification request screens without account-specific copy", async () => {
  const app = await voiceAppHarness();
  app.evaluate("state.user=null; state.activeJob=null; renderAuth();");
  assert.match(app.node("#app").innerHTML, /Forgot password\?/);
  assert.match(app.node("#app").innerHTML, /Verify email/);

  await app.click("forgotPassword");
  assert.match(app.node("#app").innerHTML, /Enter your account email/);
  assert.match(app.node("#recoveryDeliveryStatus").textContent, /not configured/i);
  assert.equal(app.node("#sendPasswordReset").disabled, true);
  app.node("#recoveryEmail").value = "greg@example.test";
  await app.node("#passwordResetRequestForm").events.submit({ preventDefault() {} });
  assert.match(app.node("#passwordResetRequestMessage").textContent, /not configured|No email was sent/i);
  assert.equal(app.calls.includes("password-reset-request"), false);
  assert.doesNotMatch(app.node("#passwordResetRequestMessage").textContent, /account exists|email is registered/i);

  await app.click("recoveryBackToSignIn");
  await app.click("verifyEmail");
  assert.match(app.node("#app").innerHTML, /Verify your email/);
  assert.match(app.node("#app").innerHTML, /address already on file/);
  assert.equal(app.node("#sendEmailVerification").disabled, true);
});

test("configured reset request uses the generic response and submits only the entered address", async () => {
  const app = await voiceAppHarness();
  app.api.recoveryAvailable = true;
  app.evaluate("state.user=null; state.activeJob=null; renderAuth(false,'request-reset','greg@example.test');");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(app.node("#sendPasswordReset").disabled, false);
  app.node("#recoveryEmail").value = "greg@example.test";
  await app.node("#passwordResetRequestForm").events.submit({ preventDefault() {} });
  assert.equal(app.calls.filter(call => call === "password-reset-request").length, 1);
  assert.equal(app.api.lastRecoveryEmail, "greg@example.test");
  assert.match(app.node("#passwordResetRequestMessage").textContent, /If the address belongs to a verified account/);
});

test("reset form keeps the token out of the page and submits it only with the new password", async () => {
  const app = await voiceAppHarness();
  app.evaluate(`state.user=null; state.activeJob=null; renderAuth(false,"set-password","","test-only-reset-token");`);
  assert.match(app.node("#app").innerHTML, /Set a new password/);
  assert.match(app.node("#app").innerHTML, /type="password"/);
  assert.doesNotMatch(app.node("#app").innerHTML, /test-only-reset-token/);
  assert.equal(app.node("#newPassword").disabled, false);
  app.node("#newPassword").value = "correct-horse-battery";
  app.node("#confirmNewPassword").value = "correct-horse-battery";
  await app.node("#setNewPasswordForm").events.submit({ preventDefault() {} });
  assert.equal(app.calls.includes("password-reset-complete"), true);
  assert.deepEqual(app.api.lastReset, { token: "test-only-reset-token", password: "correct-horse-battery" });
  assert.match(app.node("#resetActionMessage").textContent, /Password updated/);
  assert.equal(app.node("#setNewPasswordForm").hidden, true);
});

test("verification link confirmation requires explicit user action", async () => {
  const app = await voiceAppHarness();
  app.evaluate(`state.user=null; state.activeJob=null; renderAuth(false,"verify-email","","test-only-verification-token");`);
  assert.match(app.node("#app").innerHTML, /Select Verify email/);
  assert.doesNotMatch(app.node("#app").innerHTML, /test-only-verification-token/);
  assert.equal(app.calls.includes("email-verification-confirm"), false);
  await app.click("confirmEmailVerification");
  assert.equal(app.api.lastVerificationToken, "test-only-verification-token");
  assert.match(app.node("#emailVerificationMessage").textContent, /Email verified/);
  assert.equal(app.node("#confirmEmailVerification").hidden, true);
});

test("email action fragments are captured in memory and immediately removed from browser history", async () => {
  const app = await voiceAppHarness();
  const resetToken = "reset-fragment-token-that-is-long-enough";
  app.window.location.href = `https://takeoff.test/#reset=${resetToken}`;
  await app.evaluate("bootstrap()");
  assert.equal(app.historyUpdates.at(-1)[2], "/");
  assert.match(app.node("#app").innerHTML, /Set a new password/);
  assert.doesNotMatch(app.node("#app").innerHTML, new RegExp(resetToken));

  const verificationToken = "verify-fragment-token-that-is-long-enough";
  app.window.location.href = `https://takeoff.test/#verify=${verificationToken}`;
  await app.evaluate("bootstrap()");
  assert.equal(app.historyUpdates.at(-1)[2], "/");
  assert.match(app.node("#app").innerHTML, /Select Verify email/);
  assert.doesNotMatch(app.node("#app").innerHTML, new RegExp(verificationToken));
});
