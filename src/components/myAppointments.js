// The patient's appointments page: their own booked chest X-rays, newest first. Read only. The server
// returns only this patient's own appointments, so nothing here can show anyone else's.

import { el, mount } from "../dom.js";
import { state } from "../state.js";
import { api } from "../api.js";
import { svgIcon } from "./icons.js";
import { reportTitle } from "../../shared/reportTags.js";

const STATUS_STYLE = {
  booked: "bg-blue-50 text-blue-700 ring-blue-200/80",
  "checked in": "bg-amber-50 text-amber-800 ring-amber-200/80",
  completed: "bg-emerald-50 text-emerald-700 ring-emerald-200/80",
};

const STATUS_DOT = {
  booked: "bg-blue-500",
  "checked in": "bg-amber-500",
  completed: "bg-emerald-500",
};

const STATUS_LABEL_ZH = {
  booked: "已預約",
  "checked in": "已報到",
  completed: "已完成",
};

function examTitle(view, zh) {
  if (!zh) return reportTitle(view);
  const v = String(view || "").trim();
  if (v === "PA") return "胸部 X 光（正位 PA）";
  if (v === "AP") return "胸部 X 光（前後位 AP）";
  if (v === "AP supine") return "胸部 X 光（仰臥位 AP）";
  if (v === "Lateral") return "胸部 X 光（側位）";
  return "胸部 X 光";
}

export function renderMyAppointmentsPage({ target }) {
  let rows = [];
  let loading = true;
  let error = "";

  async function load() {
    try {
      const data = await api.listAppointments();
      rows = Array.isArray(data.appointments) ? data.appointments : [];
    } catch (err) {
      error = err.message || "Could not load your appointments.";
    } finally {
      loading = false;
      paint();
    }
  }

  function paint() {
    const zh = state.patientLang === "traditionalChinese";
    const upcomingCount = rows.filter((a) => a.status !== "completed").length;
    const completedCount = rows.filter((a) => a.status === "completed").length;
    const headers = zh ? ["日期", "時間", "檢查項目", "狀態"] : ["Date", "Time", "Exam", "Status"];

    mount(target, el("div", { id: "my-appointments", class: "mx-auto flex h-full min-h-0 w-full max-w-5xl flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-6" },
      el("div", { class: "flex shrink-0 flex-wrap items-end justify-between gap-3 border-b border-gray-300 pb-3" },
        el("div", {},
          el("h1", { class: "text-xl font-bold text-ha-blue" }, zh ? "我的預約" : "My appointments"),
          state.user?.name
            ? el("p", { class: "mt-0.5 text-xs text-slate-500" }, zh ? `已登入：${state.user.name}` : `Signed in as ${state.user.name}`)
            : null
        ),
        rows.length
          ? el("div", { class: "flex flex-wrap items-center gap-2 text-xs font-medium" },
            upcomingCount > 0
              ? el("span", { class: "inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-blue-700 ring-1 ring-inset ring-blue-200/70" },
                el("span", { class: "h-1.5 w-1.5 rounded-full bg-blue-500", "aria-hidden": "true" }),
                zh ? `${upcomingCount} 項即將進行` : `${upcomingCount} upcoming`)
              : null,
            completedCount > 0
              ? el("span", { class: "inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-emerald-700 ring-1 ring-inset ring-emerald-200/70" },
                el("span", { class: "h-1.5 w-1.5 rounded-full bg-emerald-500", "aria-hidden": "true" }),
                zh ? `${completedCount} 項已完成` : `${completedCount} completed`)
              : null
          )
          : null
      ),
      loading
        ? el("div", { class: "rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 shadow-sm" }, zh ? "載入中…" : "Loading…")
        : null,
      error
        ? el("p", { id: "my-appointments-error", class: "rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700" }, error)
        : null,
      !loading && !error && !rows.length
        ? el("div", { class: "rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center shadow-sm" },
          el("div", { class: "mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400", "aria-hidden": "true" },
            svgIcon("calendar", { size: 20 })),
          el("p", { id: "my-appointments-empty", class: "text-sm font-medium text-slate-600" }, zh ? "尚未有預約。" : "No appointments yet."))
        : null,
      rows.length
        ? el("div", { id: "my-appointments-list", class: "overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-sm" },
          el("div", { class: "overflow-x-auto" },
            el("table", { class: "w-full text-left text-sm" },
              el("thead", { class: "border-b border-slate-200 bg-slate-50/90 text-[11px] font-semibold uppercase tracking-wider text-slate-500" },
                el("tr", {}, ...headers.map((h) => el("th", { class: "px-5 py-3.5 font-semibold" }, h)))),
              el("tbody", { class: "divide-y divide-slate-100" }, ...rows.map((a) =>
                el("tr", { class: "transition-colors hover:bg-slate-50/70", dataset: { status: a.status } },
                  el("td", { class: "whitespace-nowrap px-5 py-4 font-semibold tabular-nums text-slate-900" }, a.date),
                  el("td", { class: "whitespace-nowrap px-5 py-4 tabular-nums text-slate-600" }, a.time),
                  el("td", { class: "px-5 py-4 font-medium text-slate-800" }, examTitle(a.view, zh)),
                  el("td", { class: "whitespace-nowrap px-5 py-4" },
                    el("span", { class: `inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${zh ? "" : "capitalize "}ring-1 ring-inset ${STATUS_STYLE[a.status] || "bg-slate-100 text-slate-700 ring-slate-200"}` },
                      el("span", { class: `h-1.5 w-1.5 rounded-full ${STATUS_DOT[a.status] || "bg-slate-400"}`, "aria-hidden": "true" }),
                      zh ? (STATUS_LABEL_ZH[a.status] || a.status) : a.status))
                ))))))
        : null,
      !loading && !error && rows.length
        ? el("p", { class: "text-xs text-slate-500" }, zh ? "已完成的X光報告經放射科醫生審核後，會顯示於「我的報告」內。" : "Completed X-ray reports appear under My reports once reviewed and endorsed by a radiologist.")
        : null
    ));
  }

  paint();
  load();
}
