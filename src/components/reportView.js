// src/components/reportView.js
// Standalone report page opened in a popup window. Reads the case from
// MongoDB via ?view=report&caseId=... Doctors can edit and save; downloads
// always re-fetch the stored report first.

import { el, mount } from "../dom.js";
import { api } from "../api.js";
import { state, toast } from "../state.js";
import { unwrapLegacyReport, resyncMachineFindings } from "./review.js";
import { downloadReportDocx, downloadReportPdf, splitReportAndRemarks, applyRemarksToReport, reportSignOff, withoutThinking, restoreThinking, normalizeReportShape, measurementLines, MEASUREMENTS_HEADING, reportHeaderFields } from "../lib/reportExport.js";
import { svgIcon } from "./icons.js";
import { canEditReport } from "../lib/roles.js";
import { isGenerating } from "../lib/caseStatus.js";
import { reportPopupUrl, isReportPopup, reportPopupCaseId } from "../lib/reportPopup.js";

export { reportPopupUrl, isReportPopup, reportPopupCaseId };

export async function renderReportViewPage({ target }) {
  const caseId = reportPopupCaseId();
  let stored = null;
  let error = "";
  let busy = false;
  let draftBody = "";
  let remarks = "";

  const canEdit = () =>
    stored &&
    canEditReport(state.user) &&
    stored.status !== "finalized";

  const canRemark = () => stored && canEditReport(state.user);

  // Once a case has sentence tags its words are edited on the Review page, so
  // the stored report and the tags cannot drift apart. This page only shows
  // the report and keeps the remarks.
  const isTagged = () => Boolean(stored?.findingTags?.length);
  const textEditable = () => canEdit() && !isTagged();

  async function load() {
    if (!caseId) {
      error = "No case id was given.";
      stored = null;
      return;
    }
    const data = await api.getCase(caseId);
    stored = unwrapLegacyReport(data.case || data);
    const split = splitReportAndRemarks(stored.reportText || "");
    draftBody = withoutThinking(normalizeReportShape(split.body));
    remarks = (stored.remarks || "").trim() || split.remarks;
    error = "";
  }

  try {
    await load();
  } catch (err) {
    error = err.message || "Could not load the report.";
    stored = null;
  }

  let persistChain = Promise.resolve();
  let genPoll = null;

  function hintMongo(text) {
    const n = document.getElementById("mongo-report-status");
    if (n) n.textContent = text;
  }

  function notifyOpener() {
    try {
      window.opener?.postMessage({ type: "radassist-case-updated", caseId }, window.location.origin);
    } catch { /* popup tests / no opener */ }
  }

  let pollInFlight = false;
  let pollErrors = 0;
  function watchGenerating() {
    if (genPoll || !stored || !isGenerating(stored)) return;
    genPoll = setInterval(async () => {
      if (pollInFlight) return;
      pollInFlight = true;
      try {
        await load();
        pollErrors = 0;
      } catch (err) {
        pollErrors += 1;
        error = err.message || "Could not load the report.";
        if (pollErrors >= 5) {
          clearInterval(genPoll);
          genPoll = null;
        }
      } finally {
        pollInFlight = false;
      }
      paint();
      if (!stored || !isGenerating(stored)) {
        clearInterval(genPoll);
        genPoll = null;
      }
    }, 2000);
  }

  async function persist({ silent } = {}) {
    if (!stored || !canRemark()) return;
    const typedBody = draftBody;
    const typedRemarks = remarks;
    const storedBody = splitReportAndRemarks(stored.reportText || "").body;
    const run = async () => {
      if (!silent) {
        busy = true;
        paint();
      }
      try {
        hintMongo("Saving to MongoDB…");
        const next = canEdit()
          ? applyRemarksToReport(isTagged() ? storedBody : restoreThinking(storedBody, typedBody), typedRemarks)
          : { remarks: String(typedRemarks || "").trim() };
        const updated = await api.updateCase(caseId, next);
        stored = unwrapLegacyReport(updated.case || { ...stored, ...next });
        if (!silent && textEditable()) {
          hintMongo("Placing film boxes…");
          stored = await resyncMachineFindings(caseId, stored);
        }
        const split = splitReportAndRemarks(stored.reportText || "");
        if (draftBody === typedBody) draftBody = withoutThinking(normalizeReportShape(split.body));
        if (remarks === typedRemarks) remarks = stored.remarks || next.remarks || remarks;
        hintMongo(canEdit() ? "Report saved in MongoDB." : "Notes saved in MongoDB.");
        if (!silent) {
          toast(textEditable()
            ? "Report saved. Film boxes now match this draft."
            : stored?.status === "finalized"
              ? "Remarks saved. The finalized report was not changed."
              : "Remarks saved.");
          notifyOpener();
        }
      } catch (err) {
        hintMongo("");
        if (err?.status === 404) {
          stored = null;
          error = "This case is no longer available.";
          paint();
          return;
        }
        toast(err.message || "Could not save.");
        if (silent) throw err;
      } finally {
        if (!silent) {
          busy = false;
          paint();
        }
      }
    };
    const pending = persistChain.then(run, run);
    persistChain = pending.catch(() => {});
    return pending;
  }

  async function download(kind) {
    busy = true;
    paint();
    try {
      if (canRemark()) await persist({ silent: true });
      await load();
      if (!(stored?.reportText || "").trim()) {
        toast("No report has been saved for this case yet.");
        return;
      }
      if (kind === "docx") await downloadReportDocx(stored);
      else if (kind === "docx-films") await downloadReportDocx(stored, "films");
      else if (kind === "pdf-films") await downloadReportPdf(stored, "films");
      else await downloadReportPdf(stored);
    } catch (err) {
      toast(err.message || "Download failed.");
    } finally {
      busy = false;
      paint();
    }
  }

  function paint() {
    const generating = Boolean(stored && isGenerating(stored));
    const edit = textEditable() && !generating;
    const shownBody = draftBody;
    const tagged = isTagged();
    const measured = tagged ? [] : measurementLines(stored?.measurements);
    const headerFields = tagged ? reportHeaderFields(stored, state.user?.name || "") : [];
    const downloadButton = (label, kind) => el("button", {
      class: "inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50",
      disabled: busy,
      onClick: () => download(kind),
    }, svgIcon("download", { size: 16 }), label);
    const root = el("main", { class: "mx-auto max-w-3xl px-5 py-7" },
      el("div", { class: "flex flex-wrap items-center justify-between gap-3" },
        el("div", {},
          el("h1", { class: "text-2xl font-bold text-slate-900" }, "Report"),
          stored && el("p", { class: "mt-1 text-slate-600" },
            stored.patientId || "", " · ",
            stored.age || "?", " years · ",
            stored.sex || "?",
            stored.caseId ? el("span", { class: "text-slate-400" }, " · ", stored.caseId) : null
          )
        ),
        el("div", { class: "flex gap-2 flex-wrap" },
          stored && downloadButton("Word", "docx"),
          stored && downloadButton("PDF", "pdf"),
          stored && tagged && downloadButton("Word with finding films", "docx-films"),
          stored && tagged && downloadButton("PDF with finding films", "pdf-films"),
          canRemark() && !generating && el("button", {
            class: "rounded-xl bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50",
            disabled: busy,
            onClick: () => persist(),
          }, busy ? "Saving…" : (edit ? "Save report" : "Save remarks")),
          el("button", {
            class: "rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50",
            onClick: () => window.close(),
          }, "Close")
        )
      ),
      error
        ? el("p", { class: "mt-6 rounded-xl bg-red-50 p-4 text-red-700" }, error)
        : el("section", { class: "card mt-5" },
            tagged && el("dl", { id: "report-header", class: "mb-4 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2" },
              ...headerFields.map((f) => el("div", { class: "flex gap-1.5" },
                el("dt", { class: "font-semibold text-slate-600" }, `${f.label}: `),
                el("dd", { class: "text-slate-900" }, f.value)
              ))
            ),
            edit
              ? el("textarea", {
                  id: "report-body",
                  class: "input min-h-[360px] font-sans text-sm leading-6",
                  rows: 18,
                  onInput: (e) => { draftBody = e.target.value; hintMongo("Unsaved changes. Press Save report."); },
                }, draftBody)
              : el("pre", { id: "report-shown", class: "whitespace-pre-wrap font-sans text-sm leading-6 text-slate-800" },
                  shownBody || "No report has been saved for this case yet."
                ),
            tagged && !generating && stored?.status !== "finalized" && canRemark() && el("p", { class: "mt-2 text-xs text-slate-500" },
              "Each finding is a sentence tag. Edit, delete or reorder them on the Review page."
            ),
            measured.length > 0 && el("div", { id: "report-measurements", class: "mt-4 text-sm leading-6 text-slate-800" },
              el("p", { class: "font-semibold" }, MEASUREMENTS_HEADING),
              ...measured.map((line) => el("p", {}, line))
            ),
            stored && (() => {
              const sign = reportSignOff(stored, state.user?.name || "");
              return el("div", { class: "mt-6 border-t border-slate-200 pt-4 text-sm text-slate-800" },
                el("p", {}, el("span", { class: "font-semibold" }, "Date: "), sign.date),
                el("p", { class: "mt-1" }, el("span", { class: "font-semibold" }, "Reporting doctor: "), sign.doctor),
                el("p", { class: "mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500" }, "Signature"),
                el("p", { class: "mt-1 font-serif text-2xl italic text-slate-900" }, sign.doctor),
                el("div", { class: "mt-1 h-px w-56 bg-slate-400" })
              );
            })(),
            el("div", { class: "mt-6 border-t border-slate-200 pt-4" },
              el("h2", { class: "text-sm font-semibold text-slate-700" }, "Radiologist remarks"),
              canRemark() && !generating
                ? el("textarea", {
                    id: "report-remarks",
                    class: "input mt-2 min-h-[120px] font-sans text-sm leading-6",
                    rows: 5,
                    placeholder: stored?.status === "finalized"
                      ? "Notes stay on this case. They are not added to the finalized report…"
                      : "Notes or extra findings to add to the report…",
                    onInput: (e) => { remarks = e.target.value; hintMongo("Unsaved changes. Press Save report."); },
                  }, remarks)
                : el("p", { class: "mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-800" },
                    remarks || "No remarks have been added."
                  )
            ),
            canRemark() && el("p", { class: "mt-3 text-xs text-slate-500" },
              stored?.status === "finalized"
                ? "The report is locked. Remarks are saved as notes only and are not written into the report, Word, or PDF."
                : "Nothing is written until you press Save report."
            ),
            generating && el("p", { class: "mt-3 text-sm font-semibold text-amber-700" }, "The draft is still generating. This page updates when it is ready."),
            canRemark() && el("p", { id: "mongo-report-status", class: "mt-1 text-xs font-medium text-ha-blue" })
          )
    );
    mount(target, root);
  }

  paint();
  watchGenerating();
}
