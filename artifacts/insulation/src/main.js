import { api } from "./api.js";
import { parseTranscript, detectSection, normalizeSectionContext } from "./parser.js";
import { appendConfirmedSegments, appendPendingVoiceText, pendingVoiceSegments, removeConfirmedInterim, replaceRunUnconfirmedSegments, shouldSaveVoiceResult, recordingTranscript, formatRecordingElapsed } from "./voiceSession.js";
import { isNativePlatform, isWhisperKitAvailable, WhisperVoice } from "./voiceTranscription.js";
import { createNativeVoiceRecorder, NATIVE_VOICE_REQUIRED } from "./nativeVoiceRecorder.js";
import { createBrowserVoiceRecorder, isBrowserAudioAvailable } from "./browserVoiceRecorder.js";
import { renderVoiceTakeoff } from "./voiceTakeoffView.js";
import { createCompletedTakeoffPdf } from "./takeoffPdf.js";
import { parseVoiceBatch, recalculateBatchItem, changeBatchSection, batchReadyItems, upgradeVoiceBatch } from "./voiceBatch.js";
import { renderVoiceBatchReview } from "./voiceBatchView.js";
import { renderTakeoffTotals } from "./takeoffTotalsView.js";
import { interpretedVoiceBatch, refreshInterpretedReview, measurementText } from "./interpretedBatch.js";
import { formRowChoices, resolveFormRow } from "./takeoffFormRows.js";
import { batchItemSnapshot, makeCorrectionExample, correctionSnapshot, describeCorrectionSnapshot } from "./correctionLearning.js";
import { renderChoiceField, readChoiceValue } from "./choiceField.js";

const app = document.querySelector("#app");
const state = {
  user: null, jobs: [], activeJob: null, entries: [], section: null, material: null,
  voiceReady: false, voiceRecording: false, voicePaused: false, voiceBusy: false,
  voiceSegments: [], voiceUnconfirmed: [], voiceRunId: null, voiceCurrentText: "", voiceTranscript: "", voicePendingText: "",
  pendingVoiceCorrection: null, voiceQueue: Promise.resolve(),
  voiceStarting: false, voiceReviewOpen: false, voiceReviewText: "", voiceReviewProcessed: false,
  voiceContext: null, voiceElapsedMs: 0, voiceTickStartedAt: null, manualDraft: "",
  voiceSaveProgress: 0, voiceSaveProgressText: "", choiceDrafts:{},
  voiceBatch: null,
  correctionLearning: { available:null, enabled:true, examples:[], loading:false },
  correctionLearningPanelOpen:false,
  browserTranscriptionAvailable: false, transcriptionStatusChecked: false, transcriptionStatusLoading: false,
  browserAudioBlob: null,
  busy: false, takeoffPdfUrl: null, takeoffPdfBusy: false
};
let recordingTimer = null;
let learningRevision = 0;
let correctionActionSerial = 0;
const correctionActionId = () => globalThis.crypto?.randomUUID?.() ||
  `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${++correctionActionSerial}`;
const nativeRecorder = createNativeVoiceRecorder({
  plugin: WhisperVoice,
  isAvailable: isWhisperKitAvailable,
  onUpdate: queueVoiceUpdate,
  onStatus: updateModelStatus,
  onError: handleRecordingError
});
const browserRecorder = createBrowserVoiceRecorder({
  onError: error => {
    state.voiceRecording = false;
    state.voicePaused = false;
    state.voiceBusy = false;
    freezeRecordingClock();
    setMessage(`Browser recording stopped: ${error.message}`, "error");
    updateRecordingControls();
  },
  onLimit: () => {
    if (state.voiceRecording) {
      pauseVoiceTranscription();
      setMessage("Recording paused at the upload size limit. Tap Stop when you are ready to transcribe this recording.");
    }
  }
});

const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));
const formatDate = value => value ? new Date(value).toLocaleString() : "";
const setMessage = (message, type = "info") => {
  const node = document.querySelector("#flash");
  if (node) {
    node.textContent = message;
    node.dataset.type = type;
  }
};
const button = (label, id, klass = "") => `<button id="${id}" class="${klass}">${label}</button>`;
function choiceSelection(key,options,fallback="") {
  const available=new Set(options.map(String));
  const value=state.choiceDrafts[key] ?? fallback;
  if(value && !available.has(String(value))) {
    delete state.choiceDrafts[key];
    return "";
  }
  return value || "";
}
function selectedChoice(selector,key) {
  return readChoiceValue(selector,document) || state.choiceDrafts[key] || "";
}

function renderShell(content, { jobsLanding = false } = {}) {
  app.innerHTML = `
    ${jobsLanding ? `
      <header class="jobs-topbar">
        <button id="jobsMenuToggle" class="jobs-menu-toggle" type="button" aria-label="Open navigation menu" aria-controls="jobsNavigation" aria-expanded="false">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
        </button>
        <div class="jobs-brand">
          <span class="jobs-logo-wrap"><img src="/fulcher-logo.png" alt="Fulcher #1" class="jobs-brand-logo"></span>
          <span class="jobs-brand-copy"><strong>INSULATION TAKEOFF</strong><small>JOB CALCULATOR</small></span>
        </div>
        ${state.user ? `
          <details class="jobs-profile">
            <summary aria-label="Open profile menu">
              <svg class="jobs-profile-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c.5-3.2 3.1-5 7-5s6.5 1.8 7 5"/></svg>
              <span>${escapeHtml(state.user.displayName)}</span>
              <svg class="jobs-profile-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>
            </summary>
            <div class="jobs-profile-menu"><button id="logout" type="button">Sign Out</button></div>
          </details>` : ""}
        <nav id="jobsNavigation" class="jobs-nav-menu" aria-label="Main navigation" hidden>
          <button type="button" data-jobs-destination="jobs">Your Jobs</button>
          <button type="button" data-jobs-destination="new">New Job</button>
        </nav>
      </header>` : `
      <header class="topbar ${state.activeJob ? "topbar-job" : ""}">
        ${state.activeJob ? `<button id="back" class="topbar-back" aria-label="Back to saved jobs">←</button>` : ""}
        <div class="app-brand">
          <img src="/fulcher-logo.png" alt="Fulcher #1" class="brand-logo">
          <span><strong>INSULATION TAKEOFF</strong><small>Voice-first job calculator</small></span>
        </div>
        ${state.user ? `<div class="account"><span>${escapeHtml(state.user.displayName)}</span><button id="logout" class="subtle">Sign out</button></div>` : ""}
      </header>`}
    <main class="${jobsLanding ? "jobs-main" : ""}">${content}</main>
    <div id="flash" class="flash" role="status" aria-live="polite"></div>`;
  document.querySelector("#logout")?.addEventListener("click", logout);
  if (jobsLanding) {
    const menu = document.querySelector("#jobsNavigation");
    const toggle = document.querySelector("#jobsMenuToggle");
    toggle.addEventListener("click", () => {
      menu.hidden = !menu.hidden;
      toggle.setAttribute("aria-expanded", String(!menu.hidden));
      toggle.setAttribute("aria-label", menu.hidden ? "Open navigation menu" : "Close navigation menu");
    });
    document.querySelectorAll("[data-jobs-destination]").forEach(node => node.addEventListener("click", () => {
      if (node.dataset.jobsDestination === "new") renderNewJob();
      else renderDashboard();
    }));
  }
}

function renderAuth(setup = false, recoveryView = "login", recoveryEmail = "", resetToken = "") {
  const returnToLogin = () => renderAuth();
  if (!setup && ["request-reset", "request-verification"].includes(recoveryView)) {
    const verification = recoveryView === "request-verification";
    const formId = verification ? "emailVerificationRequestForm" : "passwordResetRequestForm";
    const messageId = verification ? "emailVerificationRequestMessage" : "passwordResetRequestMessage";
    const buttonId = verification ? "sendEmailVerification" : "sendPasswordReset";
    const heading = verification ? "Verify your email" : "Forgot password?";
    const description = verification
      ? "Enter the email address on your account. Verification links are sent only to the address already on file."
      : "Enter your account email. Only verified account addresses can receive a single-use reset link.";
    renderShell(`
      <section class="auth-card card">
        <h1>${heading}</h1>
        <p>${description}</p>
        <p id="recoveryDeliveryStatus" class="auth-recovery-notice" role="status" aria-live="polite">Checking email delivery setup…</p>
        <form id="${formId}">
          <label>Email<input id="recoveryEmail" type="email" autocomplete="email" value="${escapeHtml(recoveryEmail)}" required></label>
          <button id="${buttonId}" type="submit" class="primary block" disabled>${verification ? "Request verification link" : "Request reset link"}</button>
          <p id="${messageId}" class="error" role="alert" aria-live="polite"></p>
        </form>
        <button id="recoveryBackToSignIn" type="button" class="text-link">Back to sign in</button>
      </section>`);
    let deliveryAvailable = false;
    const submitButton = document.querySelector(`#${buttonId}`);
    const statusNode = document.querySelector("#recoveryDeliveryStatus");
    const messageNode = document.querySelector(`#${messageId}`);
    document.querySelector(`#${formId}`).addEventListener("submit", async event => {
      event.preventDefault();
      if (!deliveryAvailable) {
        messageNode.textContent = "Email delivery is not configured. No email was sent.";
        return;
      }
      submitButton.disabled = true;
      messageNode.textContent = "";
      try {
        const email = document.querySelector("#recoveryEmail").value.trim();
        const result = verification
          ? await api.requestEmailVerification(email)
          : await api.requestPasswordReset(email);
        messageNode.textContent = result.message;
        messageNode.className = "auth-recovery-notice";
      } catch (error) {
        messageNode.textContent = error.message || "Email delivery is unavailable. No email was sent.";
        messageNode.className = "error";
      } finally {
        submitButton.disabled = false;
      }
    });
    document.querySelector("#recoveryBackToSignIn").addEventListener("click", returnToLogin);
    api.passwordRecoveryStatus().then(result => {
      deliveryAvailable = Boolean(result.available);
      submitButton.disabled = !deliveryAvailable;
      statusNode.textContent = deliveryAvailable
        ? "Email settings are present. The sender domain is checked before sending, and requests receive the same response whether or not an account matches."
        : "Email delivery is not configured. No email will be sent until the app owner configures Resend and a verified sending domain.";
    }).catch(() => {
      deliveryAvailable = false;
      submitButton.disabled = true;
      statusNode.textContent = "Email delivery setup could not be checked. No email will be sent.";
    });
    return;
  }
  if (!setup && recoveryView === "set-password") {
    const hasToken = Boolean(resetToken);
    renderShell(`
      <section class="auth-card card">
        <h1>Set a new password</h1>
        <p>Reset links expire after 30 minutes and can be used once. Your password is never emailed.</p>
        <p id="resetActionMessage" class="auth-recovery-notice" role="status" aria-live="polite">${hasToken
          ? "Choose a new password with at least 12 characters."
          : "This reset link is missing. Request a new link."}</p>
        <form id="setNewPasswordForm" ${hasToken ? "" : "hidden"}>
          <label>New password<input id="newPassword" type="password" autocomplete="new-password" minlength="12" maxlength="200" required></label>
          <label>Confirm new password<input id="confirmNewPassword" type="password" autocomplete="new-password" minlength="12" maxlength="200" required></label>
          <button id="submitNewPassword" type="submit" class="primary block">Set new password</button>
        </form>
        <button id="recoveryBackToSignIn" type="button" class="text-link">Back to sign in</button>
      </section>`);
    document.querySelector("#setNewPasswordForm").addEventListener("submit", async event => {
      event.preventDefault();
      const message = document.querySelector("#resetActionMessage");
      const password = document.querySelector("#newPassword").value;
      if (password !== document.querySelector("#confirmNewPassword").value) {
        message.className = "error";
        message.textContent = "The passwords do not match.";
        return;
      }
      const submit = document.querySelector("#submitNewPassword");
      submit.disabled = true;
      message.className = "auth-recovery-notice";
      message.textContent = "Updating password…";
      try {
        const result = await api.completePasswordReset(resetToken, password);
        document.querySelector("#setNewPasswordForm").hidden = true;
        document.querySelector("#newPassword").value = "";
        document.querySelector("#confirmNewPassword").value = "";
        resetToken = "";
        message.textContent = result.message;
      } catch (error) {
        message.className = "error";
        message.textContent = error.message || "This link is invalid or expired. Request a new link.";
        submit.disabled = false;
      }
    });
    document.querySelector("#recoveryBackToSignIn").addEventListener("click", returnToLogin);
    return;
  }
  if (!setup && recoveryView === "verify-email") {
    const hasToken = Boolean(resetToken);
    renderShell(`
      <section class="auth-card card">
        <h1>Verify your email</h1>
        <p>This link is single-use and expires after 24 hours.</p>
        <p id="emailVerificationMessage" class="auth-recovery-notice" role="status" aria-live="polite">${hasToken
          ? "Select Verify email to confirm this address."
          : "This verification link is missing. Request a new link."}</p>
        <button id="confirmEmailVerification" type="button" class="primary block" ${hasToken ? "" : "disabled"}>Verify email</button>
        <button id="recoveryBackToSignIn" type="button" class="text-link">Back to sign in</button>
      </section>`);
    document.querySelector("#confirmEmailVerification").addEventListener("click", async () => {
      const button = document.querySelector("#confirmEmailVerification");
      const message = document.querySelector("#emailVerificationMessage");
      button.disabled = true;
      message.textContent = "Verifying email…";
      try {
        const result = await api.confirmEmailVerification(resetToken);
        resetToken = "";
        message.textContent = result.message;
        button.hidden = true;
      } catch (error) {
        message.className = "error";
        message.textContent = error.message || "This link is invalid or expired. Request a new link.";
        button.disabled = false;
      }
    });
    document.querySelector("#recoveryBackToSignIn").addEventListener("click", returnToLogin);
    return;
  }
  renderShell(`
    <section class="auth-card card">
      <h1>${setup ? "Create the first account" : "Sign in"}</h1>
      <p>${setup ? "Use the one-time setup token configured for this environment to create the administrator account." : "Sign in to access shared jobs."}</p>
      ${setup ? `<label>Setup token<input id="setupToken" type="password" autocomplete="off" required></label>` : ""}
      <label>Email<input id="email" type="email" autocomplete="username" required></label>
      ${setup ? `<label>Your name<input id="displayName" autocomplete="name" required></label>` : ""}
      <label>Password<input id="password" type="password" autocomplete="${setup ? "new-password" : "current-password"}" minlength="12" required></label>
      ${button(setup ? "Create administrator" : "Sign in", "authSubmit", "primary block")}
      <p id="authError" class="error" role="alert"></p>
      ${setup ? "" : `<div class="auth-recovery-links">
        <button id="forgotPassword" type="button" class="text-link">Forgot password?</button>
        <button id="verifyEmail" type="button" class="text-link">Verify email</button>
      </div>`}
    </section>`);
  document.querySelector("#forgotPassword")?.addEventListener("click", () => {
    renderAuth(false, "request-reset", document.querySelector("#email").value.trim());
  });
  document.querySelector("#verifyEmail")?.addEventListener("click", () => {
    renderAuth(false, "request-verification", document.querySelector("#email").value.trim());
  });
  document.querySelector("#authSubmit").addEventListener("click", async () => {
    const email = document.querySelector("#email").value.trim();
    const password = document.querySelector("#password").value;
    try {
      if (setup) {
        await api.setup({
          setupToken: document.querySelector("#setupToken").value,
          email,
          password,
          displayName: document.querySelector("#displayName").value.trim()
        });
      } else {
        await api.login({ email, password });
      }
      await bootstrap();
    } catch (error) {
      document.querySelector("#authError").textContent = error.message;
    }
  });
}

async function logout() {
  if (state.voiceBusy || state.voiceStarting || state.busy) {
    return setMessage("Wait for the current recording action to finish before signing out.", "info");
  }
  await stopVoiceTranscription();
  persistVoiceDraft();
  try { await api.logout(); } catch {}
  state.user = null;
  state.jobs = [];
  state.activeJob = null;
  clearPrivateLearningCache();
  renderAuth();
}

function clearPrivateLearningCache() {
  state.voiceBatch = null;
  state.correctionLearning = { available:null, enabled:true, examples:[], loading:false };
  state.correctionLearningPanelOpen = false;
  learningRevision++;
}

function correctionLearningStatusText() {
  const learning = state.correctionLearning;
  if (learning.loading) return "Loading your private correction examples…";
  if (learning.available === false) return learning.message ||
    "Private learning storage is not enabled here. Reviews and measurement saving still work; no examples are being saved.";
  if (learning.available == null) return "Open this panel to check private correction learning.";
  return learning.enabled
    ? `${learning.examples.length} private example${learning.examples.length === 1 ? "" : "s"} available. Repeated exact category corrections may apply automatically; value changes are shown for your approval.`
    : "Learning is off. Your saved examples remain private and will not be applied.";
}

function correctionSnapshotLabel(snapshot) {
  return describeCorrectionSnapshot(snapshot);
}

function renderLearnedCorrectionList() {
  const learning = state.correctionLearning;
  if (learning.available !== true) return "";
  if (!learning.examples.length) return "<p>No private correction examples saved yet.</p>";
  return learning.examples.map(example => `
    <details class="learned-correction">
      <summary>${escapeHtml(example.correctionTypes.join(", "))} · ${escapeHtml(example.section || "Unassigned")} · confirmed ${example.occurrenceCount} time${example.occurrenceCount === 1 ? "" : "s"}</summary>
      <blockquote>${escapeHtml(example.sourceText)}</blockquote>
      <p><strong>Original interpretation:</strong> ${escapeHtml(correctionSnapshotLabel(example.originalJson))}</p>
      <p><strong>Before this edit:</strong> ${escapeHtml(correctionSnapshotLabel(example.beforeJson))}</p>
      <p><strong>Your correction:</strong> ${escapeHtml(correctionSnapshotLabel(example.correctedJson))}</p>
      <div class="action-row">
        <button type="button" data-learned-toggle="${escapeHtml(example.id)}" data-enabled="${example.enabled}"${learning.loading ? " disabled" : ""}>${example.enabled ? "Disable example" : "Enable example"}</button>
        <button type="button" class="danger-outline" data-learned-delete="${escapeHtml(example.id)}"${learning.loading ? " disabled" : ""}>Delete example</button>
      </div>
    </details>`).join("");
}

function refreshCorrectionLearningPanel() {
  const status = document.querySelector("#correctionLearningStatus");
  if (status) status.textContent = correctionLearningStatusText();
  const enabled = document.querySelector("#correctionLearningEnabled");
  if (enabled) {
    enabled.checked = state.correctionLearning.enabled;
    enabled.disabled = state.correctionLearning.available !== true || state.correctionLearning.loading;
  }
  const reload = document.querySelector("#refreshLearnedCorrections");
  if (reload) reload.disabled = state.correctionLearning.loading;
  const more = document.querySelector("#moreLearnedCorrections");
  if (more) {
    more.hidden = state.correctionLearning.nextOffset == null;
    more.disabled = state.correctionLearning.loading;
  }
  const list = document.querySelector("#learnedCorrectionList");
  if (list) list.innerHTML = renderLearnedCorrectionList();
  document.querySelectorAll("[data-learned-toggle]").forEach(node =>
    node.addEventListener("click", () => setLearnedCorrectionEnabled(node.dataset.learnedToggle, node.dataset.enabled !== "true"))
  );
  document.querySelectorAll("[data-learned-delete]").forEach(node =>
    node.addEventListener("click", () => deleteLearnedCorrection(node.dataset.learnedDelete))
  );
}

async function loadCorrectionLearning(force = false, append = false) {
  if (!state.user || state.correctionLearning.loading || !force && state.correctionLearning.available != null) return;
  state.correctionLearning.loading = true;
  const revision = ++learningRevision;
  const userId = state.user.id;
  const previousExamples = append ? state.correctionLearning.examples : [];
  const offset = append ? state.correctionLearning.nextOffset : 0;
  if (offset == null) {
    state.correctionLearning.loading = false;
    return refreshCorrectionLearningPanel();
  }
  refreshCorrectionLearningPanel();
  try {
    const result = await api.listLearnedCorrections(offset);
    if (revision !== learningRevision || state.user?.id !== userId) return;
    state.correctionLearning = {
      available:result.available === true, enabled:result.enabled === true,
      examples:[...new Map([...previousExamples,...(Array.isArray(result.examples) ? result.examples : [])].map(example => [example.id,example])).values()],
      nextOffset:result.nextOffset ?? null,loading:false,
      ...(!result.available ? { message:"Private learning storage is not enabled in this database yet. No examples are being saved; the takeoff workflow is unaffected." } : {})
    };
  } catch {
    if (revision !== learningRevision || state.user?.id !== userId) return;
    state.correctionLearning = { available:false, enabled:false, examples:[], loading:false,
      message:"Could not load private corrections. No examples were changed; check your connection and refresh." };
  }
  refreshCorrectionLearningPanel();
}

async function setCorrectionLearningEnabled(enabled) {
  if (state.correctionLearning.loading || !state.user) return;
  const userId = state.user.id;
  const revision = ++learningRevision;
  const previous = state.correctionLearning.enabled;
  state.correctionLearning.enabled = enabled;
  state.correctionLearning.loading = true;
  refreshCorrectionLearningPanel();
  try {
    const result = await api.setCorrectionLearningEnabled(enabled);
    if (revision !== learningRevision || state.user?.id !== userId) return;
    state.correctionLearning = { ...state.correctionLearning, available:true, enabled:result.enabled, loading:false };
    setMessage(enabled ? "Private correction learning enabled for your account." : "Private corrections won't be applied to future reviews.");
  } catch {
    if (revision !== learningRevision || state.user?.id !== userId) return;
    state.correctionLearning.enabled = previous;
    state.correctionLearning.loading = false;
    setMessage("The private learning setting wasn't saved. Your previous setting is unchanged.", "error");
  }
  refreshCorrectionLearningPanel();
}

async function setLearnedCorrectionEnabled(id, enabled) {
  if (state.correctionLearning.loading || !state.user) return;
  const userId = state.user.id;
  const revision = ++learningRevision;
  state.correctionLearning.loading = true;
  refreshCorrectionLearningPanel();
  try {
    await api.setLearnedCorrectionEnabled(id, enabled);
    if (revision !== learningRevision || state.user?.id !== userId) return;
    const example = state.correctionLearning.examples.find(item => item.id === id);
    if (example) example.enabled = enabled;
  } catch {
    if (revision !== learningRevision || state.user?.id !== userId) return;
    setMessage("That private correction setting wasn't saved.", "error");
  }
  state.correctionLearning.loading = false;
  refreshCorrectionLearningPanel();
}

async function deleteLearnedCorrection(id) {
  if (state.correctionLearning.loading || !state.user) return;
  const example = state.correctionLearning.examples.find(item => item.id === id);
  if (!example || !window.confirm("Delete this private correction example? It will no longer affect future reviews.")) return;
  const userId = state.user.id;
  const revision = ++learningRevision;
  state.correctionLearning.loading = true;
  refreshCorrectionLearningPanel();
  try {
    await api.deleteLearnedCorrection(id);
    if (revision !== learningRevision || state.user?.id !== userId) return;
    state.correctionLearning.examples = state.correctionLearning.examples.filter(item => item.id !== id);
    setMessage("Private correction example deleted.");
  } catch {
    if (revision !== learningRevision || state.user?.id !== userId) return;
    setMessage("That private correction example wasn't deleted.", "error");
  }
  state.correctionLearning.loading = false;
  refreshCorrectionLearningPanel();
}

async function bootstrap() {
  const url = new URL(window.location.href);
  const fragment = new URLSearchParams(url.hash.startsWith("#") ? url.hash.slice(1) : url.hash);
  const resetToken = fragment.get("reset") || url.searchParams.get("reset") || "";
  const verificationToken = fragment.get("verify") || url.searchParams.get("verify") || "";
  if (resetToken || verificationToken) {
    url.searchParams.delete("reset");
    url.searchParams.delete("verify");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    state.user = null;
    clearPrivateLearningCache();
    renderAuth(false, resetToken ? "set-password" : "verify-email", "", resetToken || verificationToken);
    return;
  }
  try {
    const result = await api.me();
    if (state.user?.id !== result.user.id) {
      if (state.user) persistVoiceDraft();
      clearPrivateLearningCache();
    }
    state.user = result.user;
    await loadJobs();
    renderDashboard();
  } catch (error) {
    if (state.user) persistVoiceDraft();
    state.user = null;
    clearPrivateLearningCache();
    if (error.message.includes("SETUP_REQUIRED")) renderAuth(true);
    else renderAuth();
  }
}

async function loadJobs() {
  const result = await api.listJobs();
  state.jobs = result.jobs || [];
}

function renderDashboard() {
  state.activeJob = null;
  renderShell(`
    <div class="jobs-page">
      <div class="jobs-heading">
        <div><h1>Your Jobs</h1><p>Jobs are shared between authorized team accounts.</p></div>
        ${button("+ New Job", "newJob", "jobs-new")}
      </div>
      <section id="jobList" class="jobs-list">
      ${state.jobs.length ? state.jobs.map(job => `
        <article class="jobs-card">
          <button type="button" class="jobs-card-open" data-job="${escapeHtml(job.id)}" aria-label="Open ${escapeHtml(job.name || "untitled job")}">
            <span class="jobs-card-copy">
              <strong>${escapeHtml(job.name || "Untitled job")}</strong>
              <span class="jobs-address">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2"/></svg>
                ${escapeHtml(job.address || [job.builder, job.subdivision, job.lot].filter(Boolean).join(" · ") || "Location not added")}
              </span>
              <small class="jobs-updated">
                <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="6" width="16" height="15" rx="2"/><path d="M8 3v6M16 3v6M4 11h16"/></svg>
                ${job.updatedAt ? `Updated ${escapeHtml(formatDate(job.updatedAt))}` : "No update time"}
              </small>
            </span>
            <span class="jobs-card-side">
              ${job.status ? `<span class="jobs-status">${escapeHtml(job.status)}</span>` : ""}
              <svg class="jobs-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
            </span>
          </button>
          ${job.permission === "owner" ? `<button type="button" class="jobs-delete" data-job-delete="${escapeHtml(job.id)}">Delete job &amp; takeoff</button>` : ""}
        </article>`).join("") : `<p class="jobs-empty">No jobs yet. Create the first takeoff.</p>`}
      </section>
    </div>`, { jobsLanding: true });
  document.querySelector("#newJob").addEventListener("click", renderNewJob);
  document.querySelectorAll("[data-job]").forEach(node => node.addEventListener("click", () => openJob(node.dataset.job)));
  document.querySelectorAll("[data-job-delete]").forEach(node => node.addEventListener("click", () => deleteJob(node.dataset.jobDelete)));
}

async function deleteJob(id) {
  const job=state.jobs.find(item=>item.id===id);
  if(!job || job.permission!=="owner") return setMessage("Only the job owner can delete this saved job and takeoff.","error");
  if(!window.confirm(`Permanently delete “${job.name}”, all its saved takeoff measurements, and its unsaved local recording draft? This cannot be undone.`)) return;
  try {
    await api.deleteJob(id);
    sessionStorage.removeItem(voiceDraftKey(id));
    state.jobs=state.jobs.filter(item=>item.id!==id);
    if(state.activeJob?.id===id) {
      state.activeJob=null;
      state.entries=[];
      state.voiceBatch=null;
      state.voiceTranscript="";
      state.voiceReviewText="";
      if(state.takeoffPdfUrl) URL.revokeObjectURL(state.takeoffPdfUrl);
      state.takeoffPdfUrl=null;
    }
    renderDashboard();
    setMessage(`“${job.name}” and its saved takeoff were deleted.`);
  } catch(error) {
    setMessage(error.message || "The job could not be deleted.","error");
  }
}

function renderNewJob() {
  renderShell(`
    <button id="back" class="subtle">← Jobs</button>
    <section class="card form-card"><h1>New job</h1>
      <label>Job / customer name<input id="jobName" required></label>
      <label>Builder<input id="builder"></label>
      <label>Subdivision<input id="subdivision"></label>
      <label>Lot number<input id="lot"></label>
      <label>Street / address<input id="address"></label>
      ${button("Create job", "createJob", "primary block")}
    </section>`);
  document.querySelector("#back").addEventListener("click", renderDashboard);
  document.querySelector("#createJob").addEventListener("click", async () => {
    const name = document.querySelector("#jobName").value.trim();
    if (!name) return setMessage("Enter a job or customer name.", "error");
    try {
      const result = await api.createJob({
        name,
        builder: document.querySelector("#builder").value.trim(),
        subdivision: document.querySelector("#subdivision").value.trim(),
        lot: document.querySelector("#lot").value.trim(),
        address: document.querySelector("#address").value.trim()
      });
      await loadJobs();
      await openJob(result.job.id);
    } catch (error) { setMessage(error.message, "error"); }
  });
}

async function openJob(id) {
  try {
    if (state.takeoffPdfUrl) URL.revokeObjectURL(state.takeoffPdfUrl);
    state.takeoffPdfUrl = null;
    const job = state.jobs.find(item => item.id === id) || (await api.listJobs()).jobs.find(item => item.id === id);
    if (!job) throw new Error("Job not found.");
    state.choiceDrafts={};
    state.activeJob = job;
    state.section = null;
    state.material = null;
    const result = await api.listMeasurements(id);
    state.entries = result.measurements || [];
    state.voiceSegments = [];
    state.voiceUnconfirmed = [];
    state.voiceRunId = null;
    state.voiceCurrentText = "";
    state.voicePaused = false;
    state.voiceTranscript = "";
    state.voicePendingText = "";
    state.pendingVoiceCorrection = null;
    state.voiceStarting = false;
    state.voiceReviewOpen = false;
    state.voiceReviewText = "";
    state.voiceReviewProcessed = false;
    state.voiceSaveProgress = 0;
    state.voiceSaveProgressText = "";
    state.voiceBatch = null;
    state.voiceContext = null;
    freezeRecordingClock();
    state.voiceElapsedMs = 0;
    state.manualDraft = "";
    restoreVoiceDraft(id);
    renderJob();
  } catch (error) { setMessage(error.message, "error"); }
}

function renderJob() {
  const job = state.activeJob;
  if (!job) return renderDashboard();
  if (state.takeoffPdfUrl) URL.revokeObjectURL(state.takeoffPdfUrl);
  state.takeoffPdfUrl = null;
  const nativeVoiceAvailable = isWhisperKitAvailable();
  const browserCaptureSupported = !isNativePlatform() && isBrowserAudioAvailable();
  renderShell(`
    <div class="job-page">
      <div class="brand-banner"><img src="/fulcher-logo.png" alt="Fulcher #1"></div>
      <div class="job-heading">
        <div>
          <p class="eyebrow">${escapeHtml([job.builder, job.lot && `Lot ${job.lot}`].filter(Boolean).join(" · ") || "INSULATION TAKEOFF")}</p>
          <h1>${escapeHtml(job.name)}</h1>
          <p class="job-location">${escapeHtml([job.subdivision, job.address].filter(Boolean).join(" · ") || "Takeoff in progress")}</p>
        </div>
        <span class="status">${escapeHtml(job.status)}</span>
      </div>

      ${renderVoiceTakeoff({
        nativeAvailable: nativeVoiceAvailable,
        browserTranscriptionAvailable: state.browserTranscriptionAvailable,
        browserCaptureSupported
      })}
      ${renderVoiceCorrection()}

      <section id="measurementsPanel" class="card measurements-card">
        <div class="measurements-heading">
          <div><p class="eyebrow">CURRENT SECTION</p><h2 id="currentSection">${escapeHtml(state.section || "Choose a section")}</h2></div>
          <span id="currentMaterial" class="material-pill">${escapeHtml(state.material || "Material not set")}</span>
        </div>
        <details id="takeoffSettings" class="collapsible-card section-settings">
          <summary>Change section or material</summary>
          <label>Section
            <select id="sectionSelect">
              <option value="">Choose section…</option>
              ${["exterior walls","basement exterior","party walls","band joists","attic","batt ceilings","slopes","garage ceiling","garage walls","cathedral ceiling","flat roof","sill","caulk","foam"].map(name => `<option value="${name}" ${state.section === name ? "selected" : ""}>${name}</option>`).join("")}
            </select>
          </label>
          <button type="button" id="managePrivateCorrections">Manage private learned corrections</button>
        </details>
        <div class="measurements-title"><h2>Measurements</h2><span>${state.entries.length} ${state.entries.length === 1 ? "entry" : "entries"}</span></div>
        <div id="entries">${renderEntries()}</div>
        ${state.entries.length ? `<div id="savedTakeoffTotals">${renderTakeoffTotals(state.entries, state.entries.every(entry => entry.status === "calculated" && !entry.requiresReview))}</div>` : ""}
        <section class="takeoff-finish" aria-label="Finish takeoff">
          ${button("Finish & save original form", "finishTakeoff", "primary block")}
          <p class="takeoff-finish-hint">Review or edit each measurement above, then create the original two-page takeoff form.</p>
          <div id="takeoffPdfOutput" class="takeoff-pdf-output" hidden>
            <p id="takeoffPdfStatus" role="status"></p>
            <a id="openTakeoffPdf" target="_blank" rel="noopener">Open / print completed form</a>
            <a id="downloadTakeoffPdf">Download PDF</a>
          </div>
        </section>
      </section>

        <details id="manualPanel" class="card collapsible-card">
          <summary>Manual Entry</summary>
          <p>Type a measurement note, or use keyboard dictation if available. This is separate from native voice recording.</p>
          <label>Transcript / measurements<textarea id="manualText" rows="7" placeholder="Example: exterior walls, 2 by 4, 16 inch centers, 8 foot, 12 bays">${escapeHtml(state.manualDraft)}</textarea></label>
          ${button("Process measurements", "saveManual", "primary block")}
        </details>

      <details class="card collapsible-card job-tools">
        <summary>Sharing and job tools</summary>
        <div class="job-tools-content">
          <section>
            <h3>Share this job</h3>
            <p>Give another registered team account access.</p>
            <label>Team member email<input id="shareEmail" type="email" placeholder="greg@example.com"></label>
            ${renderChoiceField({
              id:"sharePermission",label:"Permission",
              options:[{value:"editor",label:"Can edit"},{value:"viewer",label:"View only"}],
              selected:state.choiceDrafts.sharePermission||"editor"
            })}
            ${button("Share job", "shareJob", "secondary")}
          </section>
          <div class="action-row">
            ${button("Export CSV", "exportCsv", "secondary")}
            ${button("Print / Save PDF", "printJob", "secondary")}
            ${button(job.status === "Completed" ? "Reopen job" : "Mark completed", "toggleComplete", "primary")}
          </div>
        </div>
      </details>
      <section class="card correction-learning-panel">
        <details id="correctionLearningPanel"${state.correctionLearningPanelOpen ? " open" : ""}>
          <summary>Your private learned corrections</summary>
          <p>These examples are private to your signed-in account. They are separate from shared job measurements.</p>
          <p>They are matched after interpretation, not shared with teammates or used to train a global model. Numeric changes are always suggestions for you to accept or reject.</p>
          <p id="correctionLearningStatus" role="status">${correctionLearningStatusText()}</p>
          <label class="learning-toggle"><input id="correctionLearningEnabled" type="checkbox"${state.correctionLearning.enabled ? " checked" : ""}${state.correctionLearning.available !== true || state.correctionLearning.loading ? " disabled" : ""}> Use my corrections to improve future reviews</label>
          <button type="button" id="refreshLearnedCorrections"${state.correctionLearning.loading ? " disabled" : ""}>Refresh learned corrections</button>
          <div id="learnedCorrectionList">${renderLearnedCorrectionList()}</div>
          <button type="button" id="moreLearnedCorrections"${state.correctionLearning.nextOffset == null ? " hidden" : ""}${state.correctionLearning.loading ? " disabled" : ""}>Load more private examples</button>
        </details>
      </section>
    </div>`);
  document.querySelector("#back").addEventListener("click", leaveActiveJob);
  document.querySelector("#sectionSelect").addEventListener("change", event => {
    state.section = event.target.value || null;
    if (state.voiceContext?.jobId === state.activeJob.id && !state.voiceRecording && !state.voicePaused) {
      state.voiceContext.section = state.section;
      if (state.voiceBatch && !state.voiceBatch.interpretationAttempts && !state.voiceBatch.items.some(item => item.saved)) {
        state.voiceBatch = parseVoiceBatch(state.voiceReviewText, state.section, state.voiceContext.material || state.material);
        renderBatchReview();
        updateRecordingControls();
      }
    }
    persistVoiceDraft();
    document.querySelector("#currentSection").textContent = state.section || "Choose a section";
  });
  document.querySelector("#managePrivateCorrections").addEventListener("click",openCorrectionLearningPanel);
  document.querySelector("#start")?.addEventListener("click", startVoiceTranscription);
  document.querySelector("#resume")?.addEventListener("click", startVoiceTranscription);
  document.querySelector("#pause")?.addEventListener("click", pauseVoiceTranscription);
  document.querySelector("#stop")?.addEventListener("click", finishVoiceTranscription);
  document.querySelector("#finish")?.addEventListener("click", finishVoiceTranscription);
  document.querySelector("#processVoiceReview").addEventListener("click", processVoiceReview);
  document.querySelector("#confirmVoiceBatch").addEventListener("click", confirmVoiceBatch);
  document.querySelector("#discardVoiceReview").addEventListener("click", discardVoiceReview);
  document.querySelector("#retryBrowserTranscription").addEventListener("click", transcribeBrowserRecording);
  document.querySelector("#discardBrowserAudio").addEventListener("click", discardBrowserAudio);
  document.querySelector("#correctionLearningPanel").addEventListener("toggle", event => {
    state.correctionLearningPanelOpen = event.target.open;
    if (event.target.open) loadCorrectionLearning(true);
  });
  document.querySelector("#refreshLearnedCorrections").addEventListener("click", () => loadCorrectionLearning(true));
  document.querySelector("#moreLearnedCorrections").addEventListener("click", () => loadCorrectionLearning(true,true));
  document.querySelector("#correctionLearningEnabled").addEventListener("change", event => setCorrectionLearningEnabled(event.target.checked));
  document.querySelectorAll("[data-learned-toggle]").forEach(node =>
    node.addEventListener("click", () => setLearnedCorrectionEnabled(node.dataset.learnedToggle, node.dataset.enabled !== "true"))
  );
  document.querySelectorAll("[data-learned-delete]").forEach(node =>
    node.addEventListener("click", () => deleteLearnedCorrection(node.dataset.learnedDelete))
  );
  document.querySelector("#voiceReviewText").addEventListener("input", event => {
    if (state.voiceBatch?.items.some(item => item.saved)) return;
    state.voiceReviewText = event.target.value;
    // Keep the per-recording attempt budget when editing the full transcript.
    // Individual measurement edits below are local and never invoke GPT.
    if (!state.voiceBatch?.interpretationAttempts) state.voiceBatch = null;
    renderBatchReview();
    persistVoiceDraft();
  });
  document.querySelector("#manualText").addEventListener("input", event => {
    state.manualDraft = event.target.value;
    persistVoiceDraft();
  });
  document.querySelector("#tileManual").addEventListener("click", () => revealJobPanel("#manualPanel", "#manualText"));
  document.querySelector("#tileJobs").addEventListener("click", leaveActiveJob);
  document.querySelector("#tileResults").addEventListener("click", () => revealJobPanel("#measurementsPanel"));
  document.querySelector("#tileSettings").addEventListener("click", () => revealJobPanel("#takeoffSettings", "#sectionSelect"));
  document.querySelector("#saveManual")?.addEventListener("click", saveManual);
  document.querySelector("#correctReplace")?.addEventListener("click", () => applyVoiceCorrection("replace"));
  document.querySelector("#correctNew")?.addEventListener("click", () => applyVoiceCorrection("new"));
  document.querySelector("#toggleComplete").addEventListener("click", toggleComplete);
  document.querySelector("#shareJob").addEventListener("click", shareJob);
  document.querySelector("#exportCsv").addEventListener("click", exportCsv);
  document.querySelector("#printJob").addEventListener("click", finishTakeoff);
  document.querySelector("#finishTakeoff").addEventListener("click", finishTakeoff);
  document.querySelectorAll("[data-edit]").forEach(node => node.addEventListener("click", () => editEntry(node.dataset.edit)));
  document.querySelectorAll("[data-delete]").forEach(node => node.addEventListener("click", () => deleteEntry(node.dataset.delete)));
  document.querySelectorAll("[data-undo]").forEach(node => node.addEventListener("click", () => deleteEntry(node.dataset.undo)));
  document.querySelectorAll("[data-save-form-quantity]").forEach(node =>
    node.addEventListener("click", () => saveFormQuantity(node.dataset.saveFormQuantity))
  );
  document.querySelectorAll("[data-form-material]").forEach(node =>
    node.addEventListener("change", () => saveFormMaterial(node.dataset.formMaterial, node.value))
  );
  document.querySelectorAll("[data-saved-addon]").forEach(node =>
    node.addEventListener("change", () => saveAddOnInclusion(node.dataset.savedAddon, node.checked))
  );
  document.querySelectorAll("[data-choice-name]").forEach(node =>
    node.addEventListener("change",event=>{state.choiceDrafts[event.target.dataset.choiceName]=event.target.value;})
  );
  document.querySelector("#voiceBatchReview")?.addEventListener("change",event=>{
    if(event.target?.dataset?.choiceName)state.choiceDrafts[event.target.dataset.choiceName]=event.target.value;
  });
  document.querySelectorAll("[data-sprinkler-form-material]").forEach(node =>
    node.addEventListener("change", () => saveFormMaterial(node.dataset.sprinklerFormMaterial, node.value, true))
  );
  document.querySelectorAll("[data-form-material-clear]").forEach(node =>
    node.addEventListener("click",()=>{
      delete state.choiceDrafts[`form-material-${node.dataset.formMaterialClear}`];
      saveFormMaterial(node.dataset.formMaterialClear,"");
    })
  );
  document.querySelectorAll("[data-sprinkler-material-clear]").forEach(node =>
    node.addEventListener("click",()=>saveFormMaterial(node.dataset.sprinklerMaterialClear,"",true))
  );
  renderBatchReview();
  updateRecordingControls();
  if (!nativeVoiceAvailable) loadBrowserTranscriptionStatus(job.id);
}

async function loadBrowserTranscriptionStatus(jobId) {
  if (state.transcriptionStatusChecked || state.transcriptionStatusLoading || !api.transcriptionStatus) return;
  state.transcriptionStatusLoading = true;
  try {
    const status = await api.transcriptionStatus();
    state.browserTranscriptionAvailable = status.available === true;
  } catch {
    state.browserTranscriptionAvailable = false;
  } finally {
    state.transcriptionStatusLoading = false;
    state.transcriptionStatusChecked = true;
  }
  if (state.activeJob?.id === jobId && !state.voiceRecording && !state.voiceBusy) renderJob();
}

function revealJobPanel(selector, focusSelector) {
  const node = document.querySelector(selector);
  if (!node) return;
  if (node.tagName === "DETAILS") node.open = true;
  node.scrollIntoView({ behavior: "smooth", block: "center" });
  if (focusSelector) document.querySelector(focusSelector)?.focus({ preventScroll: true });
}

async function leaveActiveJob() {
  if (state.voiceBusy || state.voiceStarting || state.busy) return;
  if ((state.voiceRecording || state.voicePaused) && !window.confirm("Stop recording and keep the transcript draft for this job?")) return;
  await stopVoiceTranscription();
  persistVoiceDraft();
  await loadJobs();
  renderDashboard();
}

function pendingVoiceText() {
  return pendingVoiceSegments(state.voiceUnconfirmed, state.voiceCurrentText, state.voiceRunId)
    .map(segment => segment.text).filter(Boolean).join(" ").trim();
}

function renderVoiceCorrection() {
  const correction = state.pendingVoiceCorrection;
  if (!correction) return "";
  return `
    <section class="voice-correction" aria-live="polite">
      <h3>Correction needs your choice</h3>
      <p>No measurement was changed. The original correction phrase is preserved here:</p>
      <blockquote>${escapeHtml(correction.utterance)}</blockquote>
      <label>Final measurement text
        <textarea id="correctionFinalText" rows="2" placeholder="Enter only the final version, for example: 26 by 8"></textarea>
      </label>
      ${renderChoiceField({
        id:"correctionTarget",label:"Earlier entry to replace",
        options:state.entries.map(entry=>({value:entry.id,label:`${entry.section||"Unassigned"} — ${entry.rawTranscript||entry.message||entry.id}`})),
        selected:choiceSelection("correctionTarget",state.entries.map(entry=>entry.id)),
        placeholder:"Choose an earlier measurement…"
      })}
      <div class="action-row">
        ${button("Replace selected entry", "correctReplace")}
        ${button("Add as a new entry", "correctNew", "primary")}
      </div>
      <p class="hint">Choose one action explicitly. The calculation engine will parse only the final text you enter.</p>
    </section>`;
}

function voiceDraftKey(jobId) {
  return `insulation-takeoff-voice-draft:${state.user?.id || "unsigned"}:${jobId}`;
}

function restoreVoiceDraft(jobId) {
  try {
    let saved = JSON.parse(sessionStorage.getItem(voiceDraftKey(jobId)) || "null");
    if (!saved) {
      // Preserve pre-learning drafts only; never import another account's new
      // private examples, learning suggestions or immutable model snapshots.
      const legacy = JSON.parse(sessionStorage.getItem(`insulation-takeoff-voice-draft:${jobId}`) || "null");
      if (legacy && !legacy.ownerId && !legacy.voiceBatch?.learning &&
          !legacy.voiceBatch?.items?.some(item => item.originalInterpreted || item.learningCaptures || item.learnedCorrection || item.learningSuggestion)) saved = legacy;
    }
    if (saved?.ownerId && saved.ownerId !== state.user?.id) return;
    if (!saved) return;
    state.voiceTranscript = String(saved.transcript || "");
    state.voicePendingText = String(saved.pendingText || "");
    state.pendingVoiceCorrection = saved.pendingCorrection?.fromVoiceReview ? null : saved.pendingCorrection || null;
    state.voiceUnconfirmed = Array.isArray(saved.unconfirmedSegments) ? saved.unconfirmedSegments : [];
    state.voiceCurrentText = String(saved.currentText || "");
    state.voiceRunId = saved.runId || null;
    state.voiceContext = saved.context?.jobId === jobId ? saved.context : null;
    state.section = normalizeSectionContext(saved.section || state.voiceContext?.section);
    state.material = saved.material || state.voiceContext?.material || null;
    state.manualDraft = String(saved.manualDraft || "");
    state.voiceElapsedMs = Math.max(0, Number(saved.elapsedMs) || 0);
    state.voiceReviewProcessed = saved.reviewProcessed === true;
    state.voiceReviewText = String(saved.reviewText || "");
    state.voiceSaveProgress = Math.max(0, Number(saved.voiceSaveProgress) || 0);
    state.voiceSaveProgressText = String(saved.voiceSaveProgressText || "");
    state.voiceBatch = saved.voiceBatch?.sourceText === state.voiceReviewText ? saved.voiceBatch : null;
    for (const item of state.voiceBatch?.items || []) {
      for (const capture of item.learningCaptures || []) {
        if (capture.status === "saving") {
          capture.status = "failed";
          item.learningMessage = "A private example save was interrupted. Your measurement edit is preserved; retry saving the example explicitly.";
        }
      }
    }
    if (!state.voiceReviewProcessed) {
      state.voiceBatch = upgradeVoiceBatch(state.voiceBatch, state.voiceContext?.section || state.section, state.material);
      state.voiceBatch = refreshInterpretedReview(state.voiceBatch, state.voiceContext?.material || state.material);
      if (state.voiceBatch?.items.length && state.voiceBatch.items.every(item => item.saved) &&
          state.voiceBatch.issues.every(issue => issue.resolved)) state.voiceReviewProcessed = true;
    }
    const interruptedTranscript = recordingTranscript(state.voiceTranscript, state.voiceUnconfirmed, state.voiceCurrentText, saved.runId);
    state.voiceReviewOpen = saved.reviewOpen === true;
    // Restoring an unfinished recording is not an instruction to finalize it.
    state.voicePaused = isWhisperKitAvailable() && !state.voiceReviewOpen && Boolean(interruptedTranscript);
    if (state.voiceReviewOpen && !state.voiceReviewText) state.voiceReviewText = interruptedTranscript;
    if (state.voiceReviewOpen && !state.voiceReviewProcessed && !state.voiceBatch) {
      state.voiceBatch = parseVoiceBatch(state.voiceReviewText, state.voiceContext?.section || state.section, state.material);
    }
  } catch {
    state.voiceTranscript = "";
    state.voicePendingText = "";
    state.pendingVoiceCorrection = null;
    state.voiceUnconfirmed = [];
    state.voiceCurrentText = "";
  }
}

function persistVoiceDraft() {
  if (!state.activeJob) return;
  try {
    sessionStorage.setItem(voiceDraftKey(state.activeJob.id), JSON.stringify({
      ownerId:state.user?.id || null,
      transcript: state.voiceTranscript,
      pendingText: state.voicePendingText,
      pendingCorrection: state.pendingVoiceCorrection,
      unconfirmedSegments: state.voiceUnconfirmed,
      currentText: state.voiceCurrentText,
      reviewVersion: 1,
      reviewOpen: state.voiceReviewOpen,
      reviewText: state.voiceReviewText,
      reviewProcessed: state.voiceReviewProcessed,
      voiceSaveProgress: state.voiceSaveProgress,
      voiceSaveProgressText: state.voiceSaveProgressText,
      voiceBatch: state.voiceBatch,
      context: state.voiceContext,
      section: state.section,
      material: state.material,
      manualDraft: state.manualDraft,
      elapsedMs: recordingElapsed(),
      runId: state.voiceRunId
    }));
  } catch {}
}

function renderEntries() {
  if (!state.entries.length) return `<p class="empty">No measurements recorded yet.</p>`;
  return state.entries.map(entry => {
    const parsed = entry.parsed || {};
    const quantity = parsed.manualQuantity ?? parsed.quantity ?? parsed.squareFeet ?? parsed.area ?? parsed.blownInsulation;
    const unit = parsed.manualQuantity != null ? parsed.manualUnit || "units" : parsed.unit || "sq ft";
    const calculated = entry.status === "calculated";
    const id = escapeHtml(entry.id);
    return `<article class="entry">
      <div class="entry-head"><strong>${escapeHtml(entry.section || "Unassigned")}${parsed.material ? ` · ${escapeHtml(parsed.material)}` : ""}</strong><span class="pill ${calculated ? "good" : "review"}">${calculated ? "Added" : "Needs attention"}</span></div>
      <p>${escapeHtml(entry.rawTranscript || entry.message || "")}</p>
      ${renderInterpretedFields(parsed)}
      ${parsed.optionalAddOn ? `<label class="addon-choice"><input type="checkbox" data-saved-addon="${id}"${parsed.includeInTakeoff ? " checked" : ""}> Include garage ceiling add-on in totals and original form</label><small>${parsed.includeInTakeoff ? "Optional add-on included." : "Optional add-on excluded; measurement retained."}</small>` : ""}
      ${quantity != null ? `<p class="quantity">${parsed.manualQuantity != null ? "Form quantity (manual): " : ""}${escapeHtml(quantity)} ${escapeHtml(unit)}</p>` : ""}
      ${parsed.sprinklerInsulation != null ? `<small>Sprinkler insulation: ${escapeHtml(parsed.sprinklerInsulation)} sq ft · Blown: ${escapeHtml(parsed.blownInsulation)} sq ft</small>` : ""}
      ${!calculated && entry.message ? `<small class="entry-message">${escapeHtml(entry.message)}</small>` : ""}
      ${(() => {
        const rows=formRowChoices(entry);
        const inferredRow=rows.length===1?null:resolveFormRow(entry);
        const selected=choiceSelection(`form-material-${id}`,rows.map(row=>row.id),entry.parsed?.formMaterialId||inferredRow?.id||"");
        return `${renderChoiceField({
          id:`form-material-${id}`,label:"Original form material row",
          options:rows.map(row=>({value:row.id,label:`${row.section} · ${row.material}`})),
          selected,placeholder:"Choose the exact printed material…",
          data:{"data-form-material":id}
        })}
        ${entry.parsed?.formMaterialId?`<button type="button" class="choice-clear" data-form-material-clear="${id}">Clear saved row choice</button>`:""}`;
      })()}
      ${parsed.sprinklerInsulation > 0 ? `
        ${renderChoiceField({
          id:`sprinkler-material-${id}`,label:"Sprinkler material on original form",
          options:["R-38","R-49"].map(material=>({value:material,label:material})),
          selected:parsed.sprinklerFormMaterial||"",placeholder:"Choose R-38 or R-49…",
          data:{"data-sprinkler-form-material":id}
        })}
        ${parsed.sprinklerFormMaterial?`<button type="button" class="choice-clear" data-sprinkler-material-clear="${id}">Clear sprinkler material</button>`:""}
      ` : ""}
      <details class="entry-form-override">
        <summary>Adjust quantity for form (optional)</summary>
        <label>Quantity
          <input data-form-quantity="${id}" type="number" min="0" step="any" inputmode="decimal" value="${parsed.manualQuantity == null ? "" : escapeHtml(parsed.manualQuantity)}" placeholder="Leave blank to use the existing result">
        </label>
        <label>Unit
          <input data-form-unit="${id}" maxlength="16" value="${escapeHtml(parsed.manualUnit || parsed.unit || "sq ft")}" placeholder="sq ft, pieces, linear ft">
        </label>
        <button type="button" data-save-form-quantity="${id}">Save form quantity</button>
        <small>Uses the value you enter. The app does not apply a formula.</small>
      </details>
      <div class="entry-actions"><button data-edit="${id}">Edit</button><button data-delete="${id}" class="danger-outline">Delete</button></div>
    </article>`;
  }).join("");
}

function renderInterpretedFields(parsed) {
  const fields = [];
  if (parsed.bays != null) fields.push(`${parsed.bays} bays`);
  if (parsed.framing) fields.push(parsed.framing);
  if (parsed.height != null) fields.push(`${parsed.height} ft`);
  if (parsed.spacing != null) fields.push(`${parsed.spacing} in. on center`);
  if (Array.isArray(parsed.dimensionPairs)) {
    fields.push(...parsed.dimensionPairs.map((pair, index) => `${pair[0]} × ${pair[1]} ft${parsed.slopeFactors?.[index] != null ? ` × ${parsed.slopeFactors[index]} factor` : ""}`));
  }
  if (Array.isArray(parsed.measurements)) fields.push(`Measurements: ${parsed.measurements.join(", ")}`);
  if (parsed.area != null) fields.push(`Area ${parsed.area} sq ft`);
  if (parsed.blownInsulation != null) fields.push(`Blown ${parsed.blownInsulation} sq ft`);
  if (parsed.sprinklerInsulation != null) fields.push(`Sprinkler ${parsed.sprinklerInsulation} sq ft`);
  if (parsed.quantity != null) fields.push(`${parsed.quantity} ${parsed.unit || ""}`.trim());
  return fields.length
    ? `<p class="entry-interpreted"><span>Interpreted:</span> ${escapeHtml(fields.join(" · "))}</p>`
    : "";
}

async function finishTakeoff() {
  if (!state.activeJob) return setMessage("Open a saved job before finishing its takeoff.", "error");
  if (state.voiceRecording || state.voicePaused || state.voiceStarting || state.voiceBusy || state.busy) {
    return setMessage("Stop and review the current recording before finishing the takeoff.", "info");
  }
  if (state.voiceReviewOpen && !state.voiceReviewProcessed && state.voiceReviewText.trim()) {
    return setMessage("Process or discard the reviewed transcript before finishing the takeoff.", "info");
  }
  if (!state.entries.length) return setMessage("Add at least one measurement before finishing the takeoff.", "info");
  if (state.takeoffPdfBusy) return;
  const job = state.activeJob;
  const entries = [...state.entries];
  const buttonNode = document.querySelector("#finishTakeoff");
  const printButton = document.querySelector("#printJob");
  const output = document.querySelector("#takeoffPdfOutput");
  const status = document.querySelector("#takeoffPdfStatus");
  const openLink = document.querySelector("#openTakeoffPdf");
  const downloadLink = document.querySelector("#downloadTakeoffPdf");
  if (state.takeoffPdfUrl) URL.revokeObjectURL(state.takeoffPdfUrl);
  state.takeoffPdfUrl = null;
  output.hidden = true;
  state.takeoffPdfBusy = true;
  if (buttonNode) buttonNode.disabled = true;
  if (printButton) printButton.disabled = true;
  if (status) status.textContent = "Preparing the original takeoff form…";
  try {
    const response = await fetch("/takeoff-form.pdf", { cache: "no-store" });
    if (!response.ok) throw new Error("The original takeoff form could not be loaded.");
    const templateBytes = await response.arrayBuffer();
    const pdfBytes = await createCompletedTakeoffPdf(templateBytes, {
      job,
      entries,
      date: new Date()
    });
    if (state.activeJob?.id !== job.id) throw new Error("The active job changed while the form was being prepared. Reopen it and try again.");
    if (state.takeoffPdfUrl) URL.revokeObjectURL(state.takeoffPdfUrl);
    state.takeoffPdfUrl = URL.createObjectURL(new Blob([pdfBytes], { type: "application/pdf" }));
    const filename = `${safeFilename(job.name)}-takeoff.pdf`;
    openLink.href = state.takeoffPdfUrl;
    downloadLink.href = state.takeoffPdfUrl;
    downloadLink.download = filename;
    output.hidden = false;
    status.textContent = "Completed original form is ready. Open it to print or save it to Files.";
    setMessage("Takeoff finished. The original two-page form is ready to open or download.", "success");
  } catch (error) {
    setMessage(error.message || "Could not create the completed takeoff form.", "error");
  } finally {
    state.takeoffPdfBusy = false;
    if (buttonNode) buttonNode.disabled = false;
    if (printButton) printButton.disabled = false;
  }
}

async function saveMeasurement(parsed, onSaved) {
  const result = await api.createMeasurement(state.activeJob.id, parsed);
  state.entries.push(result.measurement);
  onSaved?.();
  renderJob();
}

function currentSectionContext() {
  return normalizeSectionContext(state.section)
    || normalizeSectionContext(document.querySelector("#sectionSelect")?.value);
}

async function saveManual() {
  if (state.voiceRecording || state.voicePaused || state.voiceStarting || state.voiceBusy || state.busy) return;
  const text = document.querySelector("#manualText")?.value.trim();
  if (!text) return setMessage("Enter text before saving.", "error");
  const reviewedVoiceText = pendingVoiceText();
  const pendingVoiceWasIncluded = Boolean(state.voicePendingText && text.includes(state.voicePendingText));
  const detected = detectSection(text);
  if (detected) state.section = detected;
  const parsed = parseTranscript(text, currentSectionContext(), state.material);
  if (!parsed.section) return setMessage(parsed.message, "info");
  if (parsed.section) state.section = parsed.section;
  if (parsed.parsed?.material) state.material = parsed.parsed.material;
  const previousPendingText = state.voicePendingText;
  const previousUnconfirmed = state.voiceUnconfirmed;
  const previousCurrentText = state.voiceCurrentText;
  if (pendingVoiceWasIncluded) state.voicePendingText = "";
  if (reviewedVoiceText && text.includes(reviewedVoiceText)) {
    state.voiceUnconfirmed = [];
    state.voiceCurrentText = "";
  }
  persistVoiceDraft();
  try {
    await saveMeasurement(parsed, () => { state.manualDraft = ""; persistVoiceDraft(); });
    setMessage(parsed.message);
  } catch (error) {
    state.voicePendingText = previousPendingText;
    state.voiceUnconfirmed = previousUnconfirmed;
    state.voiceCurrentText = previousCurrentText;
    persistVoiceDraft();
    setMessage(error.message, "error");
  }
}

async function editEntry(id) {
  const entry = state.entries.find(item => item.id === id);
  if (!entry) return;
  const corrected = window.prompt("Correct the spoken text. The entry will be recalculated.", entry.parsed?.interpretedTranscript || entry.rawTranscript || "");
  if (corrected === null) return;
  const parsed = parseTranscript(corrected, normalizeSectionContext(entry.section) || currentSectionContext(), entry.parsed?.material || state.material);
  if (!parsed.section) return setMessage(parsed.message, "info");
  if (entry.parsed?.formMaterialId && formRowChoices(parsed).some(row => row.id === entry.parsed.formMaterialId)) {
    parsed.parsed.formMaterialId = entry.parsed.formMaterialId;
  }
  if (entry.parsed?.optionalAddOn) Object.assign(parsed.parsed, {
    optionalAddOn:true, includeInTakeoff:entry.parsed.includeInTakeoff === true
  });
  if (entry.parsed?.originalVoiceTranscript) {
    Object.assign(parsed.parsed, {
      originalVoiceTranscript: entry.parsed.originalVoiceTranscript,
      reviewedTranscript: entry.parsed.reviewedTranscript,
      voiceJobNumber: entry.parsed.voiceJobNumber,
      voiceArea: entry.parsed.voiceArea || null,
      interpretedTranscript: corrected,
      correctionHistory: [...(entry.parsed.correctionHistory || []), {
        utterance: "Edited after confirmation", targetId: id,
        previousText: entry.parsed.interpretedTranscript || entry.rawTranscript, finalText: corrected
      }]
    });
  }
  if (parsed.parsed.sprinklerInsulation > 0 && entry.parsed?.sprinklerFormMaterial) {
    parsed.parsed.sprinklerFormMaterial = entry.parsed.sprinklerFormMaterial;
  }
  try {
    const result = await api.updateMeasurement(id, parsed);
    state.entries = state.entries.map(item => item.id === id ? result.measurement : item);
    syncSavedBatchEntry(result.measurement, corrected);
    renderJob();
    setMessage("Entry corrected. Review the recalculated result.");
  } catch (error) { setMessage(error.message, "error"); }
}

function syncSavedBatchEntry(measurement, text) {
  const item = state.voiceBatch?.items.find(item => item.savedMeasurementId === measurement.id);
  if (!item) return;
  item.result = measurement;
  if (text != null) item.text = text;
  state.voiceReviewProcessed = state.voiceBatch.items.every(item =>
    item.saved && item.result.status === "calculated" && !item.result.requiresReview) &&
    state.voiceBatch.issues.every(issue => issue.resolved);
  persistVoiceDraft();
}

async function deleteEntry(id) {
  if (!window.confirm("Delete this measurement entry?")) return;
  try {
    await api.deleteMeasurement(id);
    state.entries = state.entries.filter(item => item.id !== id);
    renderJob();
    setMessage("Measurement deleted.");
  } catch (error) { setMessage(error.message, "error"); }
}

async function saveFormQuantity(id) {
  if (state.busy || state.voiceBusy || state.voiceRecording || state.voicePaused) {
    return setMessage("Stop the current recording before editing form quantities.", "info");
  }
  const entry = state.entries.find(item => item.id === id);
  if (!entry) return;
  const quantityText = document.querySelector(`[data-form-quantity="${id}"]`)?.value.trim() || "";
  const unitText = document.querySelector(`[data-form-unit="${id}"]`)?.value.trim() || "";
  const parsed = { ...(entry.parsed || {}) };
  if (!quantityText) {
    delete parsed.manualQuantity;
    delete parsed.manualUnit;
  } else {
    const quantity = Number(quantityText);
    if (!Number.isFinite(quantity) || quantity < 0) {
      return setMessage("Enter a non-negative quantity, or leave it blank to use the existing result.", "error");
    }
    if (!unitText || unitText.length > 16) return setMessage("Enter a unit of 16 characters or fewer.", "error");
    parsed.manualQuantity = quantity;
    parsed.manualUnit = unitText;
  }
  try {
    const result = await api.updateMeasurement(id, { parsed });
    state.entries = state.entries.map(item => item.id === id ? result.measurement : item);
    renderJob();
    setMessage(quantityText ? "Manual form quantity saved; no formula was applied." : "Manual form quantity cleared.");
  } catch (error) {
    setMessage(error.message, "error");
  }
}

async function saveFormMaterial(id, materialId, sprinkler = false) {
  if (state.busy || state.voiceBusy || state.voiceRecording || state.voicePaused) return;
  const entry = state.entries.find(item => item.id === id);
  if (!entry) return;
  if (materialId && !(sprinkler ? ["R-38", "R-49"].includes(materialId) : formRowChoices(entry).some(row => row.id === materialId))) return setMessage("Choose a row from the original form for this section.", "error");
  const parsed = { ...entry.parsed };
  const key = sprinkler ? "sprinklerFormMaterial" : "formMaterialId";
  if (materialId) parsed[key] = materialId;
  else delete parsed[key];
  try {
    const result = await api.updateMeasurement(id, { parsed });
    state.entries = state.entries.map(item => item.id === id ? result.measurement : item);
    delete state.choiceDrafts[sprinkler?`sprinkler-material-${id}`:`form-material-${id}`];
    renderJob();
    setMessage("Original form material selection saved. Calculated quantity is unchanged.");
  } catch (error) {
    delete state.choiceDrafts[sprinkler?`sprinkler-material-${id}`:`form-material-${id}`];
    renderJob();
    setMessage(error.message, "error");
  }
}

async function saveAddOnInclusion(id, include) {
  if (state.busy || state.voiceBusy || state.voiceRecording || state.voicePaused) return;
  const entry = state.entries.find(item => item.id === id);
  if (!entry?.parsed?.optionalAddOn) return;
  try {
    const result = await api.updateMeasurement(id, {parsed:{...entry.parsed,includeInTakeoff:include === true}});
    state.entries = state.entries.map(item => item.id === id ? result.measurement : item);
    renderJob();
    setMessage(include ? "Garage ceiling add-on included." : "Garage ceiling add-on excluded; measurement retained.");
  } catch (error) { renderJob(); setMessage(error.message, "error"); }
}

async function shareJob() {
  const email = document.querySelector("#shareEmail").value.trim();
  const permission = selectedChoice("#sharePermission","sharePermission") || "editor";
  if (!email) return setMessage("Enter the registered team member's email.", "error");
  try {
    await api.shareJob(state.activeJob.id, { email, permission });
    delete state.choiceDrafts.sharePermission;
    document.querySelector("#shareEmail").value = "";
    setMessage(`Job shared with ${email}.`);
  } catch (error) { setMessage(error.message, "error"); }
}

async function toggleComplete() {
  const status = state.activeJob.status === "Completed" ? "In progress" : "Completed";
  try {
    const result = await api.updateJob(state.activeJob.id, { status });
    state.activeJob = result.job;
    state.jobs = state.jobs.map(job => job.id === result.job.id ? result.job : job);
    renderJob();
  } catch (error) { setMessage(error.message, "error"); }
}

function exportCsv() {
  const rows = [["Section", "Transcript", "Status", "Parsed data", "Message"]];
  for (const entry of state.entries) {
    rows.push([entry.section, entry.rawTranscript, entry.status, JSON.stringify(entry.parsed || {}), entry.message]);
  }
  const csv = rows.map(row => row.map(value => `"${String(value ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
  download(`${safeFilename(state.activeJob.name)}-takeoff.csv`, "text/csv;charset=utf-8", csv);
}

function safeFilename(value) {
  return String(value || "takeoff").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "takeoff";
}

function download(filename, type, content) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function updateModelStatus(event) {
  const node = document.querySelector("#voiceStatus");
  if (node) node.textContent = event.message || "Preparing the on-device model.";
  const progress = document.querySelector("#modelProgress");
  if (progress) progress.hidden = event.isPreparing !== true;
}

function recordingElapsed() {
  return state.voiceElapsedMs + (state.voiceTickStartedAt == null ? 0 : Date.now() - state.voiceTickStartedAt);
}

function freezeRecordingClock() {
  state.voiceElapsedMs = recordingElapsed();
  state.voiceTickStartedAt = null;
  clearInterval(recordingTimer);
  recordingTimer = null;
}

function beginRecordingClock() {
  if (state.voiceTickStartedAt == null) state.voiceTickStartedAt = Date.now();
  if (!recordingTimer) recordingTimer = setInterval(() => {
    const node = document.querySelector("#recordElapsed");
    if (node) node.textContent = formatRecordingElapsed(recordingElapsed());
  }, 250);
}

async function openVoiceReview() {
  freezeRecordingClock();
  state.voiceReviewOpen = true;
  state.voiceReviewText = recordingTranscript(state.voiceTranscript, state.voiceUnconfirmed, state.voiceCurrentText, state.voiceRunId);
  state.pendingVoiceCorrection = null;
  state.voiceBatch = parseVoiceBatch(state.voiceReviewText, state.voiceContext?.section || currentSectionContext(), state.voiceContext?.material || state.material);
  await interpretVoiceReview();
  persistVoiceDraft();
}

async function interpretVoiceReview(explicitRetry = false) {
  const text = state.voiceReviewText;
  const context = state.voiceContext;
  if (!text.trim() || !context || context.jobId !== state.activeJob?.id) return;
  const prior = state.voiceBatch;
  const attempts = prior?.interpretationAttempts || 0;
  if (attempts && !explicitRetry) return;
  if (attempts >= 2) return setMessage("Interpretation retry limit reached. Your transcript is preserved; use Manual Entry for further corrections.", "info");
  state.voiceBusy = true;
  // Persist the attempt BEFORE the network call: reloads must not trigger spending.
  prior.interpretationAttempts = attempts + 1;
  prior.validationBlocked = true;
  prior.interpretationError = "Interpreting the complete recording…";
  persistVoiceDraft();
  updateRecordingControls();
  try {
    const response = await api.interpretTranscript(context.jobId, text, context.section);
    if (context.jobId !== state.activeJob?.id || text !== state.voiceReviewText) return;
    prior.usage = response.usage;
    if (response.error) {
      prior.usage = response.usage;
      throw new Error(response.error);
    }
    const batch = interpretedVoiceBatch(text, response.interpretation, context.material || state.material, response.usage);
    batch.learning = response.learning || null;
    for (const applied of response.learning?.applied || []) {
      const item = batch.items.find(item => item.id === applied.eventId);
      if (!item) continue;
      item.originalInterpreted = correctionSnapshot({
        section:applied.originalSection, area:applied.originalArea, fields:applied.originalFields
      });
      item.learnedCorrection = applied;
      item.learningPrevious = {
        section:applied.originalSection, area:applied.originalArea,
        fields:applied.originalFields, text:measurementText(applied.originalSection,applied.originalFields)
      };
    }
    for (const suggestion of response.learning?.suggestions || []) {
      const item = batch.items.find(item => item.id === suggestion.eventId);
      if (item) item.learningSuggestion = suggestion;
    }
    for (const conflict of response.learning?.conflicts || []) {
      const item = batch.items.find(item => item.id === conflict.eventId);
      if (item) item.learningConflict = true;
    }
    batch.interpretationAttempts = attempts + 1;
    state.voiceBatch = batch;
  } catch (error) {
    prior.interpretationError = error.message || "Interpretation failed validation.";
    // Legacy parser remains a clearly labeled, UNSAVABLE comparison on failure.
    prior.validationBlocked = true;
    state.voiceBatch = prior;
  } finally {
    state.voiceBusy = false;
    persistVoiceDraft();
    renderBatchReview();
    updateRecordingControls();
  }
}

function handleRecordingError(error) {
  state.voiceRecording = false;
  state.voicePaused = false;
  state.voiceStarting = false;
  state.voiceBusy = false;
  freezeRecordingClock();
  state.voiceQueue = state.voiceQueue.then(() => {
    state.voiceRecording = false;
    if (state.voiceContext?.jobId === state.activeJob?.id) {
      state.voicePaused = true;
      persistVoiceDraft();
      renderJob();
    }
    setMessage(`On-device recording interrupted: ${error.message} Your words are kept. Resume dictating or tap Stop to finish.`, "error");
  });
}

function queueVoiceUpdate(event) {
  state.voiceQueue = state.voiceQueue
    .then(() => handleVoiceUpdate(event))
    .catch(error => setMessage(error.message, "error"));
}

async function handleVoiceUpdate(event = {}) {
  if (!state.voiceContext || state.voiceContext.jobId !== state.activeJob?.id) return;
  const unexpectedStop = state.voiceRecording && event.isRecording === false && !state.voiceBusy;
  state.voiceRecording = Boolean(event.isRecording);
  if (state.voiceRecording) {
    state.voiceStarting = false;
    beginRecordingClock();
  } else {
    freezeRecordingClock();
  }
  const runId = event.streamId || state.voiceRunId || "";
  state.voiceRunId = runId;
  state.voiceCurrentText = String(event.currentText || "");
  state.voiceUnconfirmed = replaceRunUnconfirmedSegments(
    state.voiceUnconfirmed,
    Array.isArray(event.unconfirmedSegments) ? event.unconfirmedSegments : [],
    runId
  );

  const liveNode = document.querySelector("#voiceLiveText");
  if (liveNode) liveNode.textContent = recordingTranscript(state.voiceTranscript, state.voiceUnconfirmed, state.voiceCurrentText, runId) || "Waiting for speech…";

  const incoming = (Array.isArray(event.confirmedSegments) ? event.confirmedSegments : [])
    .map(segment => ({ ...segment, runId: event.streamId || state.voiceRunId }));
  const previousLength = state.voiceSegments.length;
  state.voiceSegments = appendConfirmedSegments(state.voiceSegments, incoming);
  const newlyConfirmed = state.voiceSegments.slice(previousLength);
  state.voiceUnconfirmed = removeConfirmedInterim(state.voiceUnconfirmed, state.voiceSegments, runId);

  for (const segment of newlyConfirmed) {
    const transcript = String(segment.text || "").trim();
    if (!transcript) continue;
    state.voiceTranscript = [state.voiceTranscript, transcript].filter(Boolean).join(" ");
    persistVoiceDraft();

    // Capture only. Parsing/persistence happen after Stop and explicit review.
  }

  if (liveNode) liveNode.textContent = recordingTranscript(state.voiceTranscript, state.voiceUnconfirmed, state.voiceCurrentText, runId) || "Waiting for speech…";
  persistVoiceDraft();
  if (unexpectedStop) {
    state.voicePaused = true;
    persistVoiceDraft();
    renderJob();
    setMessage("Recording interrupted. Your dictation is kept. Tap Resume to continue or Stop to finish.", "info");
  }
  updateRecordingControls();
}

async function startVoiceTranscription() {
  const native = isWhisperKitAvailable();
  const browserAvailable = !isNativePlatform() && state.browserTranscriptionAvailable && browserRecorder.isAvailable();
  if (!native && !browserAvailable) {
    const message = isNativePlatform()
      ? NATIVE_VOICE_REQUIRED
      : browserRecorder.isAvailable()
        ? "OpenAI transcription is not configured on this Worker. Use Manual Entry until the API credential is set."
        : "This browser cannot record audio. Try a current browser or use Manual Entry.";
    setMessage(message, "info");
    document.querySelector("#nativeVoiceNotice")?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  if (state.voiceBusy || state.voiceRecording || state.voiceStarting || state.busy) return;
  if (!state.activeJob) return;
  if (state.browserAudioBlob) return setMessage("Retry or discard the saved recording before starting another one.", "info");
  if (state.voicePaused && !native) {
    try {
      browserRecorder.resume();
      state.voicePaused = false;
      state.voiceRecording = true;
      beginRecordingClock();
      updateRecordingControls();
      setMessage("Recording resumed. Audio will be sent to OpenAI after Stop.");
    } catch (error) { setMessage(error.message, "error"); }
    return;
  }
  if (!state.voicePaused && state.voiceReviewOpen && !state.voiceReviewProcessed && state.voiceReviewText.trim()) {
    revealJobPanel("#voiceReviewPanel", "#voiceReviewText");
    return setMessage("Process or explicitly discard this transcript before starting another recording.", "info");
  }

  if (state.voicePaused) {
    // The next native run starts at timestamp zero. Preserve the paused run's
    // unfinished words in chronological order before collecting the next run.
    state.voiceTranscript = appendPendingVoiceText(state.voiceTranscript, pendingVoiceText());
    state.voiceUnconfirmed = [];
    state.voiceCurrentText = "";
  } else {
    state.voiceSegments = [];
    state.voiceUnconfirmed = [];
    state.voiceTranscript = "";
    state.voiceCurrentText = "";
    state.voiceRunId = null;
    state.voiceReviewText = "";
    state.voiceReviewOpen = false;
    state.voiceReviewProcessed = false;
    state.voiceSaveProgress = 0;
    state.voiceSaveProgressText = "";
    state.voiceBatch = null;
    state.voiceElapsedMs = 0;
    state.browserAudioBlob = null;
    state.voiceContext = { jobId: state.activeJob.id, section: currentSectionContext(), material: state.material };
  }
  state.voiceStarting = true;
  state.voiceBusy = true;
  updateRecordingControls();
  try {
    if (native && !nativeRecorder.prepared) {
      const status = document.querySelector("#voiceStatus");
      const progress = document.querySelector("#modelProgress");
      if (status) status.textContent = "Downloading or loading the selected large model on this iPhone…";
      if (progress) progress.hidden = false;
    }
    if (!native) {
      const session = await browserRecorder.start();
      state.voiceRunId = session.streamId;
      state.voiceRecording = true;
      state.voiceStarting = false;
      state.voicePaused = false;
      beginRecordingClock();
      setMessage("Recording in this browser. Audio is sent to OpenAI after Stop.");
      return;
    }
    const session = await nativeRecorder.start();
    state.voiceRunId = session.streamId;
    state.voiceReady = nativeRecorder.prepared;
    state.voicePaused = false;
    // Wait for the native isRecording event; a start promise alone is not proof.
    setMessage(state.voiceRecording ? "Listening on this iPhone. Audio stays on the device." : "Starting the iPhone microphone…");
  } catch (error) {
    state.voiceRecording = false;
    state.voiceStarting = false;
    const progress = document.querySelector("#modelProgress");
    if (progress) progress.hidden = true;
    setMessage(error.message, "error");
  } finally {
    state.voiceBusy = false;
    updateRecordingControls();
  }
}

async function pauseVoiceTranscription() {
  if (!state.voiceRecording) return;
  if (!isWhisperKitAvailable()) {
    try {
      browserRecorder.pause();
      state.voiceRecording = false;
      state.voicePaused = true;
      freezeRecordingClock();
      setMessage("Recording paused. Resume to continue, or stop to transcribe.");
    } catch (error) { setMessage(error.message, "error"); }
    updateRecordingControls();
    return;
  }
  state.voiceBusy = true;
  updateRecordingControls();
  try {
    const result = await nativeRecorder.pause();
    await state.voiceQueue;
    await handleVoiceUpdate(result);
    preserveUnconfirmedTail(result);
    state.voiceRecording = false;
    state.voicePaused = true;
    freezeRecordingClock();
    persistVoiceDraft();
    renderJob();
    setMessage("Recording paused. Resume to continue, or stop to review. No measurements have been added.");
  } catch (error) {
    setMessage(error.message, "error");
  } finally {
    state.voiceBusy = false;
    updateRecordingControls();
  }
}

async function finishVoiceTranscription() {
  if (state.voiceBusy) return;
  if (!state.voiceRecording && !state.voicePaused) return;
  if (!isWhisperKitAvailable()) {
    state.voiceBusy = true;
    updateRecordingControls();
    try {
      state.browserAudioBlob = await browserRecorder.stop();
      state.voiceRecording = false;
      state.voicePaused = false;
      freezeRecordingClock();
      state.voiceBusy = false;
      await transcribeBrowserRecording();
    } catch (error) {
      state.voiceRecording = false;
      state.voicePaused = false;
      freezeRecordingClock();
      setMessage(error.message, "error");
    } finally {
      state.voiceBusy = false;
      updateRecordingControls();
    }
    return;
  }
  state.voiceBusy = true;
  updateRecordingControls();
  try {
    const result = await nativeRecorder.stop();
    await state.voiceQueue;
    await handleVoiceUpdate(result);
    preserveUnconfirmedTail(result);
    state.voiceRecording = false;
    state.voicePaused = false;
    state.voiceStarting = false;
    await openVoiceReview();
    renderJob();
    revealJobPanel("#voiceReviewPanel", "#voiceReviewText");
    setMessage("Recording stopped. Review or edit the transcript, then tap Process measurements.");
  } catch (error) {
    setMessage(error.message, "error");
  } finally {
    state.voiceBusy = false;
    updateRecordingControls();
  }
}

async function stopVoiceTranscription() {
  if (!isWhisperKitAvailable()) {
    if (!state.voiceRecording && !state.voicePaused) return;
    try {
      state.browserAudioBlob = await browserRecorder.stop();
      state.voiceRecording = false;
      state.voicePaused = false;
      freezeRecordingClock();
      await transcribeBrowserRecording();
    } catch (error) { setMessage(error.message, "error"); }
    return;
  }
  if (!state.voiceRecording && !state.voicePaused) return;
  try {
    const result = await nativeRecorder.stop();
    await state.voiceQueue;
    await handleVoiceUpdate(result);
    preserveUnconfirmedTail(result);
  } catch (error) {
    setMessage(error.message, "error");
  }
  state.voiceRecording = false;
  state.voicePaused = false;
  state.voiceStarting = false;
  await openVoiceReview();
}

async function transcribeBrowserRecording() {
  if (!state.browserAudioBlob || !state.activeJob) return;
  const context = state.voiceContext;
  if (!context || context.jobId !== state.activeJob.id) {
    return setMessage("This recording belongs to a different job. Reopen its saved job to transcribe it.", "error");
  }
  state.voiceBusy = true;
  updateRecordingControls();
  const status = document.querySelector("#voiceStatus");
  if (status) status.textContent = "Sending audio to OpenAI for transcription. The app does not save the audio.";
  try {
    const result = await api.transcribeAudio(context.jobId, state.browserAudioBlob);
    const transcript = String(result.transcript || "").trim();
    if (!transcript) throw new Error("OpenAI returned an empty transcript.");
    state.voiceTranscript = transcript;
    state.voiceUnconfirmed = [];
    state.voiceCurrentText = "";
    state.voiceReviewProcessed = false;
    state.browserAudioBlob = null;
    await openVoiceReview();
    renderJob();
    revealJobPanel("#voiceReviewPanel", "#voiceReviewText");
    setMessage("Transcription ready. Review or edit the text, then process measurements.");
  } catch (error) {
    setMessage(`${error.message} The audio remains in memory; retry or discard it.`, "error");
  } finally {
    state.voiceBusy = false;
    updateRecordingControls();
  }
}

function discardBrowserAudio() {
  state.browserAudioBlob = null;
  browserRecorder.discard();
  setMessage("Untranscribed audio discarded.");
  updateRecordingControls();
}

async function processVoiceReview() {
  if (state.voiceRecording || state.voicePaused || state.voiceBusy || state.voiceStarting || state.busy || state.voiceReviewProcessed) return;
  const text = document.querySelector("#voiceReviewText")?.value.trim() || "";
  if (!text) return setMessage("There is no recognized text yet. Record again or use Manual Entry.", "info");
  const context = state.voiceContext;
  if (!context || context.jobId !== state.activeJob?.id) {
    return setMessage("This transcript belongs to a different job. Reopen its saved job to process it.", "error");
  }
  if (state.voiceBatch?.items.some(item => item.saved) && state.voiceBatch.sourceText !== text) {
    return setMessage("Some measurements are already saved. Resolve the remaining draft items below, or discard the draft to start another recording.", "info");
  }
  state.voiceReviewText = text;
  state.pendingVoiceCorrection = null;
  if (!state.voiceBatch || state.voiceBatch.sourceText !== text) {
    const attempts = state.voiceBatch?.interpretationAttempts || 0;
    if (attempts >= 2) return setMessage("Interpretation retry limit reached. Use the editable measurement rows or Manual Entry; no further API request was made.", "info");
    state.voiceBatch = parseVoiceBatch(text, context.section || currentSectionContext(), context.material || state.material);
    state.voiceBatch.interpretationAttempts = attempts;
    await interpretVoiceReview(attempts > 0);
  } else if (state.voiceBatch.validationBlocked) {
    await interpretVoiceReview(true);
  } else {
    state.voiceBatch=refreshInterpretedReview(state.voiceBatch,context.material || state.material);
  }
  persistVoiceDraft();
  renderBatchReview();
  updateRecordingControls();
  setMessage("Review every measurement below. Nothing is saved until you tap Confirm & save measurements.");
}

function renderBatchReview() {
  const container = document.querySelector("#voiceBatchReview");
  if (!container) return;
  const validIssues=new Map((state.voiceBatch?.issues||[]).filter(issue=>!issue.resolved).map(issue=>[
    `batchTarget-${issue.id}`,
    new Set((state.voiceBatch.items||[]).filter(item=>!item.saved&&(!issue.section||item.section===issue.section)).map(item=>item.id))
  ]));
  for(const key of Object.keys(state.choiceDrafts)) {
    if(!key.startsWith("batchTarget-"))continue;
    const available=validIssues.get(key);
    if(!available||!available.has(state.choiceDrafts[key]))delete state.choiceDrafts[key];
  }
  container.innerHTML = renderVoiceBatchReview(state.voiceBatch,state.choiceDrafts);
  document.querySelectorAll("[data-open-correction-learning]").forEach(node => node.addEventListener("click", openCorrectionLearningPanel));
  document.querySelectorAll("[data-undo-learned]").forEach(node => node.addEventListener("click", () => undoLearnedCorrection(node.dataset.undoLearned)));
  document.querySelectorAll("[data-apply-learned]").forEach(node => node.addEventListener("click", () => applyLearnedSuggestion(node.dataset.applyLearned)));
  document.querySelectorAll("[data-dismiss-learned]").forEach(node => node.addEventListener("click", () => dismissLearnedSuggestion(node.dataset.dismissLearned)));
  document.querySelectorAll("[data-retry-learning]").forEach(node => node.addEventListener("click", () => retryCorrectionCapture(node.dataset.retryLearning)));
  document.querySelectorAll("[data-batch-edit]").forEach(node => node.addEventListener("change", () => editBatchItem(node.dataset.batchEdit, { text: node.value })));
  document.querySelectorAll("[data-batch-section]").forEach(node => node.addEventListener("change", () => editBatchItem(node.dataset.batchSection, { section: node.value, replaceSection: true })));
  document.querySelectorAll("[data-batch-addon]").forEach(node => node.addEventListener("change", () => setBatchAddOn(node.dataset.batchAddon, node.checked)));
  document.querySelectorAll("[data-batch-resolve]").forEach(node => node.addEventListener("click", () => resolveBatchIssue(node.dataset.batchResolve)));
  document.querySelectorAll("[data-batch-ignore]").forEach(node => node.addEventListener("click", () => resolveBatchIssue(node.dataset.batchIgnore, true)));
}

function openCorrectionLearningPanel() {
  const panel = document.querySelector("#correctionLearningPanel");
  state.correctionLearningPanelOpen = true;
  panel.open = true;
  panel.scrollIntoView({behavior:"smooth",block:"start"});
  return loadCorrectionLearning(true);
}

async function captureHumanCorrection(item, before) {
  if (state.voiceBatch?.interpreter !== "gpt" || !state.user) return;
  const payload = makeCorrectionExample(item,before,batchItemSnapshot(item),correctionActionId());
  if (!payload) {
    if (item.result.status !== "calculated" || item.result.requiresReview) {
      item.learningMessage = "This edit is unresolved; it won't be learned until the measurement is valid.";
    } else {
      item.learningMessage ||= "No new reusable input correction was made.";
    }
    persistVoiceDraft();
    renderBatchReview();
    return;
  }
  const capture = { payload, status:"pending" };
  (item.learningCaptures ||= []).push(capture);
  persistVoiceDraft();
  await sendCorrectionCapture(item,capture);
}

async function sendCorrectionCapture(item, capture) {
  if (capture.status === "saving" || capture.status === "saved") return;
  const userId = state.user?.id;
  if (!userId) return;
  capture.status = "saving";
  item.learningMessage = "Saving your private correction example… Job measurements are not saved yet.";
  renderBatchReview();
  persistVoiceDraft();
  try {
    const result = await api.saveLearnedCorrection(capture.payload);
    if (state.user?.id !== userId) return;
    if (result.deleted) {
      capture.status = "saved";
      item.learningMessage = "This example was already deleted; it wasn't recreated.";
    } else if (result.disabled || !result.saved) {
      capture.status = "paused";
      item.learningMessage = "Private learning is off. Your measurement correction is still in this review.";
    } else {
      capture.status = "saved";
      capture.exampleId = result.id;
      item.learningMessage = "Private correction example saved. Confirm the recording separately to save job measurements.";
      // This is a management cache only. Matching always reads fresh server data.
      learningRevision++;
      state.correctionLearning.loading = false;
      state.correctionLearning.available = null;
      if (state.correctionLearningPanelOpen) await loadCorrectionLearning(true);
    }
  } catch (error) {
    if (state.user?.id !== userId) return;
    capture.status = "failed";
    item.learningMessage = `Private example wasn't saved: ${error.message || "connection unavailable"}. Your measurement correction remains in this review. Retry is manual.`;
  }
  if (state.voiceBatch?.items.includes(item)) {
    persistVoiceDraft();
    renderBatchReview();
  }
}

async function retryCorrectionCapture(actionId) {
  for (const item of state.voiceBatch?.items || []) {
    const capture = item.learningCaptures?.find(entry => entry.payload.actionId === actionId);
    if (capture && !["saved","saving"].includes(capture.status)) return sendCorrectionCapture(item,capture);
  }
}

function dismissLearnedSuggestion(id) {
  const item = state.voiceBatch?.items.find(entry => entry.id === id && !entry.saved);
  if (!item || state.busy) return;
  delete item.learningSuggestion;
  persistVoiceDraft();
  renderBatchReview();
}

function applyLearnedSuggestion(id) {
  const item = state.voiceBatch?.items.find(entry => entry.id === id && !entry.saved);
  if (!item?.learningSuggestion || state.busy) return;
  const candidate = item.learningSuggestion.correctedJson;
  const text = measurementText(candidate.section,candidate.fields);
  const result = parseTranscript(text,candidate.section,candidate.fields.material || item.material);
  if (!candidate.section || result.section !== candidate.section || result.status !== "calculated" || result.requiresReview) {
    return setMessage("This proposed correction is still incomplete or unsupported. Edit this measurement directly; no proposal was applied.", "info");
  }
  item.learningPrevious = {
    section:item.section,area:item.area,fields:item.fields,text:item.text,
    result:item.result,validationMessage:item.validationMessage,material:item.material
  };
  const previousText = item.text;
  item.section = candidate.section;
  item.area = candidate.area;
  item.fields = candidate.fields;
  item.material = candidate.fields.material || item.material;
  item.text = text;
  recalculateBatchItem(item);
  item.learnedCorrection = {
    originalSection:item.learningPrevious.section,correctedSection:item.section,
    exampleCount:item.learningSuggestion.exampleCount
  };
  item.corrections.push({utterance:"Reviewed correction",previousText,finalText:item.text});
  delete item.learningSuggestion;
  persistVoiceDraft();
  renderBatchReview();
  updateRecordingControls();
  // Deliberate acceptance of an existing learned proposal is not fresh training
  // evidence. Only a new human edit or explicit spoken-correction resolution is.
}

function undoLearnedCorrection(id) {
  const item = state.voiceBatch?.items.find(entry => entry.id === id && !entry.saved);
  if (!item?.learningPrevious || state.busy) return;
  const previousText = item.text;
  const previous = item.learningPrevious;
  Object.assign(item,previous);
  if (previous.result) {
    if (previous.validationMessage) item.validationMessage = previous.validationMessage;
    else delete item.validationMessage;
  } else {
    recalculateBatchItem(item);
    item.learningCategoryNeedsChoice = true;
    item.result.status = "needs_review";
    item.result.requiresReview = true;
    item.validationMessage = "The learned category correction was undone. Choose this measurement's category and review its inputs.";
    item.result.message = item.validationMessage;
  }
  delete item.learnedCorrection;
  delete item.learningPrevious;
  item.corrections.push({utterance:"Learned correction undone",previousText,finalText:item.text});
  persistVoiceDraft();
  renderBatchReview();
  updateRecordingControls();
}

function setBatchAddOn(id, include) {
  if (state.busy || state.voiceReviewProcessed) return;
  const item = state.voiceBatch?.items.find(item => item.id === id);
  if (!item?.optionalAddOn || item.saved) return;
  item.includeInTakeoff = include === true;
  Object.assign(item.result.parsed,{optionalAddOn:true,includeInTakeoff:item.includeInTakeoff});
  persistVoiceDraft();
  renderBatchReview();
  updateRecordingControls();
}

async function editBatchItem(id, changes) {
  if (state.busy || state.voiceReviewProcessed) return;
  const item = state.voiceBatch?.items.find(item => item.id === id);
  if (!item || item.saved) return;
  const previousText = item.text;
  const before = batchItemSnapshot(item);
  if (!item.originalInterpreted && state.voiceBatch.interpreter === "gpt") item.originalInterpreted = before;
  const stillNeedsCategory = item.learningCategoryNeedsChoice && !changes.replaceSection &&
    !(changes.text && detectSection(changes.text) === item.section);
  // A manually selected section must not be overridden by the old spoken label.
  if (changes.replaceSection) {
    changeBatchSection(item, changes.section);
  } else {
    item.text = changes.text.trim();
    recalculateBatchItem(item);
  }
  if (stillNeedsCategory) {
    item.result.status = "needs_review";
    item.result.requiresReview = true;
    item.validationMessage = "Choose this measurement's category after undoing the learned correction. Changing dimensions alone does not resolve its category.";
    item.result.message = item.validationMessage;
  } else {
    delete item.learningCategoryNeedsChoice;
  }
  item.corrections.push({ utterance: "Edited during review", previousText, finalText: item.text });
  delete item.learningSuggestion;
  delete item.learnedCorrection;
  delete item.learningPrevious;
  delete item.learningConflict;
  persistVoiceDraft();
  renderBatchReview();
  updateRecordingControls();
  await captureHumanCorrection(item,before);
}

async function resolveBatchIssue(id, keepOriginal = false) {
  if (state.busy) return;
  const issue = state.voiceBatch?.issues.find(issue => issue.id === id && !issue.resolved);
  if (!issue) return;
  if (keepOriginal) {
    if (!window.confirm("Ignore only this correction and keep its original measurement?")) return;
    issue.resolved = true;
    issue.resolution = "Kept original measurement";
  } else {
    const targetId = selectedChoice(`#batchTarget-${id}`,`batchTarget-${id}`);
    const item = state.voiceBatch.items.find(item => item.id === targetId && !item.saved && (!issue.section || item.section === issue.section));
    const text = document.querySelector(`#batchFinal-${id}`)?.value.trim();
    if (!item || !text) return setMessage("Choose a draft measurement and enter its complete final text.", "info");
    const result = parseTranscript(text, item.section, item.material);
    if (result.section !== item.section || result.status !== "calculated" || result.requiresReview) {
      return setMessage("Enter one complete final measurement in the selected item's section.", "info");
    }
    const previousText = item.text;
    const before = batchItemSnapshot(item);
    if (!item.originalInterpreted && state.voiceBatch.interpreter === "gpt") item.originalInterpreted = before;
    item.text = text;
    recalculateBatchItem(item);
    item.corrections.push({ utterance: issue.text, previousText, finalText: text });
    issue.resolved = true;
    issue.targetId = item.id;
    delete state.choiceDrafts[`batchTarget-${id}`];
    await captureHumanCorrection(item,before);
  }
  state.voiceReviewProcessed = state.voiceBatch.items.length > 0 &&
    state.voiceBatch.items.every(item => item.saved) && state.voiceBatch.issues.every(issue => issue.resolved);
  persistVoiceDraft();
  renderBatchReview();
  updateRecordingControls();
}

async function confirmVoiceBatch() {
  if (state.voiceRecording || state.voicePaused || state.voiceBusy || state.voiceStarting || state.busy || state.voiceReviewProcessed) return;
  if (state.voiceContext?.jobId !== state.activeJob?.id) return setMessage("This transcript belongs to a different job.", "error");
  const batch = state.voiceBatch;
  if (!batch || batch.sourceText !== state.voiceReviewText) return setMessage("Review measurements before confirming.", "info");
  const ready = batchReadyItems(batch);
  if (!ready.length) return setMessage("Resolve or edit the remaining draft measurements before saving them.", "info");
  const originalVoiceTranscript = recordingTranscript(state.voiceTranscript, state.voiceUnconfirmed, state.voiceCurrentText, state.voiceRunId) || batch.sourceText;
  state.busy = true;
  updateRecordingControls();
  try {
    for (const item of ready) {
      const parsed = item.result;
      const result = await api.createMeasurement(state.activeJob.id, {
        ...parsed,
        rawTranscript: item.originalText,
        parsed: {
          ...parsed.parsed, originalVoiceTranscript, reviewedTranscript: batch.sourceText,
          interpretedTranscript: item.text, correctionHistory: item.corrections,
          voiceArea: item.area || null,
          interpretationUsage: batch.usage || null,
          voiceJobNumber: batch.metadata?.jobNumber || null
        }
      });
      state.entries.push(result.measurement);
      item.saved = true;
      item.savedMeasurementId = result.measurement.id;
      state.voiceSaveProgress = batch.items.filter(item => item.saved).length;
      state.section = parsed.section;
      if (parsed.parsed?.material) state.material = parsed.parsed.material;
      persistVoiceDraft();
    }
    state.voiceReviewProcessed = batch.items.every(item => item.saved) && batch.issues.every(issue => issue.resolved);
    persistVoiceDraft();
    renderJob();
    setMessage(`${ready.length} measurement${ready.length === 1 ? "" : "s"} saved.${state.voiceReviewProcessed ? "" : " Remaining draft items and corrections are still here to resolve."}`);
  } catch (error) {
    persistVoiceDraft();
    renderJob();
    setMessage(`${error.message} ${state.voiceSaveProgress} of ${batch.items.length} area entries were saved. The transcript is still here; retry when connected to continue.`, "error");
  } finally {
    state.busy = false;
    updateRecordingControls();
  }
}

function discardVoiceReview() {
  if (state.voiceRecording || state.voicePaused || state.voiceBusy || state.busy) return;
  if (!window.confirm("Discard this recording's transcript? Saved measurements will not be deleted.")) return;
  state.voiceReviewText = "";
  state.voiceReviewOpen = false;
  state.voiceReviewProcessed = false;
  state.voiceSaveProgress = 0;
  state.voiceSaveProgressText = "";
  state.voiceBatch = null;
  state.voiceTranscript = "";
  state.browserAudioBlob = null;
  browserRecorder.discard();
  state.voiceUnconfirmed = [];
  state.voiceCurrentText = "";
  state.voiceSegments = [];
  state.pendingVoiceCorrection = null;
  state.voiceElapsedMs = 0;
  persistVoiceDraft();
  renderJob();
}

function preserveUnconfirmedTail(event = {}) {
  const text = String(event.currentText || "").trim();
  if (!text || text === "Waiting for speech...") return;
  const runId = event.streamId || state.voiceRunId || "";
  state.voiceUnconfirmed = pendingVoiceSegments(
    state.voiceUnconfirmed,
    text,
    runId
  );
  state.voiceCurrentText = "";
  persistVoiceDraft();
}

async function applyVoiceCorrection(action) {
  if (state.busy || state.voiceBusy || state.voiceRecording || state.voicePaused) return;
  const correction = state.pendingVoiceCorrection;
  const finalText = document.querySelector("#correctionFinalText")?.value.trim();
  if (!correction) return;
  if (!finalText) return setMessage("Enter the final measurement text before applying this correction.", "error");

  const targetId = action === "replace" ? selectedChoice("#correctionTarget","correctionTarget") : null;
  const target = targetId ? state.entries.find(entry => entry.id === targetId) : null;
  if (action === "replace" && !target) return setMessage("Choose the earlier entry to replace.", "error");

  const section = target?.section || state.section;
  const material = target?.parsed?.material || state.material;
  const parsed = parseTranscript(finalText, section, material);
  if (!parsed.section || !shouldSaveVoiceResult(parsed)) return setMessage(parsed.message, "info");
  const transcriptHistory = [
    ...(target?.parsed?.transcriptHistory || []),
    {
      previousTranscript: target?.rawTranscript || null,
      correctionUtterance: correction.utterance,
      confirmedFinalText: finalText,
      action,
      recordedAt: new Date().toISOString()
    }
  ];
  const payload = {
    ...parsed,
    parsed: { ...parsed.parsed, transcriptHistory }
  };

  state.busy = true;
  updateRecordingControls();
  try {
    let successMessage;
    if (action === "replace") {
      const result = await api.updateMeasurement(target.id, payload);
      state.entries = state.entries.map(entry => entry.id === target.id ? result.measurement : entry);
      successMessage = "Correction applied to the selected entry. The previous transcript is retained in its history.";
    } else {
      const result = await api.createMeasurement(state.activeJob.id, payload);
      state.entries.push(result.measurement);
      successMessage = "Correction saved as a new entry. The spoken correction is retained in its history.";
    }
    if (parsed.section) state.section = parsed.section;
    if (parsed.parsed?.material) state.material = parsed.parsed.material;
    if (correction.fromVoiceReview) state.voiceReviewProcessed = true;
    state.pendingVoiceCorrection = null;
    delete state.choiceDrafts.correctionTarget;
    persistVoiceDraft();
    renderJob();
    setMessage(successMessage);
  } catch (error) {
    setMessage(error.message, "error");
  } finally {
    state.busy = false;
    updateRecordingControls();
  }
}

function updateRecordingControls() {
  const native = isWhisperKitAvailable();
  const browserAvailable = !isNativePlatform() && state.browserTranscriptionAvailable && browserRecorder.isAvailable();
  const stateNode = document.querySelector("#recordState");
  if (!stateNode) return;
  const waiting = state.voiceBusy || state.voiceStarting || state.busy;
  const active = state.voiceRecording || state.voicePaused || state.voiceStarting;
  stateNode.textContent = state.voiceRecording ? native ? "Listening on this iPhone" : "Recording in browser"
    : state.voicePaused ? "Recording paused"
    : state.voiceBusy && state.browserAudioBlob ? "Transcribing with OpenAI…"
    : waiting ? "Preparing / finishing recording…"
    : !native && !browserAvailable ? "Voice recording unavailable"
    : !native ? "OpenAI transcription ready"
    : state.voiceReviewOpen ? "Recording stopped · review transcript" : "Ready on iPhone";
  stateNode.dataset.state = state.voiceRecording ? "recording" : state.voicePaused ? "paused" : native || browserAvailable ? "ready" : "unavailable";
  document.querySelector("#recordElapsed").textContent = formatRecordingElapsed(recordingElapsed());
  document.querySelector("#start").hidden = state.voiceRecording || state.voicePaused;
  document.querySelector("#start").disabled = waiting || (!native && !browserAvailable) || Boolean(state.browserAudioBlob);
  document.querySelector("#stop").hidden = !state.voiceRecording;
  document.querySelector("#stop").disabled = waiting;
  document.querySelector("#pause").hidden = !state.voiceRecording;
  document.querySelector("#pause").disabled = waiting;
  document.querySelector("#resume").hidden = !state.voicePaused;
  document.querySelector("#resume").disabled = waiting || (!native && !browserAvailable);
  document.querySelector("#finish").hidden = !state.voicePaused;
  document.querySelector("#finish").disabled = waiting || (!native && !browserAvailable);
  document.querySelector("#voiceLiveText").textContent = state.voiceBusy && state.browserAudioBlob
    ? "Transcribing recording with OpenAI…"
    : !native && state.voiceRecording ? "Recording audio. The transcript appears after Stop."
    : recordingTranscript(state.voiceTranscript, state.voiceUnconfirmed, state.voiceCurrentText, state.voiceRunId) || "No recording yet.";
  document.querySelector("#voiceReviewPanel").hidden = !state.voiceReviewOpen;
  const review = document.querySelector("#voiceReviewText");
  if (document.activeElement !== review) review.value = state.voiceReviewText;
  review.readOnly = active || waiting || state.voiceReviewProcessed || Boolean(state.voiceBatch?.items.some(item => item.saved));
  document.querySelector("#processVoiceReview").disabled = active || waiting || state.voiceReviewProcessed;
  document.querySelector("#processVoiceReview").textContent = state.voiceReviewProcessed ? "Added to job"
    : state.voiceBatch?.validationBlocked ? "Retry interpretation (one retry maximum)"
    : state.voiceBatch ? "Update measurement preview" : "Review measurements";
  const confirmBatch = document.querySelector("#confirmVoiceBatch");
  const readyCount = state.voiceBatch ? batchReadyItems(state.voiceBatch).length : 0;
  confirmBatch.hidden = !state.voiceBatch || state.voiceReviewProcessed;
  confirmBatch.disabled = active || waiting || !readyCount || state.voiceBatch?.sourceText !== state.voiceReviewText;
  confirmBatch.textContent = state.voiceBatch?.validationBlocked ? "Interpretation needs review"
    : state.voiceBatch && !state.voiceBatch.items.length && !state.voiceBatch.issues.some(issue => !issue.resolved)
      ? "No measurements to confirm"
    : state.voiceBatch?.interpreter === "gpt" && !readyCount && !state.voiceReviewProcessed
      ? "Resolve highlighted items to confirm"
      : `Confirm & save ${readyCount} measurement${readyCount === 1 ? "" : "s"}`;
  document.querySelector("#discardVoiceReview").disabled = active || waiting;
  document.querySelector("#retryBrowserTranscription").hidden = !state.browserAudioBlob;
  document.querySelector("#retryBrowserTranscription").disabled = waiting || !state.browserAudioBlob;
  document.querySelector("#discardBrowserAudio").hidden = !state.browserAudioBlob;
  document.querySelector("#discardBrowserAudio").disabled = waiting || !state.browserAudioBlob;
  document.querySelector("#voiceReviewStatus").textContent = state.voiceReviewProcessed
    ? "Measurements saved. You can start a new recording."
    : `Review for ${state.activeJob?.name || "this job"} · ${state.voiceContext?.section || state.section || "choose a section in Settings"}. Nothing is added until you process it.`;
  document.querySelector("#sectionSelect").disabled = active || state.voiceBusy;
  document.querySelector("#saveManual").disabled = active || waiting;
  document.querySelector("#manualText").readOnly = active || waiting;
  document.querySelector("#tileManual").disabled = active || waiting;
  document.querySelector("#tileJobs").disabled = state.voiceBusy || state.voiceStarting || state.busy;
  if (state.voiceReady && !waiting) updateModelStatus({
    message: "Speech model ready. After caching, transcription works offline. Saving to shared jobs needs an internet connection.",
    isPreparing: false
  });
}

window.addEventListener("beforeunload", () => {
  if (state.voiceRecording && isWhisperKitAvailable()) WhisperVoice.stop().catch(() => {});
  if ((state.voiceRecording || state.voicePaused) && !isWhisperKitAvailable()) browserRecorder.discard();
  if (state.takeoffPdfUrl) URL.revokeObjectURL(state.takeoffPdfUrl);
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}

bootstrap();
