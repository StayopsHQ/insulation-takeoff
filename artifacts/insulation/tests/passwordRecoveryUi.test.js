import test from "node:test";
import assert from "node:assert/strict";
import { voiceAppHarness } from "./helpers/voiceAppHarness.js";

test("login exposes a password recovery screen with non-enumerating unavailable messaging", async () => {
  const app = await voiceAppHarness();
  app.evaluate("state.user=null; state.activeJob=null; renderAuth();");
  assert.match(app.node("#app").innerHTML, /Forgot password\?/);

  await app.click("forgotPassword");
  const html = app.node("#app").innerHTML;
  assert.match(html, /Enter the verified email address/);
  assert.match(html, /single-use reset link/);
  assert.match(html, /Password recovery email is not configured/);
  assert.match(html, /id="passwordResetRequestForm"/);

  let prevented = false;
  await app.node("#passwordResetRequestForm").events.submit({
    preventDefault() { prevented = true; }
  });
  assert.equal(prevented, true);
  assert.match(app.node("#passwordResetRequestMessage").textContent, /No email was sent/);
  assert.doesNotMatch(app.node("#passwordResetRequestMessage").textContent, /account exists|email is registered/i);
  assert.equal(app.calls.includes("password-reset"), false);
});

test("set-new-password screen never exposes or submits a reset token while recovery is unavailable", async () => {
  const app = await voiceAppHarness();
  app.evaluate(`state.user=null; state.activeJob=null; renderAuth(false,"set-password","","test-only-reset-token");`);
  const html = app.node("#app").innerHTML;
  assert.match(html, /Set a new password/);
  assert.match(html, /No password has been changed/);
  assert.match(html, /type="password"[^>]*disabled/);
  assert.match(html, /Set new password<\/button>/);
  assert.match(html, /disabled>Set new password/);
  assert.doesNotMatch(html, /test-only-reset-token/);

  await app.click("recoveryBackToSignIn");
  assert.match(app.node("#app").innerHTML, /Sign in/);
  assert.match(app.node("#app").innerHTML, /Forgot password\?/);
});
