// The patient's reports page. A patient account can only read: their own endorsed reports and the plain-language
// summary of each. There is no edit, no endorse and no AI here, and the server returns nothing else.
//
// Flow: choose first, then show.
//   1. The list of the patient's own reports, newest first. Each is a button named by its date (2026/11/26)
//      with the exam type under it. No case ID.
//   2. After a date is chosen: that report in two columns on one screen (plain language left, report right),
//      a "← Back to all reports" button, "Download PDF", and optional "View X-ray".
// A patient with exactly one report goes straight to it.

import { el, mount } from "../dom.js";
import { state, setPage, setState } from "../state.js";
import { api } from "../api.js";
import { emptyState } from "../lib/ui.js";
import { svgIcon } from "./icons.js";
import { patientReportView, plainLabelForHighlight } from "./laySummary.js";
import { reportChoiceList, reportDate, examLabel, sortReports } from "./patientReportNav.js";
import { downloadPatientReportPdf } from "../lib/patientReportPdf.js";

// The last list the server gave this patient, so a re-render does not flash an empty page. It is kept
// per user, so a different patient signing in on the same screen never sees it.
let last = { userId: "", cases: null };

const XRAY_UI = {
  english: {
    view: "View X-ray",
    close: "Close",
    highlight: "Highlight areas mentioned in summary",
    note: "X-ray images can look complex; this view is for reference only and should be interpreted by your doctor.",
    loading: "Loading X-ray…",
    missing: "This report has no X-ray image on file.",
    failed: "Could not load the X-ray.",
  },
  traditionalChinese: {
    view: "查看X光片",
    close: "關閉",
    highlight: "標示摘要提及的範圍",
    note: "X光片看起來可能較複雜；此畫面僅供參考，應由醫生解讀。",
    loading: "正在載入X光片…",
    missing: "此報告沒有X光片。",
    failed: "無法載入X光片。",
  },
};

export function renderMyReportsPage({ target, signal } = {}) {
  const userId = String(state.user?.userId || state.user?.username || "");
  const remembered = last.userId === userId ? last.cases : null;
  let cases = remembered || [];
  let loading = !remembered;
  let error = "";
  let lang = state.patientLang === "traditionalChinese" ? "traditionalChinese" : "english";
  let pdfBusy = false;
  let pdfError = "";
  let xrayOpen = false;
  let xrayHighlight = false;
  let xrayUrl = "";
  let xrayError = "";
  let xrayLoading = false;

  const choose = (caseId) => setPage("my-reports", { selectedCaseId: caseId, patientBrowse: false });
  const back = () => {
    xrayOpen = false;
    revokeXray();
    setPage("my-reports", { selectedCaseId: null, patientBrowse: true });
  };

  function revokeXray() {
    if (xrayUrl) {
      try { URL.revokeObjectURL(xrayUrl); } catch { /* linkedom */ }
      xrayUrl = "";
    }
  }

  signal?.addEventListener("abort", () => {
    xrayOpen = false;
    revokeXray();
  }, { once: true });

  if (typeof document !== "undefined") {
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && xrayOpen) {
        e.preventDefault();
        closeXray();
      }
    }, signal ? { signal } : undefined);
  }

  async function load() {
    error = "";
    try {
      const data = await api.listCases();
      if (signal?.aborted) return;
      cases = sortReports(Array.isArray(data.cases) ? data.cases : []);
      last = { userId, cases };
    } catch (err) {
      if (signal?.aborted) return;
      cases = [];
      last = { userId: "", cases: null };
      error = err.message || "Could not load your reports.";
    } finally {
      loading = false;
      if (!signal?.aborted) paint();
    }
  }

  async function download(current) {
    pdfBusy = true;
    pdfError = "";
    paint();
    try {
      await downloadPatientReportPdf(current);
    } catch (err) {
      pdfError = err.message || "Could not make the PDF.";
    } finally {
      pdfBusy = false;
      paint();
    }
  }

  async function openXray(current) {
    const ui = XRAY_UI[lang] || XRAY_UI.english;
    xrayOpen = true;
    xrayError = "";
    xrayHighlight = false;
    if (!current.imageId) {
      xrayError = ui.missing;
      paint();
      return;
    }
    if (xrayUrl) {
      paint();
      return;
    }
    xrayLoading = true;
    paint();
    try {
      const blob = await api.fetchImage(current.imageId);
      revokeXray();
      xrayUrl = URL.createObjectURL(blob);
    } catch (err) {
      xrayError = err.message || ui.failed;
    } finally {
      xrayLoading = false;
      paint();
    }
  }

  function closeXray() {
    xrayOpen = false;
    xrayHighlight = false;
    paint();
  }

  // Which report is open: the one chosen, or the only one the patient has (unless they pressed Back).
  function openReport() {
    const chosen = cases.find((c) => c.caseId === state.selectedCaseId);
    if (chosen) return chosen;
    return cases.length === 1 && !state.patientBrowse ? cases[0] : null;
  }

  function xrayModal(current) {
    const ui = XRAY_UI[lang] || XRAY_UI.english;
    const glossary = current?.laySummary?.[lang]?.glossary;
    const highlights = Array.isArray(current.filmHighlights) ? current.filmHighlights : [];
    return el("div", {
      id: "xray-modal",
      class: "fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-6",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": ui.view,
      onClick: (e) => { if (e.target === e.currentTarget) closeXray(); },
    },
      el("div", { class: "flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white shadow-xl" },
        el("div", { class: "flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3" },
          el("h2", { class: "text-base font-bold text-slate-900" }, ui.view),
          el("button", {
            id: "xray-modal-close",
            type: "button",
            class: "rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50",
            onClick: closeXray,
          }, ui.close)
        ),
        el("div", { class: "min-h-0 flex-1 overflow-y-auto px-4 py-3" },
          xrayLoading
            ? el("p", { class: "py-10 text-center text-sm text-slate-500" }, ui.loading)
            : null,
          xrayError
            ? el("p", { id: "xray-modal-error", class: "rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" }, xrayError)
            : null,
          xrayUrl
            ? el("div", { class: "mx-auto w-fit max-w-full" },
              el("div", { class: "relative inline-block max-w-full" },
                el("img", {
                  id: "xray-modal-image",
                  src: xrayUrl,
                  alt: "Chest X-ray",
                  class: "block max-h-[60vh] w-auto max-w-full rounded border border-slate-200 bg-black object-contain",
                }),
                xrayHighlight
                  ? el("div", { id: "xray-highlight-layer", class: "pointer-events-none absolute inset-0" },
                    ...highlights
                      .filter((h) => Array.isArray(h?.bbox) && h.bbox.length === 4)
                      .map((h, i) => {
                      const [l, t, w, ht] = h.bbox;
                      return el("div", {
                        class: "absolute rounded border-2 border-amber-400 bg-amber-300/20",
                        style: { left: `${l}%`, top: `${t}%`, width: `${w}%`, height: `${ht}%` },
                      },
                        el("span", {
                          class: "absolute left-0 top-0 max-w-[12rem] truncate rounded-br bg-amber-500/90 px-1.5 py-0.5 text-[10px] font-semibold text-white",
                        }, plainLabelForHighlight(h, glossary, lang) || String(i + 1))
                      );
                    })
                  )
                  : null
              )
            )
            : null,
          el("label", { class: "mt-4 flex cursor-pointer items-center gap-2 text-sm text-slate-700" },
            el("input", {
              id: "xray-highlight-toggle",
              type: "checkbox",
              checked: xrayHighlight,
              onChange: (e) => { xrayHighlight = Boolean(e.target.checked); paint(); },
            }),
            ui.highlight
          ),
          el("p", { id: "xray-modal-note", class: "mt-3 text-xs leading-relaxed text-slate-500" }, ui.note)
        )
      )
    );
  }

  function reportBar(current) {
    // A PDF is made only from an endorsed report.
    const canPdf = current.status === "finalized";
    const zh = lang === "traditionalChinese";
    const ui = XRAY_UI[lang] || XRAY_UI.english;
    const canFilm = Boolean(current.imageId || current.imageUrl);
    return el("div", { id: "report-bar", class: "flex shrink-0 flex-wrap items-center gap-3 rounded-lg border border-gray-300 bg-white px-4 py-2.5 shadow-sm" },
      el("button", {
        id: "back-to-reports",
        type: "button",
        class: "inline-flex items-center gap-1.5 rounded border border-gray-300 bg-gray-50 px-3 py-1.5 text-sm font-semibold text-slate-700 transition hover:bg-gray-100 hover:text-slate-900",
        onClick: back,
      }, svgIcon("arrow-left", { size: 14 }), zh ? "返回報告列表" : "Back to all reports"),
      el("div", { class: "hidden h-5 w-px bg-gray-200 sm:block", "aria-hidden": "true" }),
      el("h1", { class: "flex flex-wrap items-center gap-2 text-lg font-bold tracking-tight tabular-nums text-ha-blue" },
        reportDate(current) || (zh ? "報告" : "Report"),
        el("span", { class: "rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600" }, examLabel(current))),
      el("div", { class: "ml-auto flex flex-wrap items-center gap-2.5" },
        pdfError ? el("span", { id: "pdf-error", class: "text-xs font-medium text-red-700" }, pdfError) : null,
        canFilm
          ? el("button", {
            id: "view-xray",
            type: "button",
            class: "inline-flex items-center gap-1.5 rounded border border-gray-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-800 shadow-sm transition hover:bg-slate-50",
            onClick: () => openXray(current),
          }, svgIcon("image", { size: 14 }), ui.view)
          : null,
        canPdf
          ? el("button", {
            id: "download-pdf",
            type: "button",
            disabled: pdfBusy,
            class: "inline-flex items-center gap-1.5 rounded bg-ha-blue px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-900 disabled:opacity-60",
            onClick: () => download(current),
          }, svgIcon("download", { size: 14 }), pdfBusy ? (zh ? "正在製作 PDF…" : "Making PDF…") : (zh ? "下載 PDF" : "Download PDF"))
          : null)
    );
  }

  function paint() {
    const current = openReport();
    const zh = lang === "traditionalChinese";
    const shell = "mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-6 md:overflow-hidden";

    if (current) {
      mount(target, el("div", { id: "my-reports", class: shell },
        reportBar(current),
        patientReportView({
          caseData: current,
          lang,
          onLang: (key) => {
            lang = key;
            if (state.patientLang !== key) setState({ patientLang: key }, { skipHash: true });
            else paint();
          },
          onRefresh: load,
        }),
        xrayOpen ? xrayModal(current) : null
      ));
      return;
    }

    mount(target, el("div", { id: "my-reports", class: `${shell} max-w-5xl md:overflow-y-auto` },
      el("div", { class: "flex shrink-0 flex-wrap items-end justify-between gap-3 border-b border-gray-300 pb-3" },
        el("div", {},
          el("h1", { class: "text-xl font-bold text-ha-blue" }, zh ? "我的報告" : "My reports"),
          state.user?.name
            ? el("p", { class: "mt-0.5 text-xs text-slate-500" }, zh ? `已登入：${state.user.name}` : `Signed in as ${state.user.name}`)
            : null
        ),
        cases.length
          ? el("span", { class: "inline-flex items-center rounded-full bg-white px-3 py-1 text-xs font-semibold text-slate-600 ring-1 ring-gray-300" },
            zh ? `${cases.length} 份報告` : (cases.length === 1 ? "1 report" : `${cases.length} reports`))
          : null
      ),
      loading
        ? el("div", { class: "rounded-lg border border-gray-300 bg-white p-8 text-center text-sm text-slate-500 shadow-sm" }, zh ? "載入中…" : "Loading…")
        : null,
      error
        ? el("p", { id: "my-reports-error", class: "rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700" }, error)
        : null,
      !loading && !error && !cases.length
        ? emptyState({
          title: zh ? "暫未有報告" : "You have no reports yet",
          hint: zh ? "放射科醫生完成審核後，報告會顯示於此。" : "A report appears here after your doctor's radiologist has reviewed it.",
          icon: "file-text",
        })
        : null,
      cases.length ? el("p", { class: "text-sm text-slate-600" }, zh ? "選擇一份報告查看白話摘要及完整報告。" : "Choose a report to open.") : null,
      cases.length ? reportChoiceList({ cases, onSelect: choose, lang }) : null
    ));
  }

  paint();
  load();
}
