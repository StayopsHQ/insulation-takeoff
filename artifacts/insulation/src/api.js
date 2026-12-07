import { Capacitor } from "@capacitor/core";

const apiBaseUrl = String(import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");

function resolveUrl(path) {
  if (Capacitor.isNativePlatform() && !apiBaseUrl) {
    throw new Error("The iPhone build needs VITE_API_BASE_URL set to the verified Cloudflare Worker URL.");
  }
  return apiBaseUrl ? `${apiBaseUrl}${path}` : path;
}

async function request(path, options = {}) {
  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  const response = await fetch(resolveUrl(path), {
    ...options,
    credentials: options.credentials || (apiBaseUrl ? "include" : "same-origin"),
    headers: {
      ...(options.body && !(options.body instanceof Blob) && !isFormData ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    }
  });
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const message = typeof payload === "object" ? payload.error : payload;
    throw new Error(message || `Request failed (${response.status})`);
  }
  return payload;
}

export const api = {
  me: () => request("/api/me"),
  setup: data => request("/api/setup", { method: "POST", body: JSON.stringify(data) }),
  login: data => request("/api/login", { method: "POST", body: JSON.stringify(data) }),
  logout: () => request("/api/logout", { method: "POST" }),
  passwordRecoveryStatus: () => request("/api/password-recovery/status"),
  requestPasswordReset: email => request("/api/password-reset/request", {
    method: "POST", body: JSON.stringify({ email })
  }),
  completePasswordReset: (token, password) => request("/api/password-reset/complete", {
    method: "POST", body: JSON.stringify({ token, password })
  }),
  requestEmailVerification: email => request("/api/email-verification/request", {
    method: "POST", body: JSON.stringify({ email })
  }),
  confirmEmailVerification: token => request("/api/email-verification/confirm", {
    method: "POST", body: JSON.stringify({ token })
  }),
  createUser: data => request("/api/users", { method: "POST", body: JSON.stringify(data) }),
  listJobs: () => request("/api/jobs"),
  createJob: data => request("/api/jobs", { method: "POST", body: JSON.stringify(data) }),
  updateJob: (id, data) => request(`/api/jobs/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteJob: id => request(`/api/jobs/${encodeURIComponent(id)}`,{method:"DELETE"}),
  shareJob: (id, data) => request(`/api/jobs/${encodeURIComponent(id)}/members`, { method: "POST", body: JSON.stringify(data) }),
  listMeasurements: jobId => request(`/api/jobs/${encodeURIComponent(jobId)}/measurements`),
  createMeasurement: (jobId, data) => request(`/api/jobs/${encodeURIComponent(jobId)}/measurements`, { method: "POST", body: JSON.stringify(data) }),
  updateMeasurement: (id, data) => request(`/api/measurements/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteMeasurement: id => request(`/api/measurements/${encodeURIComponent(id)}`, { method: "DELETE" }),
  transcriptionStatus: () => request("/api/transcription-status"),
  listLearnedCorrections: (offset = 0) => request(`/api/learned-corrections?offset=${encodeURIComponent(offset)}`),
  saveLearnedCorrection: example => request("/api/learned-corrections", { method:"POST", body:JSON.stringify(example) }),
  setCorrectionLearningEnabled: enabled => request("/api/learned-corrections/preferences", {
    method:"PATCH", body:JSON.stringify({ enabled })
  }),
  setLearnedCorrectionEnabled: (id, enabled) => request(`/api/learned-corrections/${encodeURIComponent(id)}`, {
    method:"PATCH", body:JSON.stringify({ enabled })
  }),
  deleteLearnedCorrection: id => request(`/api/learned-corrections/${encodeURIComponent(id)}`, { method:"DELETE" }),
  interpretTranscript: (jobId, transcript, section) => request("/api/interpret", {
    method: "POST", body: JSON.stringify({ jobId, transcript, section: section || null })
  }),
  transcribeAudio: (jobId, audioBlob) => {
    const body = new FormData();
    body.set("jobId", String(jobId));
    const extension = audioBlob.type.includes("mp4") ? "m4a" : audioBlob.type.includes("ogg") ? "ogg" : "webm";
    body.set("audio", audioBlob, `takeoff.${extension}`);
    return request("/api/transcribe", { method: "POST", body });
  }
};