// src/components/audit.js
// Admin/doctor-only audit log page with simple filtering.

import { el, mount } from "../dom.js";
import { state, toast, replaceQuery } from "../state.js";
import { api } from "../api.js";
import { paginate, paginationBar } from "../lib/pagination.js";
import { toggleSelected, togglePage, rowCheckbox, headerCheckbox, bulkDeleteButton } from "../lib/bulkSelect.js";
import { PAGE, searchField, emptyState, pageHeading } from "../lib/ui.js";
import { isAdmin as roleIsAdmin } from "../lib/roles.js";

const ACTION_TONE = {
  LOGIN: "bg-blue-50 text-ha-blue",
  LOGOUT: "bg-slate-100 text-slate-700",
  REGISTER: "bg-blue-50 text-ha-blue",
  AI_ANALYZED: "bg-purple-50 text-purple-700",
  AGENT_TOOL_CALL: "bg-purple-50 text-purple-700",
  LAY_SUMMARY: "bg-teal-50 text-teal-700",
  CASE_CREATED: "bg-blue-50 text-ha-blue",
  CASE_UPDATED: "bg-amber-50 text-amber-700",
  CASE_FINALIZED: "bg-green-50 text-green-700",
  CASE_DELETED: "bg-red-50 text-red-700",
  PATIENT_CREATED: "bg-blue-50 text-ha-blue",
  PATIENT_UPDATED: "bg-slate-100 text-slate-700",
  PATIENT_DELETED: "bg-red-50 text-red-700",
};

export async function renderAuditPage({ target, signal } = {}) {
  let logs = [];
  let q = state.query?.q || "";
  let action = state.query?.action || "";
  let loading = true;
  let error = "";
  let page = 1;
  let refreshSeq = 0;
  const selected = new Set();
  const isAdmin = () => roleIsAdmin(state.user);
  const logId = (l) => l.logId || l._id;

  async function refresh() {
    const seq = ++refreshSeq;
    loading = true; error = ""; render();
    try {
      const data = await api.listAudit({ q, action });
      if (signal?.aborted || seq !== refreshSeq) return;
      logs = data.logs || [];
      for (const id of [...selected]) {
        if (!logs.some((l) => logId(l) === id)) selected.delete(id);
      }
    } catch (err) {
      if (signal?.aborted || seq !== refreshSeq) return;
      error = err.message;
    } finally {
      if (signal?.aborted || seq !== refreshSeq) return;
      loading = false;
      render();
    }
  }

  function deleteSelected() {
    const ids = [...selected];
    if (!ids.length) return;
    if (!confirm(`Delete ${ids.length} selected audit log ${ids.length === 1 ? "entry" : "entries"}?`)) return;
    api.deleteAuditLogs(ids)
      .then((data) => {
        selected.clear();
        toast(`Deleted ${data.deleted ?? ids.length} audit log ${ids.length === 1 ? "entry" : "entries"}.`);
        refresh();
      })
      .catch((err) => toast(err.message || "Could not delete the selected logs."));
  }

  function row(l) {
    const id = logId(l);
    return el("tr", { class: "border-t" },
      isAdmin() ? rowCheckbox(id, selected, (rowId, on) => { toggleSelected(selected, rowId, on); render(); }) : null,
      el("td", { class: "p-3 whitespace-nowrap text-slate-700" },
        new Date(l.timestamp).toLocaleString()
      ),
      el("td", { class: "p-3" },
        el("span", {
          class: `inline-block rounded-full px-2 py-0.5 text-xs font-bold ${ACTION_TONE[l.action] || "bg-slate-100 text-slate-700"}`,
        }, l.action)
      ),
      el("td", { class: "p-3 font-mono text-xs text-slate-500" }, l.userId),
      el("td", { class: "p-3" }, l.details || ""),
      el("td", { class: "p-3 text-xs font-mono text-slate-500" }, l.affectedCaseId || ""),
      l.oldValue != null || l.newValue != null
        ? el("td", { class: "p-3 text-xs" },
            l.oldValue ? el("span", { class: "rounded bg-red-50 text-red-700 px-1.5 py-0.5 mr-1" }, l.oldValue) : null,
            " → ",
            l.newValue ? el("span", { class: "rounded bg-green-50 text-green-700 px-1.5 py-0.5" }, l.newValue) : null,
          )
        : el("td", { class: "p-3 text-xs text-slate-400" }, "—")
    );
  }

  function render() {
    const root = el(
      "main",
      { class: PAGE },
      pageHeading({
        title: "Audit log",
        subtitle: isAdmin()
          ? "Tamper-evident trail of logins, case edits, AI work, and deletions."
          : "Doctors can review case activity. Press / to search.",
      }),

      el("section", { class: "card mt-6 p-0 overflow-hidden" },
        el("div", { class: "flex gap-3 border-b p-4 flex-wrap" },
          searchField({
            value: q,
            placeholder: "Search details, action, user, case id…",
            onQuery: (value) => { q = value; },
            onSearch: () => { page = 1; selected.clear(); replaceQuery({ q, action }); refresh(); },
          }),
          el("select", {
            "aria-label": "Filter by action",
            class: "rounded-xl border border-slate-300 bg-white px-3 py-2.5 outline-none focus:border-ha-blue",
            value: action,
            onChange: (e) => { action = e.target.value; page = 1; selected.clear(); replaceQuery({ q, action }); refresh(); },
          },
            el("option", { value: "" }, "All actions"),
            ...Object.keys(ACTION_TONE).map((a) => el("option", { value: a }, a))
          ),
          isAdmin() && bulkDeleteButton({ count: selected.size, onClick: deleteSelected })
        ),

        error
          ? el("p", { class: "p-6 text-red-700" }, error)
          : loading
          ? el("p", { class: "p-10 text-center text-slate-400" }, "Loading…")
          : logs.length === 0
          ? emptyState({
              icon: "list",
              title: "No matching log entries",
              hint: "Try another action filter or a shorter search.",
            })
          : (() => {
              const paged = paginate(logs, page);
              page = paged.page;
              const pageIds = paged.items.map(logId);
              return el("div", {},
                el("div", { class: "overflow-x-auto" },
                  el("table", { class: "w-full min-w-[820px] text-left text-sm" },
                    el("thead", { class: "bg-slate-50 text-slate-600" },
                      el("tr", {},
                        isAdmin() ? headerCheckbox(pageIds, selected, (on) => { togglePage(selected, pageIds, on); render(); }) : null,
                        ["Time", "Action", "User", "Details", "Case", "Change"].map((h) => el("th", { class: "p-3" }, h))
                      )
                    ),
                    el("tbody", {}, ...paged.items.map(row))
                  )
                ),
                paginationBar({ ...paged, onPage: (n) => { page = n; render(); } })
              );
            })()
      )
    );
    mount(target, root);
  }

  await refresh();
}
