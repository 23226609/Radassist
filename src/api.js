// src/api.js
// Tiny fetch wrapper that:
//  - prepends /api
//  - attaches Bearer token when present
//  - JSON-parses responses and throws { status, message } on non-2xx

const BASE = "/api";
const COOKIE_ONLY = typeof import.meta !== "undefined" && import.meta.env?.VITE_AUTH_COOKIE_ONLY === "true";

function token() {
  if (COOKIE_ONLY) return "";
  try { return JSON.parse(localStorage.getItem("radassist.auth") || "{}").token || ""; }
  catch { return ""; }
}

export function setSession(session) {
  // session = { token, user }  or null to clear
  if (!session) {
    localStorage.removeItem("radassist.auth");
  } else if (COOKIE_ONLY) {
    // Cookie-only mode: keep non-sensitive user profile for fast paint; JWT stays in HttpOnly cookie.
    localStorage.setItem("radassist.auth", JSON.stringify({ user: session.user || null }));
  } else {
    localStorage.setItem("radassist.auth", JSON.stringify(session));
  }
}

export function getSession() {
  try {
    return JSON.parse(localStorage.getItem("radassist.auth") || "null");
  } catch { return null; }
}

const missingCaseIds = new Map();
const MISSING_CASE_MS = 60_000;

function rememberMissingCase(id) {
  const sid = String(id || "").trim();
  if (sid) missingCaseIds.set(sid, Date.now() + MISSING_CASE_MS);
}

function isMissingCase(id) {
  const sid = String(id || "").trim();
  const until = missingCaseIds.get(sid);
  if (!until) return false;
  if (Date.now() > until) {
    missingCaseIds.delete(sid);
    return false;
  }
  return true;
}

function missingCaseError(id) {
  const err = new Error(`Case ${id} not found`);
  err.status = 404;
  return err;
}

async function request(method, path, body, { raw, headers, signal } = {}) {
  const opts = {
    method,
    cache: "no-store",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(headers || {}),
    },
  };
  if (signal) opts.signal = signal;
  const t = token();
  if (t) opts.headers.Authorization = `Bearer ${t}`;

  if (body instanceof FormData) {
    opts.body = body;
  } else if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(`${BASE}${path}`, opts);
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    const e = new Error("Backend unreachable");
    e.status = 0;
    throw e;
  }

  if (raw) return res;

  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }

  if (!res.ok) {
    const message = data?.error || data?.message || `HTTP ${res.status}`;
    const err = new Error(message);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

const filmScales = new Map();

export function filmSpacingAdjust(imageId) {
  return filmScales.get(String(imageId)) || null;
}

export function clearFilmSpacingAdjust(imageId) {
  filmScales.delete(String(imageId));
}

export function clearClientCaches() {
  missingCaseIds.clear();
  filmScales.clear();
}

export const api = {
  // Auth
  login: (username, password) => request("POST", "/auth/login", { username, password }),
  register: (payload) => request("POST", "/auth/register", payload),
  me: () => request("GET", "/auth/me"),
  logout: () => request("POST", "/auth/logout"),

  // A patient's own appointments
  listAppointments: () => request("GET", "/appointments"),

  // The signed-in user's notifications. The bell asks for one page so it can read the unread count.
  listNotifications: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/notifications${q ? "?" + q : ""}`);
  },
  markNotificationRead: (id) => request("POST", `/notifications/${encodeURIComponent(id)}/read`, {}),
  markAllNotificationsRead: () => request("POST", "/notifications/read-all", {}),

  // Cases
  listCases: (params = {}, opts = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/cases${q ? "?" + q : ""}`, undefined, opts);
  },
  getCase: async (id, opts = {}) => {
    const sid = String(id || "").trim();
    if (!sid) throw missingCaseError(id);
    if (isMissingCase(sid)) throw missingCaseError(sid);
    try {
      return await request("GET", `/cases/${encodeURIComponent(sid)}`, undefined, opts);
    } catch (err) {
      if (err?.status === 404) rememberMissingCase(sid);
      throw err;
    }
  },
  createCase: (formData) =>
    request("POST", "/cases", formData, { headers: {} }), // FormData keeps its own Content-Type
  requestExam: (payload) => request("POST", "/cases/request", payload),
  confirmArrival: (id, payload) => request("POST", `/cases/${encodeURIComponent(id)}/arrive`, payload),
  xrayAvailability: (from, to) =>
    request("GET", `/cases/availability?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  handoverSummary: () => request("GET", "/cases/handover-summary"),
  runSlaCheck: (thresholdMinutes) => request("POST", "/cases/sla-check", { thresholdMinutes }),
  updateFollowUp: (id, status) =>
    request("POST", `/cases/${encodeURIComponent(id)}/follow-up`, { status }),
  updateCase: (id, payload) => request("PUT", `/cases/${encodeURIComponent(id)}`, payload),
  analyzeCase: (id) => request("POST", `/cases/${encodeURIComponent(id)}/analyze`),
  finalizeCase: (id) => request("POST", `/cases/${encodeURIComponent(id)}/finalize`),
  writeLaySummary: (id) => request("POST", `/cases/${encodeURIComponent(id)}/lay-summary`, {}),
  summariseFindings: (id) =>
    request("POST", `/cases/${encodeURIComponent(id)}/summarise-findings`),
  summariseDiagnosis: (id) =>
    request("POST", `/cases/${encodeURIComponent(id)}/summarise-diagnosis`),
  classifyTags: (id, sentences) =>
    request("POST", `/cases/${encodeURIComponent(id)}/classify-tags`, { sentences }),
  secondOpinion: (id, sepsisScreen = null) =>
    request("POST", `/cases/${encodeURIComponent(id)}/second-opinion`, { sepsisScreen }),
  // The agent's supporting evidence for the Second Reader's diagnosis. No notify: that is never asked for here.
  runAgent: (id) =>
    request("POST", `/cases/${encodeURIComponent(id)}/agent`, {}),
  rewriteChartFindings: (id) =>
    request("POST", `/cases/${encodeURIComponent(id)}/chart-findings`),
  shareCase: (id) => request("POST", `/cases/${encodeURIComponent(id)}/share`),
  unshareCase: (id) => request("DELETE", `/cases/${encodeURIComponent(id)}/share`),
  getSharedCase: (token) => request("GET", `/share/${encodeURIComponent(token)}`),
  sharedImageUrl: (token) => `${BASE}/share/${encodeURIComponent(token)}/image`,
  deleteCase: (id) => request("DELETE", `/cases/${encodeURIComponent(id)}`),
  deleteCases: (ids) => request("POST", "/cases/bulk-delete", { ids }),
  imageUrl: (imageId) => `${BASE}/images/${encodeURIComponent(imageId)}`,
  fetchImage: async (imageId) => {
    const res = await request("GET", `/images/${encodeURIComponent(imageId)}`, undefined, {
      raw: true,
      signal: AbortSignal.timeout(120000),
    });
    if (!res.ok) throw new Error(`Image fetch failed: HTTP ${res.status}`);
    const raw = res.headers.get("X-Pixel-Scale") || "";
    const [row, col] = raw.split(",").map(Number);
    if (row > 0 && col > 0 && (row !== 1 || col !== 1)) {
      filmScales.set(String(imageId), { row, col });
    }
    return res.blob();
  },

  // Patients
  listPatients: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/patients${q ? "?" + q : ""}`);
  },
  createPatient: (payload) => request("POST", "/patients", payload),
  getPatient: (id) => request("GET", `/patients/${encodeURIComponent(id)}`),
  updatePatient: (id, payload) => request("PUT", `/patients/${encodeURIComponent(id)}`, payload),
  deletePatient: (id) => request("DELETE", `/patients/${encodeURIComponent(id)}`),
  deletePatients: (ids) => request("POST", "/patients/bulk-delete", { ids }),

  // Users
  listUsers: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/users${q ? "?" + q : ""}`);
  },
  setUserActive: (id, isActive) =>
    request("PUT", `/users/${encodeURIComponent(id)}/active`, { isActive }),
  createUser: (payload) => request("POST", "/users", payload),
  deleteUser: (id) => request("DELETE", `/users/${encodeURIComponent(id)}`),

  // Audit
  listAudit: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request("GET", `/audit-logs${q ? "?" + q : ""}`);
  },
  deleteAudit: (id) => request("DELETE", `/audit-logs/${encodeURIComponent(id)}`),
  deleteAuditLogs: (ids) => request("POST", "/audit-logs/bulk-delete", { ids }),

  // Stats
  stats: (opts = {}) => request("GET", "/stats", undefined, opts),
};
