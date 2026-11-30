// The patient's list of their own reports: one button per report, named by its DATE (2026/11/26) with the
// exam type under it. No case ID is shown. Layout and navigation only: it reads the cases the server already
// returned for this patient and changes nothing in them.

import { el } from "../dom.js";
import { state } from "../state.js";
import { reportTitle } from "../../shared/reportTags.js";

const pad = (n) => String(n).padStart(2, "0");

function dateOf(c) {
  const d = c?.finalizedAt ? new Date(c.finalizedAt) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

/** 2026/11/26, in the viewer's own time zone. "" when the report has no date. */
export function reportDate(c) {
  const d = dateOf(c);
  return d ? `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}` : "";
}

/** XRAY CHEST (AP): the same title the report itself carries. */
export function examLabel(c) {
  return reportTitle(c?.view);
}

/** Newest first. Reports with no date go last; ties keep a steady order. */
export function sortReports(cases) {
  return [...(Array.isArray(cases) ? cases : [])].sort((a, b) => {
    const ta = dateOf(a)?.getTime() ?? -Infinity;
    const tb = dateOf(b)?.getTime() ?? -Infinity;
    if (ta !== tb) return tb - ta;
    return String(a.caseId).localeCompare(String(b.caseId));
  });
}

function stamp(c) {
  const d = dateOf(c);
  return d ? d.toLocaleString() : "";
}

function previewLine(c, lang) {
  const v = c?.laySummary?.[lang];
  if (!v) return "";
  if (Array.isArray(v.findings) && v.findings.length) {
    return String(v.findings[0]?.text || "").trim();
  }
  return String(v.found || v.plain_explanation || "").trim();
}

/** The list the patient chooses from: one button per report, the date as its name, the exam type under it. */
export function reportChoiceList({ cases, onSelect, lang }) {
  const activeLang = lang || (state.patientLang === "traditionalChinese" ? "traditionalChinese" : "english");
  const zh = activeLang === "traditionalChinese";
  return el("div", { id: "report-choice-list", class: "grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3" },
    ...cases.map((c) => {
      const preview = previewLine(c, activeLang);
      return el("button", {
        type: "button",
        title: stamp(c),
        dataset: { caseId: c.caseId },
        class: "group flex w-full cursor-pointer flex-col rounded-lg border border-gray-300 bg-white p-5 text-left shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:border-ha-blue hover:bg-blue-50/25 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-ha-blue/40",
        onClick: () => onSelect(c.caseId),
      },
        el("span", { class: "block text-lg font-bold tracking-tight tabular-nums text-slate-900 transition-colors group-hover:text-ha-blue" }, reportDate(c) || (zh ? "未記錄日期" : "Date not recorded")),
        el("span", { class: "mt-0.5 block text-xs font-medium tracking-wide text-gray-500" }, examLabel(c)),
        preview
          ? el("span", { class: "mt-2.5 line-clamp-2 block text-xs leading-relaxed text-slate-600" }, preview)
          : null,
        el("span", { class: "mt-3 block text-right text-xs font-semibold text-ha-blue transition-transform group-hover:translate-x-0.5" }, zh ? "查看報告 →" : "Open report →")
      );
    })
  );
}
