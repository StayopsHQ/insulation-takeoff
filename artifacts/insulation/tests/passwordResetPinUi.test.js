import test from "node:test";
import assert from "node:assert/strict";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";

test("Forgot password opens a PIN reset form and clearly disables it when the secret is unavailable", async () => {
  const app = await voiceAppHarness();
  app.evaluate("state.user=null; state.activeJob=null; renderAuth();");
  assert.match(app.node("#app").innerHTML, /Forgot password\?/);
  assert.doesNotMatch(app.node("#app").innerHTML, /Verify email|Request reset link|Resend/i);

  await app.click("forgotPassword");
  assert.match(app.node("#app").innerHTML, /Recovery PIN/);
  assert.match(app.node("#passwordResetStatus").textContent, /not configured|unavailable/i);
  assert.equal(app.node("#recoveryPin").disabled, true);
  assert.equal(app.node("#submitPasswordReset").disabled, true);
  await app.node("#passwordResetPinForm").events.submit({ preventDefault() {} });
  assert.equal(app.calls.includes("password-reset-pin"), false);
});

test("configured PIN form submits once, clears secrets on success, and exposes no email path", async () => {
  const app = await voiceAppHarness();
  app.api.recoveryAvailable = true;
  app.evaluate("state.user=null; state.activeJob=null; renderAuth(false,'request-reset');");
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(app.node("#recoveryPin").disabled, false);
  assert.equal(app.node("#submitPasswordReset").disabled, false);
  assert.match(app.node("#app").innerHTML, /id="recoveryPin"[^>]*type="password"/);
  assert.equal(app.node("#recoveryPin").value, "");
  assert.match(app.node("#passwordResetStatus").textContent, /never stored/i);

  app.node("#recoveryPin").value = "test-only-pin-123";
  app.node("#newPassword").value = "a-new-strong-password";
  app.node("#confirmNewPassword").value = "a-new-strong-password";
  await app.node("#passwordResetPinForm").events.submit({ preventDefault() {} });

  assert.equal(app.calls.filter(call => call === "password-reset-pin").length, 1);
  assert.deepEqual(app.api.lastReset, {
    recoveryPin: "test-only-pin-123",
    password: "a-new-strong-password"
  });
  assert.equal(app.node("#recoveryPin").value, "");
  assert.equal(app.node("#newPassword").value, "");
  assert.equal(app.node("#confirmNewPassword").value, "");
  assert.match(app.node("#passwordResetMessage").textContent, /Password updated/);
  assert.equal(app.node("#submitPasswordReset").disabled, true);
});

test("mismatched passwords do not call the reset endpoint", async () => {
  const app = await voiceAppHarness();
  app.api.recoveryAvailable = true;
  app.evaluate("state.user=null; state.activeJob=null; renderAuth(false,'request-reset');");
  await Promise.resolve();
  await Promise.resolve();
  app.node("#recoveryPin").value = "test-only-pin-123";
  app.node("#newPassword").value = "a-new-strong-password";
  app.node("#confirmNewPassword").value = "different-password";
  await app.node("#passwordResetPinForm").events.submit({ preventDefault() {} });

  assert.equal(app.calls.includes("password-reset-pin"), false);
  assert.match(app.node("#passwordResetMessage").textContent, /do not match/i);
});

test("legacy reset and verification links are removed and never open email-reset screens", async () => {
  const app = await voiceAppHarness();
  for (const legacyHash of [
    "#reset=legacy-token-value",
    "#verify=legacy-verification-token"
  ]) {
    app.window.location.href = `https://takeoff.test/${legacyHash}`;
    await app.evaluate("bootstrap()");
    assert.equal(app.historyUpdates.at(-1)[2], "/");
    assert.match(app.node("#app").innerHTML, /Sign in/);
    assert.doesNotMatch(app.node("#app").innerHTML, /Set a new password|Verify your email|legacy-token/i);
  }
});
