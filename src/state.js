// src/state.js
// Minimal pub-sub state store. The whole app subscribes once and re-renders
// on every state change.

const listeners = new Set();

export const state = {
  user: null,         // session user
  token: null,
  page: "login",      // current page: login | register | dashboard | new | review | cases | audit
  cases: [],          // all cases cached in memory
  selectedCaseId: null,
  patientBrowse: false, // a patient pressed Back: show the list of reports even when there is only one
  patientLang: "english", // "english" | "traditionalChinese" for the Patient Portal
  selectedPatientId: null,
  pendingRequestId: null,
  shareToken: null,
  pendingFilter: { status: "all", q: "", urgentOnly: false },
  query: {},          // the list filters currently in the address bar, same values sent to the API
  loading: false,
  errorMsg: "",
  toast: "",          // transient banner text
};

function currentHash() {
  try { return String(window.location?.hash || ""); }
  catch { return ""; }
}

function writeHash(hash, { replace } = {}) {
  try {
    if (!window.location || currentHash() === hash) return;
    if (replace && window.history?.replaceState) {
      const url = new URL(window.location.href);
      url.hash = hash;
      window.history.replaceState(null, "", url);
      return;
    }
    window.location.hash = hash;
  } catch { /* linkedom / tests */ }
}

export function compactQuery(query) {
  const out = {};
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === false || value === "") continue;
    out[key] = value === true ? "1" : String(value);
  }
  return out;
}

export function queryString(query) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(compactQuery(query))) params.set(key, value);
  const text = params.toString();
  return text ? `?${text}` : "";
}

function queryFromHash(hash) {
  const full = String(hash || "").replace(/^#/, "");
  const text = full.includes("?") ? full.slice(full.indexOf("?") + 1) : "";
  return compactQuery(Object.fromEntries(new URLSearchParams(text)));
}

export function parseHash(hash = currentHash()) {
  const raw = String(hash || "").replace(/^#/, "").split("?")[0];
  const parts = raw.split("/").filter(Boolean).map((part) => {
    try { return decodeURIComponent(part); }
    catch { return part; }
  });
  const head = String(parts[0] || "").toLowerCase();
  let route;
  if (!head || head === "dashboard" || head === "worklist") {
    route = { page: "dashboard", selectedCaseId: null, selectedPatientId: null };
  } else if (head === "login") route = { page: "login" };
  else if (head === "register") route = { page: "register" };
  else if (head === "patients") {
    if (parts[1] === "new") route = { page: "new-patient" };
    else if (parts[1]) route = { page: "patient", selectedPatientId: parts.slice(1).join("/") };
    else route = { page: "patients", selectedPatientId: null };
  } else if (head === "cases") {
    if (parts[1] === "new") route = { page: "new" };
    else if (parts[1]) route = { page: "case", selectedCaseId: parts[1] };
    else route = { page: "cases", selectedCaseId: null };
  } else if (head === "review" && parts[1]) route = { page: "review", selectedCaseId: parts[1] };
  else if (head === "share" && parts[1]) route = { page: "share", shareToken: parts.slice(1).join("/") };
  else if (head === "users") route = { page: "users" };
  else if (head === "audit") route = { page: "audit" };
  else if (head === "beds") route = { page: "beds" };
  else if (head === "monitor") route = { page: "monitor" };
  else if (head === "labs") route = { page: "labs" };
  else if (head === "notes") route = { page: "notes" };
  else if (head === "requests") route = { page: "requests" };
  else if (head === "my-appointments") route = { page: "my-appointments" };
  else if (head === "my-reports") route = { page: "my-reports", selectedCaseId: parts[1] || null };
  else if (head === "notifications") route = { page: "notifications" };
  else if (head === "new") route = { page: "new" };
  else route = { page: "dashboard" };
  const query = queryFromHash(hash);
  if (Object.keys(query).length) route.query = query;
  return route;
}

export function hashFor(s = state) {
  return pathFor(s) + queryString(s.query);
}

function pathFor(s = state) {
  switch (s.page) {
    case "login": return "#/login";
    case "register": return "#/register";
    case "patients": return "#/patients";
    case "new-patient": return "#/patients/new";
    case "patient":
      return s.selectedPatientId
        ? `#/patients/${encodeURIComponent(s.selectedPatientId)}`
        : "#/patients";
    case "cases": return "#/cases";
    case "new": return "#/cases/new";
    case "case":
      return s.selectedCaseId
        ? `#/cases/${encodeURIComponent(s.selectedCaseId)}`
        : "#/cases";
    case "review":
      return s.selectedCaseId
        ? `#/review/${encodeURIComponent(s.selectedCaseId)}`
        : "#/cases";
    case "share":
      return s.shareToken
        ? `#/share/${encodeURIComponent(s.shareToken)}`
        : "#/dashboard";
    case "users": return "#/users";
    case "audit": return "#/audit";
    case "beds": return "#/beds";
    case "monitor": return "#/monitor";
    case "labs": return "#/labs";
    case "notes": return "#/notes";
    case "requests": return "#/requests";
    case "my-appointments": return "#/my-appointments";
    case "my-reports": return s.selectedCaseId ? `#/my-reports/${encodeURIComponent(s.selectedCaseId)}` : "#/my-reports";
    case "notifications": return "#/notifications";
    default: return "#/dashboard";
  }
}

export function applyHash() {
  const next = parseHash();
  const page = next.page || "dashboard";
  const query = next.query || {};
  const patch = { page, query };
  if (next.selectedCaseId !== undefined) patch.selectedCaseId = next.selectedCaseId;
  if (next.selectedPatientId !== undefined) patch.selectedPatientId = next.selectedPatientId;
  if (next.shareToken !== undefined) patch.shareToken = next.shareToken;
  if (
    page === state.page
    && queryString(query) === queryString(state.query)
    && (next.selectedCaseId === undefined || next.selectedCaseId === state.selectedCaseId)
    && (next.selectedPatientId === undefined || next.selectedPatientId === state.selectedPatientId)
    && (next.shareToken === undefined || next.shareToken === state.shareToken)
  ) {
    return false;
  }
  setState(patch, { skipHash: true });
  return true;
}

// Put the current list filters in the address bar without remounting the page.
export function replaceQuery(query) {
  state.query = compactQuery(query);
  writeHash(hashFor(state), { replace: true });
}

export function setState(patch, { skipHash, replaceHash } = {}) {
  Object.assign(state, patch);
  if (!skipHash) writeHash(hashFor(state), { replace: replaceHash });
  for (const fn of listeners) fn();
  try { window.dispatchEvent(new CustomEvent("state-render")); }
  catch { /* tests without window events */ }
}

export function setPage(page, payload = {}) {
  setState({ query: {}, page, ...payload });
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Write the banner straight into the DOM. Going through setState() remounts
// the current page and wipes whatever the clinician was typing.
export function toast(msg, ms = 3500) {
  const text = String(msg || "").trim();
  let host = document.getElementById("radassist-toast");
  if (!host && typeof document !== "undefined" && document.body) {
    host = document.createElement("div");
    host.id = "radassist-toast";
    host.setAttribute("role", "status");
    host.setAttribute("aria-live", "polite");
    host.className = "pointer-events-none fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-medium text-white shadow-lg";
    document.body.appendChild(host);
  }
  if (!host) return;
  host.textContent = text;
  host.hidden = !text;
  host.classList.remove("toast-in");
  void host.offsetWidth;
  if (text) host.classList.add("toast-in");
  clearTimeout(toast._timer);
  toast._timer = text
    ? setTimeout(() => {
        if (host.textContent === text) host.hidden = true;
      }, ms)
    : null;
}
