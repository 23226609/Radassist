// src/main.js
// Entry point. Wires up the state-render cycle and renders the right page.

import { state, setState, setPage, subscribe, applyHash, parseHash } from "./state.js";
import { api, getSession, setSession, clearClientCaches } from "./api.js";
import { Shell, stopHeaderPolls } from "./components/header.js";
import { renderLoginPage, renderRegisterPage } from "./components/login.js";
import { renderDashboardPage, stopDashboardWatch } from "./components/dashboard.js";
import { renderNewCasePage } from "./components/newCase.js";
import { renderReviewPage, stopReviewWatch, clearImageCache } from "./components/review.js";
import { renderAuditPage } from "./components/audit.js";
import { renderPatientsPage, renderPatientPage } from "./components/patients.js";
import { renderNewPatientPage } from "./components/newPatient.js";
import { renderCasesPage, renderCasePage, renderRequestedPage } from "./components/cases.js";
import { renderMyReportsPage } from "./components/myReports.js";
import { renderMyAppointmentsPage } from "./components/myAppointments.js";
import { renderNotificationsPage } from "./components/notifications.js";
import { renderUsersPage } from "./components/users.js";
import { renderMonitorPage, renderLabsPage, renderNotesPage } from "./components/clinical.js";
import { renderSharePage } from "./components/shareView.js";
import { isReportPopup, renderReportViewPage } from "./components/reportView.js";
import { stopReadAloud } from "./components/laySummary.js";
import { el, mount } from "./dom.js";
import { stopAnalysisWatch } from "./lib/analysisJob.js";
import { isChartWindow, renderChartWindow, closeChartPanel } from "./lib/chartWindow.js";
import { canUpload, canEditPatient, canSeeAudit, isAdmin, allowedPage, defaultPage, isTechnician, isPatient, roleOf } from "./lib/roles.js";
import "./index.css";

const app = document.getElementById("app");
let pageAbort = null;

function resetPageLifecycle() {
  pageAbort?.abort();
  pageAbort = typeof AbortController !== "undefined" ? new AbortController() : null;
  stopReadAloud();
  return pageAbort?.signal;
}

async function logout() {
  pageAbort?.abort();
  pageAbort = null;
  stopAnalysisWatch();
  stopDashboardWatch();
  stopReviewWatch();
  stopHeaderPolls();
  stopReadAloud();
  closeChartPanel();
  clearImageCache();
  clearClientCaches();
  try { await api.logout(); } catch { /* ignore */ }
  setSession(null);
  setState({ user: null, token: null, page: "login", query: {}, cases: [], selectedCaseId: null, selectedPatientId: null });
}

function routeFromHash(user) {
  const rawHash = String(window.location?.hash || "").replace(/^#\/?/, "").split("?")[0];
  const route = parseHash();
  if (!rawHash || !route.page || route.page === "login" || route.page === "register") {
    return { page: defaultPage(user), selectedCaseId: null, selectedPatientId: null };
  }
  return {
    page: route.page,
    selectedCaseId: route.selectedCaseId ?? null,
    selectedPatientId: route.selectedPatientId ?? null,
    shareToken: route.shareToken ?? null,
    query: route.query || {},
  };
}

async function bootstrap() {
  const route = parseHash();
  const session = getSession();
  if (route.page === "share") {
    setState({
      token: session?.token || null,
      user: session?.user || null,
      page: "share",
      shareToken: route.shareToken || null,
    }, { replaceHash: true });
    if (session?.token) {
      try {
        const me = await api.me();
        setState({ user: me.user }, { skipHash: true });
      } catch { /* public share still works */ }
    }
    return;
  }
  if (session?.token || session?.user) {
    const route = routeFromHash(session.user);
    setState({
      token: session.token || null,
      user: session.user,
      ...route,
    }, { replaceHash: true });
    try {
      const me = await api.me();
      const sameUser = state.user && me.user
        && state.user.userId === me.user.userId
        && state.user.role === me.user.role
        && state.user.name === me.user.name
        && state.user.patientId === me.user.patientId;
      setSession({ token: session.token || null, user: me.user });
      if (sameUser) {
        state.user = me.user;
      } else {
        setState({ user: me.user }, { skipHash: true });
      }
    } catch {
      setSession(null);
      setState({ token: null, user: null, page: "login", query: {} });
    }
  } else {
    const route = parseHash();
    setState({
      page: route.page === "register" ? "register" : "login",
    }, { replaceHash: true });
  }
}

function render() {
  if (state.page === "share") {
    const signal = resetPageLifecycle();
    const target = el("div");
    mount(app,
      el("div", { class: "min-h-screen bg-slate-50 text-slate-900" }, target)
    );
    renderSharePage({ target, signal });
    return;
  }

  // Login / Register are full-page views.
  if (!state.user) {
    resetPageLifecycle();
    if (state.page === "register") renderRegisterPage();
    else renderLoginPage();
    return;
  }

  // ?view=report&caseId=... is opened as its own browser window (clinicians only).
  // Don't remount if it's already up — a second pass (session refresh)
  // would destroy the textareas the doctor is typing in.
  if (isReportPopup()) {
    if (isPatient(state.user) || isTechnician(state.user)) {
      mount(app, el("main", { class: "p-8 text-sm text-slate-700" }, "You do not have permission to open this report view."));
      return;
    }
    if (app.dataset.reportPopup === "1") return;
    app.dataset.reportPopup = "1";
    const signal = resetPageLifecycle();
    const target = el("div");
    mount(app,
      el("div", { class: "min-h-screen bg-slate-50 text-slate-900" }, target)
    );
    renderReportViewPage({ target, signal });
    return;
  }

  // ?view=sepsis|notes|patient&patientId=... is a chart window for one patient (staff only).
  if (isChartWindow()) {
    if (isPatient(state.user)) {
      mount(app, el("main", { class: "p-8 text-sm text-slate-700" }, "Patient accounts cannot open clinical chart windows."));
      return;
    }
    if (app.dataset.chartWindow === "1") return;
    app.dataset.chartWindow = "1";
    resetPageLifecycle();
    renderChartWindow({ target: app });
    return;
  }

  // A patient account can open appointments, reports, and their own notifications. Every other page sends them back to My reports.
  if (allowedPage(state.user, state.page) !== state.page) {
    setPage("my-reports");
    return;
  }
  if (!canSeeAudit(state.user) && state.page === "audit") {
    setPage(defaultPage(state.user));
    return;
  }
  if (!isAdmin(state.user) && state.page === "users") {
    setPage(defaultPage(state.user));
    return;
  }
  if (state.page === "meds") {
    setPage(defaultPage(state.user));
    return;
  }
  if (roleOf(state.user) === "radiologist" && state.page === "labs") {
    setPage(defaultPage(state.user));
    return;
  }
  if (isTechnician(state.user) && ["dashboard", "cases", "case", "review", "labs"].includes(state.page)) {
    setPage("requests");
    return;
  }
  if (!canUpload(state.user) && state.page === "new") {
    setPage(defaultPage(state.user));
    return;
  }
  if (!canEditPatient(state.user) && state.page === "new-patient") {
    setPage("patients");
    return;
  }
  if (state.page === "beds") {
    setPage("patients");
    return;
  }

  let pageNode;

  switch (state.page) {
    case "dashboard": pageNode = "dashboard"; break;
    case "new":       pageNode = "new";       break;
    case "review":    pageNode = "review";    break;
    case "audit":     pageNode = "audit";     break;
    case "patients":    pageNode = "patients";     break;
    case "patient":     pageNode = "patient";      break;
    case "new-patient": pageNode = "new-patient";  break;
    case "cases":     pageNode = "cases";     break;
    case "case":      pageNode = "case";      break;
    case "users":     pageNode = "users";     break;
    case "monitor":   pageNode = "monitor";   break;
    case "labs":      pageNode = "labs";      break;
    case "notes":     pageNode = "notes";     break;
    case "requests":  pageNode = "requests";  break;
    case "my-reports": pageNode = "my-reports"; break;
    case "my-appointments": pageNode = "my-appointments"; break;
    case "notifications": pageNode = "notifications"; break;
    default:          pageNode = "dashboard";
  }

  const signal = resetPageLifecycle();
  const shell = Shell({ onLogout: logout });
  mount(app, shell.root);
  const target = shell.main;

  if (pageNode !== "dashboard") stopDashboardWatch();
  if (pageNode !== "review") stopReviewWatch();

  // Now mount the page content into target.
  if (pageNode === "dashboard") {
    renderDashboardPage({ target, signal });
  } else if (pageNode === "new") {
    renderNewCasePage({ target, signal });
  } else if (pageNode === "review") {
    renderReviewPage({ target, signal });
  } else if (pageNode === "audit") {
    renderAuditPage({ target, signal });
  } else if (pageNode === "patients") {
    renderPatientsPage({ target, signal });
  } else if (pageNode === "patient") {
    renderPatientPage({ target, signal });
  } else if (pageNode === "new-patient") {
    renderNewPatientPage({ target, signal });
  } else if (pageNode === "cases") {
    renderCasesPage({ target, signal });
  } else if (pageNode === "case") {
    renderCasePage({ target, signal });
  } else if (pageNode === "users") {
    renderUsersPage({ target, signal });
  } else if (pageNode === "monitor") {
    renderMonitorPage({ target, signal });
  } else if (pageNode === "labs") {
    renderLabsPage({ target, signal });
  } else if (pageNode === "notes") {
    renderNotesPage({ target, signal });
  } else if (pageNode === "requests") {
    renderRequestedPage({ target, signal });
  } else if (pageNode === "my-reports") {
    renderMyReportsPage({ target, signal });
  } else if (pageNode === "my-appointments") {
    renderMyAppointmentsPage({ target, signal });
  } else if (pageNode === "notifications") {
    renderNotificationsPage({ target, signal });
  }
}

// Subscribe once — every setState() (including setPage) triggers a render.
subscribe(render);

try {
  window.addEventListener("hashchange", () => {
    if (isReportPopup() || isChartWindow()) return;
    const next = parseHash();
    if (!state.user) {
      if (next.page === "register" || next.page === "login" || next.page === "share") applyHash();
      return;
    }
    if (next.page === "login" || next.page === "register") return;
    applyHash();
  });
} catch { /* tests */ }

bootstrap();
