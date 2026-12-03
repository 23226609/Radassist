// Hospital CMS shell, modelled on the COMP4126 CMS simulator:
// navy title bar, permanent MODULES column, gray workspace, status footer.

import { el } from "../dom.js";
import { state, setPage, setState } from "../state.js";
import { api } from "../api.js";
import { svgIcon } from "./icons.js";
import { bindListHotkeys } from "../lib/ui.js";
import { canUpload, canSeeAudit, isAdmin, isPatient, isTechnician, roleOf } from "../lib/roles.js";
import { stopReadAloud } from "./laySummary.js";

let requestCount = 0;
let requestPoll = null;
let requestUserId = "";
let unreadNote = 0;
let notePoll = null;
let noteUserId = "";

export function stopHeaderPolls() {
  if (requestPoll) { clearInterval(requestPoll); requestPoll = null; }
  if (notePoll) { clearInterval(notePoll); notePoll = null; }
  requestCount = 0;
  unreadNote = 0;
  requestUserId = "";
  noteUserId = "";
}

function paintRequestCount() {
  const slot = document.getElementById("request-count");
  if (!slot) return;
  const n = requestCount;
  slot.textContent = n > 0 ? String(n) : "";
  slot.classList.toggle("hidden", n < 1);
  slot.setAttribute("aria-label", n === 1 ? "1 open request" : `${n} open requests`);
}

function watchRequests() {
  if (!isTechnician(state.user)) return;
  const uid = state.user?.userId || state.user?.username || "";
  const load = async () => {
    if (!isTechnician(state.user)) return;
    try {
      const data = await api.listCases({ status: "requested" });
      if (!isTechnician(state.user)) return;
      requestCount = (data.cases || []).length;
      paintRequestCount();
    } catch { /* leave the last count */ }
  };
  if (!requestPoll || requestUserId !== uid) {
    requestUserId = uid;
    load();
    if (!requestPoll) {
      requestPoll = setInterval(load, 60000);
      if (requestPoll.unref) requestPoll.unref();
    }
  }
}

function paintNotificationCount() {
  const btn = document.getElementById("notification-bell");
  const slot = document.getElementById("notification-count");
  if (btn) btn.setAttribute("aria-label", unreadNote > 0 ? `${unreadNote} unread notifications` : "Notifications");
  if (!slot) return;
  const label = unreadNote > 99 ? "99+" : String(unreadNote);
  slot.textContent = unreadNote > 0 ? label : "";
  slot.classList.toggle("hidden", unreadNote < 1);
}

export function refreshNotificationBell() {
  if (!state.user) return;
  const expectedUser = state.user?.userId || state.user?.username || "";
  api.listNotifications({ page: 1, limit: 1 }).then((data) => {
    const currentUser = state.user?.userId || state.user?.username || "";
    if (!state.user || currentUser !== expectedUser) return;
    unreadNote = Number(data?.unread) || 0;
    paintNotificationCount();
  }).catch(() => { /* leave the last count */ });
}

function watchNotifications() {
  if (!state.user) return;
  const uid = state.user?.userId || state.user?.username || "";
  if (!notePoll || noteUserId !== uid) {
    noteUserId = uid;
    refreshNotificationBell();
    if (!notePoll) {
      notePoll = setInterval(refreshNotificationBell, 60000);
      if (notePoll.unref) notePoll.unref();
    }
  }
}

function go(page) {
  // Choosing My reports always opens at the list of reports, not at the report that was last open.
  if (page === "my-reports") setPage(page, { selectedCaseId: null, patientBrowse: false });
  else setPage(page);
}

function isActive(item) {
  const page = state.page;
  if (item.page === "new" || item.page === "new-patient") return page === item.page;
  if (item.page === "dashboard") return page === "dashboard" || page === "review";
  if (item.page === "requests") return page === "requests" || page === "new";
  if (item.page === "patients") return page === "patients" || page === "patient";
  if (item.page === "cases") return page === "cases" || page === "case";
  if (item.page === "users") return page === "users";
  return page === item.page;
}

function navButton(item) {
  const active = isActive(item);
  return el("button", {
    type: "button",
    title: item.label,
    "aria-label": item.label,
    class: `flex w-full flex-col items-center justify-center gap-1 border-b border-gray-300 border-l-4 px-1 py-2 text-center text-sm transition-colors md:flex-row md:justify-start md:gap-2 md:px-3 md:text-left ${
      active
        ? "border-l-ha-blue bg-blue-100 font-semibold text-ha-blue"
        : "border-l-transparent text-gray-700 hover:bg-gray-300"
    }`,
    onClick: () => go(item.page),
  },
    el("span", { class: "shrink-0", "aria-hidden": "true" }, svgIcon(item.icon, { size: 16 })),
    el("span", { class: "text-[9px] leading-tight md:text-sm" }, item.label),
    item.page === "requests"
      ? el("span", {
          id: "request-count",
          class: requestCount > 0
            ? "ml-auto min-w-5 rounded-full bg-amber-600 px-1.5 text-center text-[10px] font-bold text-white"
            : "ml-auto hidden min-w-5 rounded-full bg-amber-600 px-1.5 text-center text-[10px] font-bold text-white",
        }, requestCount > 0 ? String(requestCount) : "")
      : null
  );
}

function deptCode(user) {
  const role = roleOf(user);
  if (role === "admin") return "IT";
  if (role === "doctor") return "MED";
  if (role === "patient") return "PT";
  return "RAD";
}

function sidebar({ drawer = false } = {}) {
  // A patient has two modules: My appointments and My reports.
  const patientOnly = isPatient(state.user);
  const index = [
    { page: "patients", icon: "users", label: "Patient Master" },
  ];
  const ward = [
    { page: "monitor", icon: "activity", label: "Sepsis Monitor" },
    ...(isTechnician(state.user) || roleOf(state.user) === "radiologist" ? [] : [
      { page: "labs", icon: "file-text", label: "Lab Orders & Results" },
    ]),
    { page: "notes", icon: "edit", label: "Nursing / Care Notes" },
  ];
  const imaging = isTechnician(state.user)
    ? [{ page: "requests", icon: "file-text", label: "Requested case" }]
    : [
        { page: "dashboard", icon: "image", label: "X-ray Worklist" },
        ...(canUpload(state.user) ? [{ page: "new", icon: "plus", label: "Upload X-ray" }] : []),
        { page: "cases", icon: "file-text", label: "Case archive" },
      ];
  const admin = [
    ...(canSeeAudit(state.user) ? [{ page: "audit", icon: "shield", label: "Audit log" }] : []),
    ...(isAdmin(state.user) ? [{ page: "users", icon: "users", label: "Users" }] : []),
  ];
  const patientZh = patientOnly && state.patientLang === "traditionalChinese";
  const groups = patientOnly
    ? [[
      { page: "my-appointments", icon: "calendar", label: patientZh ? "我的預約" : "My appointments" },
      { page: "my-reports", icon: "file-text", label: patientZh ? "我的報告" : "My reports" },
    ]]
    : [index, ward, imaging, admin].filter((group) => group.length);

  return el("aside", {
    id: "app-modules",
    class: drawer
      ? "absolute inset-y-0 left-0 z-30 hidden w-52 flex-col overflow-y-auto border-r border-gray-400 bg-gray-200 shadow-xl"
      : "flex w-20 shrink-0 flex-col overflow-y-auto border-r border-gray-400 bg-gray-200 shadow-inner md:w-52",
    "aria-label": "Modules",
  },
    el("div", { class: `${drawer ? "block" : "hidden md:block"} border-b border-gray-400 bg-gray-300 p-2 text-xs font-bold text-gray-700 shadow-sm` }, patientZh ? "功能選單" : "MODULES"),
    el("nav", { class: "flex-1 p-1" },
      ...groups.flatMap((group, indexNo) => [
        indexNo ? el("div", { class: "my-2 border-t border-gray-400" }) : null,
        ...group.map(navButton),
      ])
    )
  );
}

export function Shell({ onLogout }) {
  bindListHotkeys();
  watchRequests();
  watchNotifications();
  const user = state.user || {};
  // Reporting needs the film, report and remarks in one screen, so the
  // modules column becomes a drawer behind a Menu button and the shell is
  // pinned to the window height.
  const focus = state.page === "review";
  // Work lists and registration stay inside the window, with no page scroll.
  const pinned = focus || state.page === "dashboard" || state.page === "cases" || state.page === "requests" || state.page === "new" || state.page === "patient" || state.page === "monitor" || state.page === "my-reports" || state.page === "my-appointments" || state.page === "notifications";
  const main = el("div", { class: pinned ? "flex h-full min-h-0 min-w-0 flex-col" : "min-w-0 flex-1 overflow-auto" });
  const modules = sidebar({ drawer: focus });
  const backdrop = focus
    ? el("div", { id: "app-modules-backdrop", class: "absolute inset-0 z-20 hidden bg-black/30", onClick: () => toggleModules(false) })
    : null;
  const menuButton = focus
    ? el("button", {
        id: "app-menu-button",
        type: "button",
        class: "flex items-center gap-1 rounded border border-stone-400 bg-white px-2 py-1 text-xs font-semibold text-stone-800 hover:bg-[#e4dfcc] focus:outline-none focus:ring-2 focus:ring-stone-300",
        "aria-controls": "app-modules",
        "aria-expanded": "false",
        onClick: () => toggleModules(),
      }, svgIcon("menu", { size: 14 }), "Menu")
    : null;
  function toggleModules(open = modules.classList.contains("hidden")) {
    modules.classList.toggle("hidden", !open);
    modules.classList.toggle("flex", open);
    backdrop?.classList.toggle("hidden", !open);
    menuButton?.setAttribute("aria-expanded", open ? "true" : "false");
  }
  const patientPortal = isPatient(user);
  const patientZh = patientPortal && state.patientLang === "traditionalChinese";
  const togglePatientLang = () => {
    stopReadAloud();
    setState({ patientLang: patientZh ? "english" : "traditionalChinese" }, { skipHash: true });
  };
  const root = el("div", { class: `flex ${pinned ? "h-screen" : "min-h-screen"} flex-col bg-gray-200 font-sans text-sm text-slate-900` },
    el("header", { class: "z-10 flex flex-wrap items-center justify-between gap-2 border-b-4 border-[#d9d3bc] bg-ha-paper p-2 text-stone-900 shadow-md" },
      el("div", { class: "flex min-w-0 items-center gap-2" },
        menuButton,
        svgIcon("activity", { size: 20, class: "shrink-0" }),
        patientPortal
          ? el("h1", { class: "truncate text-sm font-bold tracking-wide sm:text-lg" }, patientZh ? "RadAssist · 病人門戶" : "RadAssist · Patient Portal")
          : el("h1", { class: "truncate text-sm font-bold tracking-wide sm:text-lg" },
            "Clinical Management System ",
            el("span", { class: "hidden lg:inline" }, "· RadAssist")
          ),
        patientPortal
          ? null
          : el("span", { class: "ml-2 hidden rounded border border-[#d9d3bc] bg-white px-2 py-0.5 text-xs font-bold text-stone-800 sm:inline" }, "INPATIENT")
      ),
      el("div", { class: "flex items-center gap-2 text-xs sm:gap-4 sm:pr-2" },
        el("span", { class: "hidden xl:inline" }, patientZh ? `使用者：${user.name || "—"}` : `User: ${user.name || "—"}`),
        patientPortal ? null : el("span", { class: "hidden capitalize xl:inline" }, user.role || ""),
        patientPortal ? null : el("span", { class: "hidden xl:inline" }, `Dept: ${deptCode(user)}`),
        patientPortal ? null : el("span", { class: "hidden xl:inline" }, "Workstation: Demo radiology"),
        patientPortal
          ? el("button", {
              id: "patient-lang-toggle",
              type: "button",
              class: "rounded border border-stone-400 bg-white px-2.5 py-1 font-semibold text-stone-800 hover:bg-[#e4dfcc] focus:outline-none focus:ring-2 focus:ring-stone-300",
              onClick: togglePatientLang,
            }, patientZh ? "Switch to English" : "切換繁體中文")
          : null,
        el("button", {
          id: "notification-bell",
          type: "button",
          class: "relative flex items-center rounded border border-stone-400 bg-white p-1.5 text-stone-800 hover:bg-[#e4dfcc] focus:outline-none focus:ring-2 focus:ring-stone-300",
          "aria-label": patientZh
            ? (unreadNote > 0 ? `${unreadNote} 則未讀通知` : "通知")
            : (unreadNote > 0 ? `${unreadNote} unread notifications` : "Notifications"),
          onClick: () => setPage("notifications"),
        },
          svgIcon("bell", { size: 16 }),
          el("span", {
            id: "notification-count",
            class: unreadNote > 0
              ? "absolute -right-1.5 -top-1.5 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-4 text-white"
              : "absolute -right-1.5 -top-1.5 hidden min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-4 text-white",
          }, unreadNote > 0 ? (unreadNote > 99 ? "99+" : String(unreadNote)) : "")
        ),
        el("button", {
          type: "button",
          class: "flex items-center gap-1 rounded border border-stone-400 bg-white px-2 py-1 font-semibold text-stone-800 hover:bg-[#e4dfcc] focus:outline-none focus:ring-2 focus:ring-stone-300",
          "aria-label": patientZh ? "登出" : "Sign out",
          onClick: onLogout,
        }, svgIcon("log-out", { size: 13 }), el("span", { class: "hidden sm:inline" }, patientZh ? "登出" : "Sign out"))
      )
    ),
    el("div", { class: "relative flex min-h-0 flex-1 overflow-hidden" },
      modules,
      backdrop,
      el("main", { class: `min-w-0 flex-1 ${pinned ? "flex min-h-0 flex-col overflow-hidden" : "overflow-auto"} bg-gray-100 p-2 shadow-inner` }, main)
    ),
    el("footer", { class: "flex justify-between gap-2 border-t border-gray-400 bg-gray-300 p-1 px-2 text-[10px] text-gray-600 sm:px-4 sm:text-xs" },
      el("span", {}, patientZh ? "住院及X光模擬系統 · 僅供示範資料" : "Inpatient and X-ray simulator · demonstration data only"),
      el("span", {}, new Date().toLocaleString())
    )
  );
  return { root, main };
}

export function Header({ onLogout }) {
  return Shell({ onLogout }).root;
}
