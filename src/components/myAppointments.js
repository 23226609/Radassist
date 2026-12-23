// The patient's appointments page: their own booked chest X-rays, newest first. Read only. The server
// returns only this patient's own appointments, so nothing here can show anyone else's.

import { el, mount } from "../dom.js";
import { state, toast } from "../state.js";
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
  let selectedIdx = null;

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
        !loading && !error && rows.length
        ? el("p", { class: "text-xs font-medium text-ha-blue" }, zh ? "點擊下方任何預約項目，即可查看照 X 光前注意事項及當日需帶備物品。" : "Click any appointment below to view Pre-X-ray precautions and what to bring.")
        : null,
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
              el("tbody", { class: "divide-y divide-slate-100" }, ...rows.map((a, idx) => {
                const isSelected = selectedIdx === idx;
                return el("tr", {
                  class: `cursor-pointer transition-colors ${isSelected ? "bg-blue-50/70" : "hover:bg-slate-50/70"}`,
                  dataset: { status: a.status, appointmentRow: String(idx) },
                  tabindex: "0",
                  onClick: () => { selectedIdx = isSelected ? null : idx; paint(); },
                  onKeydown: (e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      selectedIdx = isSelected ? null : idx;
                      paint();
                    }
                  },
                },
                  el("td", { class: "whitespace-nowrap px-5 py-4 font-semibold tabular-nums text-slate-900" }, a.date),
                  el("td", { class: "whitespace-nowrap px-5 py-4 tabular-nums text-slate-600" }, a.time),
                  el("td", { class: "px-5 py-4 font-medium text-slate-800" }, examTitle(a.view, zh)),
                  el("td", { class: "whitespace-nowrap px-5 py-4" },
                    el("span", { class: `inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${zh ? "" : "capitalize "}ring-1 ring-inset ${STATUS_STYLE[a.status] || "bg-slate-100 text-slate-700 ring-slate-200"}` },
                      el("span", { class: `h-1.5 w-1.5 rounded-full ${STATUS_DOT[a.status] || "bg-slate-400"}`, "aria-hidden": "true" }),
                      zh ? (STATUS_LABEL_ZH[a.status] || a.status) : a.status))
                );
              })))))
        : null,
      selectedIdx !== null && rows[selectedIdx]
        ? (() => {
            const sel = rows[selectedIdx];
            const dontList = zh
              ? [
                  "如您已懷孕或懷疑可能懷孕，請務必於照 X 光前立即通知放射技師或醫生。",
                  "檢查前請除下頸部及胸前所有金屬物品（頸鏈、襟針、手錶、含鋼圈或金屬扣內衣）。",
                  "避免於胸口塗抹厚重藥膏或含金屬微粒的護理用品，以免影響影像清晰度。",
                ]
              : [
                  "Tell the radiographer immediately before the scan if you are pregnant or might be pregnant.",
                  "Remove all metal items around your neck and chest (necklaces, pins, watches, underwire or metal-clasp bras).",
                  "Avoid thick chest ointments or metallic powders before the exam so the X-ray image stays clear.",
                ];
            const bringList = zh
              ? [
                  "香港身份證或有效身份證明文件（核對病人編號及出生日期）。",
                  "醫生轉介信或預約確認資料（如適用）。",
                  "過往胸部 X 光舊片或報告（如有，方便醫生對比變化）。",
                  "建議穿著寬鬆、無金屬拉鍊或鈕扣、方便更換的上衣。",
                ]
              : [
                  "Your HKID or valid photo ID (for identity and patient number check-in).",
                  "Your doctor's referral form or appointment confirmation (if applicable).",
                  "Any prior chest X-ray films or reports, if available for comparison.",
                  "Wear loose, comfortable clothing without metal zippers or buttons.",
                ];
            return el("section", {
              id: "appointment-prep-card",
              class: "rounded-xl border border-blue-200 bg-white p-5 shadow-sm",
            },
              el("div", { class: "flex flex-wrap items-start justify-between gap-2 border-b border-slate-200 pb-3" },
                el("div", {},
                  el("h2", { class: "text-base font-bold text-ha-blue" },
                    zh ? `檢查前須知與準備清單 — ${examTitle(sel.view, true)}` : `Pre-X-ray Preparation & Checklist — ${examTitle(sel.view, false)}`),
                  el("p", { class: "mt-0.5 text-xs text-slate-500" },
                    zh ? `預約時間：${sel.date} ${sel.time} · 請於預約時間前 15 分鐘到達放射科登記處報到` : `Scheduled: ${sel.date} at ${sel.time} · Please arrive 15 minutes early at Radiology Reception`)
                ),
                el("div", { class: "flex flex-wrap items-center gap-1.5" },
                  el("button", {
                    id: "copy-prep-checklist",
                    type: "button",
                    class: "rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50",
                    onClick: () => {
                      const lines = [
                        zh ? `檢查前須知與準備清單 — ${examTitle(sel.view, true)}` : `Pre-X-ray Preparation & Checklist — ${examTitle(sel.view, false)}`,
                        zh ? `預約時間：${sel.date} ${sel.time}` : `Scheduled: ${sel.date} at ${sel.time}`,
                        "",
                        zh ? "檢查前注意事項：" : "Before Your X-ray:",
                        ...dontList.map((x) => `- ${x}`),
                        "",
                        zh ? "當日需帶備物品：" : "What to Bring:",
                        ...bringList.map((x) => `- ${x}`),
                      ];
                      navigator.clipboard?.writeText(lines.join("\n"));
                      toast(zh ? "已複製檢查前準備清單。" : "Copied preparation checklist.");
                    },
                  }, zh ? "複製清單" : "Copy checklist"),
                  el("button", {
                    id: "print-prep-checklist",
                    type: "button",
                    class: "rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50",
                    onClick: () => window.print?.(),
                  }, zh ? "列印" : "Print"),
                  el("button", {
                    type: "button",
                    class: "rounded border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50",
                    onClick: () => { selectedIdx = null; paint(); },
                  }, zh ? "關閉" : "Close")
                )
              ),
              el("div", { class: "mt-4 grid gap-4 md:grid-cols-2" },
                el("div", { class: "rounded-lg border border-amber-200 bg-amber-50/60 p-4" },
                  el("h3", { class: "text-xs font-bold uppercase tracking-wide text-amber-900" },
                    zh ? "檢查前注意事項（請勿佩戴／需提前告知）" : "Before Your X-ray (Important Precautions)"),
                  el("ul", { class: "mt-2 list-disc space-y-1.5 pl-4 text-xs leading-5 text-amber-950" },
                    ...dontList.map((item) => el("li", {}, item)))
                ),
                el("div", { class: "rounded-lg border border-sky-200 bg-sky-50/60 p-4" },
                  el("h3", { class: "text-xs font-bold uppercase tracking-wide text-sky-900" },
                    zh ? "當日需帶備物品" : "What to Bring"),
                  el("ul", { class: "mt-2 list-disc space-y-1.5 pl-4 text-xs leading-5 text-sky-950" },
                    ...bringList.map((item) => el("li", {}, item)))
                )
              )
            );
          })()
        : null,
      !loading && !error && rows.length
        ? el("p", { class: "text-xs text-slate-500" }, zh ? "已完成的X光報告經放射科醫生審核後，會顯示於「我的報告」內。" : "Completed X-ray reports appear under My reports once reviewed and endorsed by a radiologist.")
        : null
    ));
  }

  paint();
  load();
}
